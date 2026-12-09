# Performance audit

Follows `PRODUCT_POLISH_AUDIT.md` §7, item 5 (performance before and after). This pass measured the
three clients: Windows (Rust/Slint, `desktop-rust`), Android (Kotlin/Compose, `composeApp` and
`androidApp`) and the web PWA (`web`). It measured cold start to a usable notes list, opening a note,
typing in a long note, scrolling large lists, first and incremental sync, and memory with picture
notes. It fixed what was clearly slow and recorded the rest with a reason.

Severity: **P1** unusable at a size real users reach · **P2** clearly over budget, worse as the
library grows · **P3** over budget only at the edges, or a cost with no visible symptom yet.

No production data, accounts or deploys were touched. Every measurement uses generated notes in
temporary folders, guest mode, or a separate benchmark package on the emulator. The user's phones were
not used.

---

## 1. Findings

| ID | Sev | Platform | File | Root cause | Reproduction | Fix | Verification | Status |
|---|---|---|---|---|---|---|---|---|
| PERF-01 | **P2** | Windows | `nlk-native/src/controller.rs` (`build_grid`), `ui/app.slint` (grid) | **The grid built one Slint card per matching note.** Every built card is a live component that each frame walks, and the grid has no virtualization. A 10,000-note library held 10,000 cards. The release window drew at ~31 frames/s (≈32 ms a frame) against ~96 with 1,000 notes, so every repaint (typing, hover, scrolling) at that size missed the 16.7 ms frame. Working set was 281 MiB, against 127 MiB at 1,000 notes. In the headless harness, laying out the grid to open a note took 3.6 s at 10,000 notes and 352 ms at 1,000. | Seed 10,000 notes (`tests/perf.rs` `seed_a_data_folder`), then run the release exe with `NLK_RUST_DATA_DIR` set to that folder and `SLINT_DEBUG_PERFORMANCE=refresh_full_speed,console`. | The grid builds 200 cards and builds the next 200 when the user scrolls within 1,200 px of the end, or chooses **Show more notes (N)**, a button for keyboard and screen-reader users. A new filter, view or sort starts again from one page. Saves and syncs keep the page the user reached. Masonry places cards in order, so a longer page never moves a card already on screen. | Release window at 10,000 notes: **31 → 96 frames/s; 281 → 97 MiB**. At 1,000 notes: 127 → 90 MiB. Headless at 10,000 notes: cards built 10,000 → 200, grid build 54 → 12 ms, opening a note ≈94 ms, autosave with refresh 99 → 54 ms. UI tests `a_large_library_builds_the_grid_a_page_at_a_time` and `only_the_pictures_on_screen_keep_their_pixels`. **Negative controls:** with the page limit disabled the first fails (450 cards built); with eviction disabled the second fails (230 thumbnails kept). | **Fixed** — [shareef01/notelikeus#544](https://github.com/shareef01/notelikeus/pull/544) |
| PERF-02 | **P2** | Windows | `nlk-native/src/controller/pictures.rs` (`PicturesState.thumbnails`) | **Decoded thumbnails were never released.** Each one is up to 640×640 RGBA (≈1.2 MiB), and every picture shown once stayed in memory for the life of the window. Because of PERF-01 every picture note was "shown" at start-up. 200 picture notes added ≈243 MiB to the working set, so 1,000 would have added ≈1.2 GiB. | `tests/perf.rs` `memory_with_many_picture_notes` (200 notes, each with a 1600×1200 JPEG). | After each grid build, only the covers of built cards and the open note's pictures keep their pixels. Entries still loading or failed hold none and stay. | Memory is now bounded by one page of covers (at most 200 thumbnails, ≈240 MiB at worst) instead of growing with the library. The headless test with 200 picture notes still shows ≈245 MiB, because all 200 fit on the first page. The UI test above pins the eviction: 230 → 10–30 decoded thumbnails after a narrowing search. | **Fixed** — [shareef01/notelikeus#544](https://github.com/shareef01/notelikeus/pull/544) |
| PERF-03 | P3 | Web | `web/src/hooks/useRichNoteEditor.ts` | **Each keystroke parsed the whole note once and serialized it twice.** `parseNoteDocument(content)` was passed inline to `useEditor`, so it ran on every render although only the first value seeds the editor. The length-limit `filterTransaction` and `onUpdate` each serialized the full document. A CPU profile of typing in a 2,000-line note showed these three passes as the app's largest self time. | `web/e2e/performance.spec.ts`, "opening a note and typing in a 2,000-line note". | Parse the initial document once (`useState` initializer). Cache the note text per ProseMirror document in a `WeakMap`, so the filter and `onUpdate` share one serialization. | Three runs each, 2,000-line note: handler time per keystroke **p95 19.7–21.5 → 13.4–14.5 ms**, median 10.7–12.3 → 9.4–9.5 ms; input to next paint p95 40 → 32 ms. A one-line note is unchanged (≈3 ms). `useRichNoteEditor.test.tsx`: one parse across renders, one serialization per edit. **Negative control:** against the old hook both fail (6 parses; 6 serializations for 3 edits). Web unit suite 1,569 passed. | **Fixed** — [shareef01/notelikeus#543](https://github.com/shareef01/notelikeus/pull/543) |
| PERF-04 | **P2** | Android | `ui/editor/EditorScreen.kt` (body `TextField`), `MarkdownVisualTransformation.kt` | **Typing in a long note misses every frame.** On the emulator, typing in a 2,000-line (96,000-character) note gave 100% janky frames, p50 150 ms and p95 200 ms. A profile of the typing shows the main thread in text layout and drawing of the whole paragraph: `JNI GetStringChars` (20%, the full string copied for each draw), minikin shaping and `SpannableStringInternal.getSpans`. The markdown visual transformation also runs over the whole body on every change: 40 ms per keystroke on the desktop JVM at 2,000 lines (4.4 ms at 200 lines). | Import a backup with a 2,000-line note into the benchmark build, open it, then run `adb shell input text` once per character and read `dumpsys gfxinfo`. JVM: `EditorPerformanceTest` (`NLK_PERF=1`). | **Experiment, not shipped:** caching the transformation's rendered chunks between keystrokes cut it from 40.3 to 1.5 ms on the JVM, with an equivalence test over 120 random edits. On the emulator frames did not improve (p50 150 ms both ways, with the same compilation state), because Compose re-lays out and redraws the whole 96k-character paragraph on each change. A change with no visible gain was not worth the extra code. | Profile and frame statistics as described. The cache experiment is recorded here for whoever builds the real fix. | **Open.** The fix is an editor that lays out only the visible paragraphs (for example a lazy column of paragraph fields, as the web's ProseMirror does). That is an editor redesign for its own reviewed change. Until then, notes of a few hundred lines type normally. |
| PERF-05 | **P2** | Android | `di/PlatformModule.kt` (`SupportOpenHelperFactory(passphrase)`), `data/local/PlaintextDatabaseMigrator.kt` | **Every SQLCipher connection ran a 256,000-round PBKDF2.** The database key is a random 32-byte secret from the Keystore-protected file. SQLCipher treated it as a password, so it derived the real key with its default KDF on every connection it opened, and the migrator's start-up check did the same once more. In a cold start with an empty library, 74% of the app's CPU was in `libsqlcipher.so`, on two connection threads. With 11,000 notes Room opened five connections, and SQLCipher took 74% of 3.0 s of CPU. | `simpleperf record --app com.aus.notelikeus.benchmark` during `am start -S -W` (the benchmark build is profileable), then `simpleperf report --sort comm,dso`. | `SqlCipherRawKey` derives SQLCipher's key once per process and hands every connection, and the migrator's check, SQLCipher's raw-key form `x'<key><salt>'`, which skips the KDF. The key is PBKDF2-HMAC-SHA512(passphrase, the file's 16-byte salt, 256,000, 32 bytes): the key SQLCipher derived before. The file is not rewritten, and it still opens with the passphrase, so older app versions, the migrator and quarantine keep working. A new database gets a random salt, and its key is derived the same way. The raw key is used only after it has been seen to open the file; otherwise the app opens with the passphrase as before. The migrator still falls back to the passphrase, so a wrong derivation can't quarantine a database. The derivation is a SHA-512 PBKDF2 written in Kotlin from precomputed HMAC pad states. A `Mac` call per round was about 3× slower than SQLCipher's native KDF. `SecretKeyFactory` re-encodes the binary passphrase as UTF-8, so it can't be used. | Benchmark build on the emulator, empty library, 8 cold starts each (median): process start to `AppStartup.markReady` (database open) **1,553 → 919–1,057 ms**. `am start` first frame **1,952 → 1,333–1,552 ms**. The single derivation takes ≈710–840 ms. Each extra connection now costs ≈2 ms instead of a full KDF (≈0.7–1.8 s in the debug test), so larger libraries, which open more connections, gain more. The database the raw-key build created opened in the before-change build. `SqlCipherRawKeyKdfTest` (JVM) checks the derivation against published vectors, the JDK and the plain RFC 8018 construction. `SqlCipherRawKeyTest` (device, 9 tests) checks it against SQLCipher itself: the raw key opens a passphrase database; a raw-key database opens with the passphrase; another passphrase's raw key opens nothing; a wrong derivation falls back to the passphrase; a plaintext file gets no raw key; Room's `SupportOpenHelperFactory` path works; the migrator still encrypts plaintext and leaves an openable database alone. `PlaintextDatabaseMigratorTest` passes unchanged. | **Fixed** — [shareef01/notelikeus#561](https://github.com/shareef01/notelikeus/pull/561). The derived key is held in memory for the process, as the passphrase was before; either one opens the database. |
| PERF-06 | P3 | Android | `ui/main/MainViewModel.kt` (`observeScope`), `data/local/dao/NoteDao.kt` (`getActiveNotes`) | **The list waits for the whole library.** After the splash, the screen shows a spinner until Room has loaded and mapped every note in the scope (`@Transaction` with labels and checklists) and the in-memory query has run. `am start -W` reports only the first frame, the spinner. A first estimate from sampling the screen with `screencap` put the populated list at ≈5–15 s at 11,000 notes. That was before PERF-05, and the sampling itself loaded the 2-core emulator. | Import 1,000 or 11,000 notes into the benchmark build (guest mode), then cold-start it and read ActivityTaskManager's `Fully drawn` line (§3). | **Measured, not yet changed.** `MainScaffold` now reports full display with `ReportDrawnWhen` (`ReportListDrawnWhen`, Android only) as soon as the list or the empty state replaces the spinner. So `Fully drawn` in logcat, Macrobenchmark's `timeToFullDisplayMs` and Play vitals give the real number. The structural fix stays open: page the list, or load a first screenful before the rest. That changes how search and filters work over the in-memory list. | Emulator, benchmark build, after PERF-05, 7 cold starts each (median): full display **1,430 ms** at 0 notes, **1,559 ms** at 1,000, **2,883 ms** at 11,000 (range 2,445–3,883). The first frame is 1.3–1.4 s at every size. `ReportListDrawnTest` (Robolectric): no report while loading, and exactly one once loading ends. | **Open, now P3.** With the exact number: 11,000 notes is inside the 3 s budget at the median (two of seven runs over), and 1,000 notes is 60 ms over 1.5 s. Both are emulator figures. Re-measure on a phone, and revisit the paging design if libraries grow past ≈10,000 notes. |
| PERF-07 | P3 | Android | `data/sync/NoteSyncEngine.kt` (`downloadAllNotes`, `fetchCompleteSnapshot`) | **Every download sync fetches the whole library.** Web (`pull_changes`) and Windows (`sync::pull`) download only what changed since a cursor. Android's `downloadAllNotes` reads the full snapshot each time and reconciles every note. With 10,000 notes in an in-memory cloud, a later download with one changed note costs 118 ms of engine work (first download 163 ms), and in production the whole library crosses the network on every sync. | `SyncPerformanceTest` (`NLK_PERF=1`). | Not fixed. Moving Android to cursor-based pulls touches the sync contract and the data-integrity guarantees the last audit set up. | Measured as described. | **Open.** Sync design; it belongs with the sync owners and `contracts/sync/scenarios.json`. Engine CPU is small; the cost is network and battery at large libraries. |
| PERF-08 | P3 | Android | `ui/components/NoteCard.kt` (≈12 `stringResource` calls per card) | **The photo grid scrolls with heavy jank on the emulator.** 200 photo notes: p50 61 ms, 81% janky frames, with the same result under `speed` and `speed-profile` compilation; text notes give p50 22–23 ms. Half of the UI thread's samples were `clock_gettime` from `System.nanoTime`, called by `kotlinx.coroutines` `runBlocking` inside Compose Multiplatform's `rememberResourceState`. Each newly composed card resolves its strings through a blocking load on the main thread. | Import a bundle of 200 photo notes (generated `.nlkbak`), fling 40 times, `dumpsys gfxinfo`; `simpleperf -g` during the flings, deobfuscated with the R8 mapping. | Not fixed. Clock reads are unusually slow on this emulator, so the share may be much smaller on a phone. Hoisting the card's strings to the grid (as `NoteStaggeredGrid` already does for headings) would remove the blocking loads either way. | Profile as described. | **Open.** Confirm on real hardware before changing it. Memory itself is bounded: PSS 62 → 129 MB after scrolling all 200 photos, thanks to the existing LRU and downscaled decode. |
| PERF-09 | P3 | Windows | `notelikeus-app/src/service.rs` (`commit`), `notelikeus-core/src/store.rs` (`Store::save`) | **Every save rewrites the whole sealed store.** At 10,000 notes the file is 4.3 MiB. A save clones the state twice (for rollback and in the envelope), serializes and seals it, and writes it atomically: 40–54 ms. It runs on the window thread after the 400 ms typing pause. | `tests/perf.rs` `first_and_incremental_sync` (store write) and the editor table (autosave). | Not changed. After PERF-01, autosave with its refresh is 54 ms at 10,000 notes and 11 ms at 1,000. That is under the 100 ms budget, and it happens after typing stops, not on a keystroke. | Measured as described. | **Accepted.** Revisit if libraries grow well past 10,000 notes: an append-only journal or per-note files would make a save constant time. Since 2026-12-09 a save syncs to disk (NLK-A02): store-only median 45 ms at 10,000 notes and 179 ms at 50,000 (`notelikeus-core/tests/store.rs` `save_latency_by_library_size`; [`2026-12-09/REPORT.md`](2026-12-09/REPORT.md) §3). |

Checked and within budget (numbers in §2):

- **Windows keystrokes.** Setting the text and running the `edited` handler (word count, dirty flag)
  takes 0.4 ms at any library size. Opening a 2,000-line note in reading view takes ≈135–150 ms.
- **Web lists.** The grid windows large lists: at 10,000 notes 140 cards are mounted and the JS heap
  is 23–40 MB after traversal (two runs). Scroll frames hold p50 16.7 ms at both 1,000 and 10,000 notes.
  Thumbnails are downscaled to 480×360 and capped at 128 object URLs, which held with 300 photo notes.
- **Web cold start.** Returning visit, list interactive at 184 ms with 1,000 notes and 753 ms with
  10,000. The extra time at 10,000 is the IndexedDB read and decryption.
- **Sync engines** (in-memory transport, no network). Windows: first sync of 10,000 notes 59 ms of
  engine time plus a 49 ms store write; incremental sync under 1 ms plus a 54 ms write. Android:
  see PERF-07.
- **Android baseline profile.** The hand-written profile in `androidApp/src/main/baselineProfiles` is
  packaged (`assets/dexopt/baseline.prof`), and `profileinstaller` arrives transitively through
  Compose, so sideloaded installs do get it. Cold start was the same under `verify`, `speed-profile`
  and the default state (≈2.0–2.1 s), because start-up time is in SQLCipher (PERF-05), not in code
  execution.

---

## 2. Method, devices and numbers

### Devices and builds

| | |
|---|---|
| PC | Intel Core i5-7400 (4 cores, 4 threads), 32 GB RAM, NVIDIA GTX 1070, Samsung 960 EVO SSD, Windows 11 Pro |
| Windows build | `cargo` release profile (LTO, one codegen unit), rustc 1.100.0 MSVC, Slint 1.19 |
| Web build | `vite build --mode e2e`, served by `vite preview`; Playwright 1.65 Chromium headless shell 158, one worker, 1280×800 |
| Android | Emulator `aus_api36` (Android 16, x86_64, 2 vCPU, 1.5 GB RAM, 1080×2400). Build: new `benchmark` build type (release code and R8, debug-signed, profileable, id `com.aus.notelikeus.benchmark`), so the existing app and its data were never touched |
| Kotlin JVM | `:composeApp:desktopTest`, same PC |

The emulator is slow and has no real GPU, so absolute Android numbers are pessimistic. Treat them as
relative: between library sizes, and before against after. PERF-08 shows how an emulator can distort
a profile.

### Harnesses added (repeatable)

| Client | Harness | Run |
|---|---|---|
| Windows | `desktop-rust/crates/nlk-native/tests/perf.rs` (ignored by default) | `cargo test -p nlk-native --release --test perf -- --ignored --nocapture --test-threads=1` |
| Windows, real window | `seed_a_data_folder` in the same file seeds a DPAPI-protected folder; then run the release exe with `NLK_RUST_DATA_DIR` set to it, and `SLINT_DEBUG_PERFORMANCE=refresh_full_speed,console` for frame rate | see the file's doc comment |
| Web | `web/e2e/performance.spec.ts` (desktop Chromium; prints `[perf]` lines and asserts generous budgets) | `npx playwright test performance.spec.ts --project=chromium` after `vite build --mode e2e --outDir dist-e2e` |
| Android | `benchmark` build type in `androidApp/build.gradle.kts`; `adb -s emulator-5554` scripts (§3) | `gradlew.bat :androidApp:assembleBenchmark` |
| Kotlin JVM | `SyncPerformanceTest`, `EditorPerformanceTest` (`composeApp/src/desktopTest`, skipped unless `NLK_PERF=1`) | `$env:NLK_PERF=1; .\gradlew.bat :composeApp:desktopTest --tests "*PerformanceTest*"` |

The existing `web/e2e/grid-scroll-stability.spec.ts` (DOM, heap and traversal at 10,000 notes) and
`web/src/lib/benchmarks/*` (search and IndexedDB decryption) were kept as they are. The new spec
covers what they don't: cold start from disk, the editor, frame times and photo memory.

### Numbers

**Cold start to a usable notes list**

| | 0 notes | 1,000 | 10,000 / 11,000 |
|---|---|---|---|
| Windows release, process start → input idle | ≈200 ms | ≈200 ms | ≈220 ms before, ≈235 ms after PERF-01 |
| Windows, open + decrypt the store (headless) | — | 8 ms | 28 ms |
| Windows, working set 3 s after start | 77 MiB | 127 → **90** MiB | 281 → **97** MiB |
| Web, returning visit, list interactive (median of 3; two runs) | — | 184–196 ms | 753–785 ms |
| Android emulator, first frame (`am start -W`, median) | 2,017 ms | 2,091 ms | 2,144 ms |
| Android emulator, process start → database open (`markReady`, median of 8), before → after PERF-05 | 1,553 → **919–1,057** ms (first frame 1,952 → 1,333–1,552 ms; later session) | — | — |
| Android emulator, populated list (`Fully drawn`, median of 7, after PERF-05) | 1,430 ms | 1,559 ms | 2,883 ms (PERF-06; the earlier screencap estimate was ≈5–15 s) |

**Opening a note** (library of 1,000 unless noted)

| | short note | 2,000-line note |
|---|---|---|
| Windows (headless; layout + one software-rendered frame) | 50 ms (100 notes), 84 ms (1,000), 94 ms (10,000) after PERF-01; 3.6 s at 10,000 before | 135–150 ms |
| Web (click → body shows the text, + one frame) | 349 ms first open (loads the editor chunk) | 58–62 ms |
| Android emulator (frames around the tap, 11,000 notes) | 10 frames, p50 69 ms, worst 150 ms | 8 frames, p50 85 ms, worst 300 ms |

**Typing in a long note** (2,000 lines, ≈96,000 characters)

| | per keystroke |
|---|---|
| Windows | set text + `edited` 0.4 ms; autosave (save + refresh) 6 ms / 11 ms / 54 ms at 100 / 1,000 / 10,000 notes |
| Web | input to paint median 24 ms, p95 40 → **32** ms; handler time p95 ≈20.5 → **≈13.9** ms (PERF-03); one-line note 16 ms / 3 ms |
| Android emulator | 100% janky, p50 150 ms, p95 200 ms (PERF-04) |
| Android JVM, markdown transformation | 4.4 ms (200 lines), 40.3 ms (2,000 lines) |

**Scrolling**

| | 1,000 notes | 10,000 / 11,000 notes |
|---|---|---|
| Windows release, frames/s at rest (repaint cost) | 96 | 31 → **96** |
| Web, 150 wheel steps | p50 16.7 ms, p95 33 ms, 1 frame > 50 ms; DOM 29k nodes at the end | p50 16.7 ms, p95 33 ms, 4 frames > 50 ms; 140 cards mounted, DOM 4.3k nodes, JS heap 23–40 MB |
| Android emulator, 30 flings | p50 23 ms, p95 46 ms, 8.6% janky | p50 22 ms, p95 34 ms, 5.4% janky |

**Sync** (in-memory cloud; engine time only, plus the local write where the client has one)

| | first sync | incremental (one changed in the cloud, one edited here) |
|---|---|---|
| Windows, 1,000 notes | 5 ms (11 pages) + 8 ms write | < 1 ms (1 page) + 41 ms write |
| Windows, 10,000 notes | 59 ms (101 pages) + 49 ms write | < 1 ms (1 page) + 54 ms write |
| Android, 1,000 notes | 132 ms | 38 ms, full snapshot (PERF-07) |
| Android, 10,000 notes | 163 ms | 118 ms, full snapshot (PERF-07) |

Network was not part of the measurement. A first sync of 10,000 notes is 101 page requests on
Windows and a paged full snapshot on Android and web. Local Supabase was not started for this pass.

**Memory with picture notes**

| | |
|---|---|
| Windows, 200 notes with a 1600×1200 JPEG each | +243 MiB working set; every thumbnail kept for the life of the window before PERF-02. After it, at most one page of covers |
| Web, 300 photo notes after scrolling | thumbnails cached 128 (cap), in use 11, JS heap 14 MB |
| Android emulator, 200 photo notes | PSS 62 MB at the top, 129 MB after scrolling to the end (native heap 19 → 67 MB); scroll p50 61 ms (PERF-08) |

### Budgets

Each figure is the line a regression should not cross on hardware like the PC above or a mid-range
2022 phone (not the emulator):

| Measure | Budget |
|---|---|
| Cold start to a populated list, 1,000 notes | Windows ≤ 500 ms, web ≤ 1 s (returning visit), Android ≤ 1.5 s |
| Cold start, 10,000 notes | Windows ≤ 1 s, web ≤ 2 s, Android ≤ 3 s |
| Opening a short note | ≤ 100 ms (web first open ≤ 500 ms, which includes the editor chunk) |
| Opening a 2,000-line note | ≤ 300 ms |
| Keystroke, input to paint, 2,000-line note | p95 ≤ 50 ms (three frames); handler time p95 ≤ 16 ms |
| Scrolling 10,000 notes | p95 frame ≤ 33 ms, under 1% of frames over 50 ms; repaint at rest under 16.7 ms |
| Memory, 10,000 text notes | ≤ 150 MiB above an empty library |
| Memory, picture notes | bounded by what is on screen, never by library size |
| Incremental sync, one change | engine ≤ 50 ms, and only changed rows on the network |
| Autosave, 10,000 notes | ≤ 100 ms, off the keystroke path |

Where this pass leaves the clients: Windows now meets every budget it was measured against. The web
meets them all. Android misses typing in long notes (PERF-04) and incremental sync traffic (PERF-07),
is at the edge of the populated-list budget (PERF-06), and has an unconfirmed scrolling issue with photos
(PERF-08).

---

## 3. Android measurement scripts

The scripts live outside the repository because they drive one emulator by its serial. Each one is
short enough to restate:

- **Cold start:** `am force-stop`, then `am start-activity -S -W -n com.aus.notelikeus.benchmark/com.aus.notelikeus.MainActivity`, and read `TotalTime`; 7–10 runs, median.
- **Full display:** the cold start above, then read `Fully drawn com.aus.notelikeus.benchmark/...: +Ns`
  from `logcat -s ActivityTaskManager` (reported by `ReportListDrawnWhen`). The first launch shows
  the sign-in screen; choose **Continue offline** once, and later starts open on the list.
- **Populated list (superseded by full display):** start the activity, then `screencap -p` in a loop on the device and take the
  first frame after the splash whose PNG is over 150 KB (cards) rather than ≈45–60 KB (splash,
  spinner). The loop costs CPU on a 2-core emulator, hence the wide range in PERF-06.
- **Scrolling:** `dumpsys gfxinfo <pkg> reset`, 30–40 × `input swipe 540 1900 540 500 120` 600 ms
  apart, then `dumpsys gfxinfo` percentiles and `dumpsys meminfo`.
- **Typing:** open the note, `dumpsys gfxinfo reset`, one `input text <c>` per character (40), then
  `dumpsys gfxinfo`.
- **Profiles:** `simpleperf record --app com.aus.notelikeus.benchmark -e task-clock [-g]` for the
  duration of the action, then `simpleperf report --sort comm,dso` or `--sort symbol`. Deobfuscate
  names with `androidApp/build/outputs/mapping/benchmark/mapping.txt`.
- **Libraries:** generated v3 backups (1,000 and 10,000 notes, one of them 2,000 lines) and a v4
  `.nlkbak` with 200 photo notes, imported through Settings → Import backup.

Compare runs with the same compilation state: `cmd package compile -m speed-profile -f <pkg>` before
measuring, because a fresh `adb install` runs interpreted until background dexopt.

---

## 4. Changed files

| File | Purpose |
|---|---|
| `docs/audits/PERFORMANCE.md` | This report |
| `desktop-rust/crates/nlk-native/tests/perf.rs` | Windows harness (cold start, editor, sync, picture memory) and a seeder for the release window |
| `web/e2e/performance.spec.ts` | Web harness (cold start from disk, editor, typing, scrolling, photo memory) |
| `web/src/main.tsx` | In e2e and dev builds only, exposes `putNotes` so the spec can seed a library on disk |
| `composeApp/src/desktopTest/.../SyncPerformanceTest.kt`, `.../EditorPerformanceTest.kt` | Kotlin engine and editor measurements (`NLK_PERF=1`) |
| `androidApp/build.gradle.kts` | `benchmark` build type: release code, debug-signed, profileable, separate application id |

The fixes are in their own PRs: [shareef01/notelikeus#543](https://github.com/shareef01/notelikeus/pull/543)
(PERF-03) and [shareef01/notelikeus#544](https://github.com/shareef01/notelikeus/pull/544)
(PERF-01, PERF-02).

## 5. Not covered

- A real Android phone. The connected phones were deliberately not used. PERF-04, PERF-06 and
  PERF-08 should be re-measured on one with the benchmark build.
- Network: sync was measured with in-memory transports only, and local Supabase was not started.
- Windows mouse-wheel scrolling in the release window. Access to drive the app was not granted, so
  frame rate was measured with Slint's continuous-redraw mode instead of a scroll gesture.
- Web on a phone-class CPU, and Firefox or Safari.
