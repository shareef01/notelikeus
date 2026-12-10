# Audit pass of 2026-12-09: NLK-A01 to NLK-A10

Base: `main` at `35e82ac3`, clean working tree. This pass checked ten findings handed over from an
outside review (NLK-A01 to NLK-A10) against the code as it is now, fixed what could be fixed and
proven from this machine, and recorded the rest. It does not repeat the earlier reports, which stay
the reference for their areas:

| Area | Current reference |
|---|---|
| Previous pass (NLK-01 to NLK-15) | [`../2026-12-03/REPORT.md`](../2026-12-03/REPORT.md) |
| Sync and data integrity | [`../SYNC_DATA_INTEGRITY_AUDIT.md`](../SYNC_DATA_INTEGRITY_AUDIT.md) (SDI-01 to 06) |
| Security and threat model | [`../SECURITY_REVIEW.md`](../SECURITY_REVIEW.md) (SEC-) |
| Performance | [`../PERFORMANCE.md`](../PERFORMANCE.md) (PERF-01 to 09) |
| Open work | [`../../audit/REMAINING_WORK.md`](../../audit/REMAINING_WORK.md) |
| Resumable checkpoint for this pass | [`PROGRESS.md`](PROGRESS.md) |

The brief asked for eleven separate documents. Most of them already exist as canonical files
(table above), so this pass adds one report and one checkpoint instead of copies that would drift.

No production data, accounts, databases or deployments were touched. The work is on the
first pass was squash-merged as pull request 592; the second and third passes are on
`audit/2026-12-09-followup`, not merged. Nothing was deployed.

**Environment limits.** Windows 11 Pro, Rust stable MSVC, Node 24.16. In the first pass Docker's
daemon was not running; the second pass (§2b) started it and ran pgTAP, the live Rust tests and the
chromium Playwright project against a local stack. A third pass (§2c) ran the account-deletion e2e
(Worker and local R2) and the WebKit, Firefox and mobile projects. Microsoft Edge is not installed here,
so the two Edge projects run first in CI. Gradle was not run (the loopback limit recorded in `REMAINING_WORK.md` §3). No device,
emulator or signing certificate was used.

---

## 1. Verdicts

| ID | Finding | Severity | Verdict |
|---|---|---|---|
| NLK-A01 | Staging isolation | Medium | **Guarded; provisioning blocked (ENV-1).** `setup-staging.sh` refuses the production ref, Worker and bucket (`npm run test:setup-staging` passes here). A real staging stack still needs the owner's Supabase and Cloudflare accounts. No change. |
| NLK-A02 | Rust store durability | **High** | **Confirmed; fixed.** §2.1. |
| NLK-A03 | Failed quarantine can replace the good backup | **High** | **Confirmed; fixed.** §2.1, reproduced by a failing test first. |
| NLK-A04 | Windows distribution security | Medium | **Confirmed; readiness implemented, certificate blocked.** §2.2. |
| NLK-A05 | Browser session in JS-readable storage | Low | **Accepted risk (FU-6 / NLK-06), re-checked.** The served CSP (`web/public/_headers`) is `script-src 'self' https://challenges.cloudflare.com`, `connect-src 'self'` pinned at build, `object-src 'none'`, `base-uri 'self'`. No change. |
| NLK-A06 | Encryption and privacy | Info | **Verified for the Rust store.** AES-256-GCM, a fresh 96-bit `getrandom` nonce per seal, AAD binds each file to format and owner (`crypto.rs:55`), DPAPI-wrapped key. At one seal per save the random-nonce bound (2^32 per key) is not approached. Encryption is at rest only; there is no end-to-end encryption, and `PRIVACY_POLICY.md` does not claim any. No E2EE proposal was written: nothing in the product asks for it. |
| NLK-A07 | Backup completeness | Low | **Resolved earlier, re-checked.** Windows bundles fetch cloud-only pictures (NLK-08). Import in `nlk-native/src/backup.rs` caps the file, entry count (10,000), declared and actually-read uncompressed bytes (512 MiB) and each picture (10 MiB), and reads entries by name without extracting paths, so traversal does not apply. Backup encryption: not added (a product decision; a password-derived key format would be new cryptography to review). |
| NLK-A08 | Kotlin-to-Rust migration | Info | **By design (NLK-04).** The Rust app refuses the Kotlin folder (`store.rs` `open_data_key`, test `the_kotlin_clients_folder_is_refused`); migration is a backup import, which never modifies the legacy database. |
| NLK-A09 | Store scalability | Low | **Measured at 100 to 50,000 notes; accepted to 10,000.** §3. |
| NLK-A10 | Attachment infrastructure | Info | **Re-checked by tests only.** Worker suite 175/175 passes here; the live orphan sweep and account deletion run in `account-deletion-e2e.yml` (CI). Not re-audited line by line in this pass. |
| NLK-A11 | Pending picture blobs not synced to disk | Medium | **New; fixed.** §2.1. |
| NLK-A12 | Rust dependencies never scanned; `serde_json` with open advisories | Medium | **New; fixed.** §2.3. |
| NLK-A13 | Open Dependabot alert #29, Guava `GHSA-xxph-c9ww-hj94` (high), manifest `settings.gradle.kts` | Low | **Open; owner triage.** On the Gradle settings/plugin classpath, like the build-classpath alerts dismissed on 2026-10-31. Not changed: Gradle cannot run on this machine to prove a bump. |
| NLK-A14 | Sync tests were all hand-picked histories | Low | **New; randomized test added.** §2b. |
| NLK-A15 | Search placeholder cut mid-word at 320 px | Low | **New; fixed.** §2b. |
| NLK-A16 | Safari: closing a dialog opened by a click left focus on `<body>` or a container | Medium | **New; fixed.** §2c. |
| NLK-A17 | Safari: image viewer zoom, reset and pan keys stopped after any click in it | Low | **New; fixed.** §2c. |
| NLK-A18 | All browsers: ending a drag in the image viewer focused the note body behind the modal | Medium | **New; fixed.** §2c. |
| NLK-A19 | Safari: the reading position jumped when notes were added, pinned or removed above it | Medium | **New; fixed.** §2c. |
| NLK-A20 | All browsers: the reminder date field never got its 44 px touch target | Low | **New; fixed.** §2c. |
| NLK-A21 | iPhone Safari tab: reminders blamed a site setting that does not exist | Low | **New; fixed.** §2c. |
| NLK-A22 | Firefox: a push left pending by a dropped connection blocked every later sync ("Syncing…" for good) | Medium | **New; fixed.** §2c. |

---

## 2. Fixes

### 2.1 NLK-A02, A03, A11: the Rust store's durability

**Evidence.** `notelikeus-core/src/store.rs` `write_temp` ended with `file.flush()`. For `std::fs::File`
that is a no-op: nothing asked the OS to put the bytes on disk before the rename published them, so a
power loss after `save` returned `Ok` could leave `state.nlkr` empty or torn. The `.prev` copy was
not synced either. `attachments.rs` `Blobs::write` had the same gap for pending pictures, which are
the only copy until they upload.

`Store::load`, on a damaged current file with a good `.prev`, quarantined it with
`let _ = fs::rename(...)`. If that failed (file locked by a scanner, permissions), or the current
file was damaged after it was read, the next `save` copied the damaged file over `.prev`: the one
good backup was replaced by unreadable bytes.

**Fix.**

- `write_temp` calls `sync_all()` (`FlushFileBuffers` on Windows). The `.prev` copy is synced before
  its rename. On Unix the folder is synced after each rename (`sync_dir`); on Windows NTFS journals
  the rename and a folder cannot be opened as a file without extra flags.
- `save` authenticates the current file (AES-GCM tag only, no parse) before rotating it into `.prev`.
  A file that does not authenticate is quarantined as `state.nlkr.corrupt-<ms>`; if the quarantine
  fails, the save fails and nothing on disk changes. The good backup is never replaced by an
  unreadable file, and the damaged bytes are never destroyed.
- `load` keeps returning the backup when the quarantine fails; the save-time check is the guard.
- Pending and cached picture blobs are synced before their rename.

Rotation still copies rather than renames, deliberately: `state.nlkr` exists at every instant
(`docs/RUST_MIGRATION_AUDIT.md` item 4).

**Tests** (`notelikeus-core/tests/store.rs`):

- `a_save_never_rotates_an_unreadable_current_file_over_the_good_backup`: **failed before the fix**
  (exactly one quarantined file expected, none found: the damaged bytes had become `.prev`), passes
  after.
- `a_failed_replacement_leaves_the_current_file_and_no_temp_files`: a directory where `.prev` goes
  makes the rotation fail; the save reports it, the current version still loads, no `.tmp` remains.
- `an_interrupted_save_leaves_a_temp_file_that_does_not_affect_loading`: a half-written temp file
  from a killed process is ignored and the next save succeeds.
- The existing `corrupt_current_file_is_quarantined_before_fallback` and
  `a_damaged_current_file_falls_back_to_the_previous_version` still pass.

**Not covered by an automated test:** disk exhaustion and real power loss. Both need a fault-injecting
filesystem or a VM; the code path for a failed write or sync is the same `Err` the tests exercise.

### 2.2 NLK-A04: release integrity for the Windows package

**Evidence.** `desktop-rust.yml` `release` published the zip and a `.sha256` file. There was no
signature, no provenance and no SBOM; the package README said "This package is not code-signed".

**Change.**

- `packaging/native/package.ps1`: when `NLK_SIGN_PFX_PATH` and `NLK_SIGN_PFX_PASSWORD` are set, signs
  `notelikeus.exe` with `signtool` (SHA-256, RFC 3161 timestamp, `NLK_SIGN_TIMESTAMP_URL` overrides
  the default), then requires `signtool verify /pa` and `Get-AuthenticodeSignature` to report `Valid`
  with a timestamp. `NLK_REQUIRE_SIGNING=1` without a certificate is an error. The README inside the
  zip says whether the executable is signed.
- `package.ps1` writes `sbom.cdx.json` (CycloneDX 1.5) from the `cargo metadata` graph it already
  walks for the licence notices, into the zip and next to it as `<zip>.cdx.json`. No new tool.
- `desktop-rust.yml` `release`: decodes `WINDOWS_SIGNING_PFX_BASE64` to the runner's temp folder only
  for the build (removed in `finally`), passes the password as an environment variable, and sets
  `NLK_REQUIRE_SIGNING` from the repository variable `REQUIRE_WINDOWS_SIGNING`. After the smoke test
  it attests the zip with `actions/attest-build-provenance` (pinned to `v4.2.2`'s commit), with
  `id-token: write` and `attestations: write` on that job only, and attaches the SBOM to the release.
  Verify a download with `gh attestation verify <zip> --repo shareef01/notelikeus`.

**Blocked:** buying a code-signing certificate (or Azure Trusted Signing) is the owner's decision.
Until the two secrets exist the package is built unsigned, exactly as before, but with provenance
and an SBOM. The signing branch has not run anywhere (no certificate); see `PROGRESS.md`.

### 2.3 NLK-A12: Rust dependency advisories

**Evidence.** `cargo audit` (0.23.0) on `desktop-rust/Cargo.lock`: `serde_json 1.0.154` has
RUSTSEC-2026-0649 (`RawValue` from a map skips validation), RUSTSEC-2026-0650 (parsing a `Value` from
untrusted input can overflow the stack) and RUSTSEC-2026-0659; fixed in 1.0.157. The Rust client
parses server replies and user-chosen backup files with `serde_json`, so a crafted backup could crash
the app. `.github/dependabot.yml` had no `cargo` entry and no workflow ran an advisory check, so this
was invisible; GitHub listed no Cargo alert.

**Fix.** `cargo update -p serde_json`: 1.0.154 to 1.0.157 in `Cargo.lock`; `cargo audit` then reports no vulnerabilities. `desktop-rust.yml`
gains an `audit` job (`cargo install cargo-audit --locked --version 0.23.0`, `cargo audit`), which
fails on a vulnerability and reports unmaintained or yanked crates as warnings. `dependabot.yml` gains
a monthly grouped `cargo` entry for `/desktop-rust`. Eleven warnings remain (unmaintained transitive
crates such as `zvariant_derive` with no fixed release, and yanked `serde 1.0.229`); none is a
vulnerability.

---

## 2b. Second pass: the areas the first one did not reach

**Local stack.** Docker Desktop was started for this pass. Windows had reserved TCP 54292–54491
(`netsh int ipv4 show excludedportrange`), which covers every port in `supabase/config.toml`, so the
stack ran from a scratch copy of `supabase/` with the ports moved to 563xx. The repository config is
unchanged. Only the well-known local demo keys were used.

### Database (brief §6)

Checked on the schema the migrations actually produce (`supabase db reset`, then catalog queries):

- All seven `public` tables have row-level security; every policy is `authenticated`-only and scoped
  to `owner_id = auth.uid()`. `anon` has no table privilege and can execute no function in `public`.
- Direct writes are refused: `notes`, `note_tombstones`, `note_attachments`, `account_sync_state`
  and `account_deletion_requests` carry `sync_mutation_guard`, which raises `42501` unless the
  transaction-local `notelikeus.sync_mutation` is on. Only the RPCs turn it on. Over PostgREST,
  `rpc/set_config` and `rpc/begin_sync_mutation` return 404 and a `notelikeus_internal` profile 406, so
  a client cannot turn it on. Wipe-generation and account-deletion fences are `BEFORE` triggers on the
  same tables.
- **Info:** `tests.create_supabase_user` and two siblings are `SECURITY DEFINER` over `auth` and
  executable by `anon`. They are created only by `supabase/tests/database/000-setup-test-helpers.sql`,
  never by a migration, and `tests` is not an exposed schema, so they cannot reach production.
- **Info:** `notelikeus_internal.notes_account_usage` (`SECURITY DEFINER`, a trigger function) pins
  `search_path=public` without a trailing `pg_temp`. A trigger function cannot be called directly and
  API roles cannot create temporary tables, so there is no path to exploit it; not changed.

### Sync (brief §5): randomized histories, NLK-A14

The 14 scenarios in `tests/sync_scenarios.rs` are hand-picked. New:
`random_histories_converge_without_losing_or_duplicating_words`, with no new dependency: 400 seeded
histories of three devices creating, editing, deleting and syncing while the server goes offline and
loses replies, then everyone reconnects and syncs to quiescence. It requires that:

- every device equals the cloud (convergence);
- every edit was in the cloud at some point, unless its own author replaced or deleted those words
  first (no silent loss, including words moved to a conflicted copy);
- no words appear twice (retries create no duplicates).

`NLK_SEED=<n>` replays one seed with a trace. All 400 pass. **Negative control:** making a no-base
conflict keep the cloud's version instead of forking (`conflict.rs` `merge_with_cloud`) fails this
test at seed 1, **while all 14 hand-written scenarios still pass**. The first failure seen while
writing it (seed 27) was the test's own bookkeeping, not the engine: the words had moved to a
conflicted copy that the same device then edited and deleted.

### Contracts (brief §11)

Every fixture in `contracts/` is exercised by each client, with two documented exceptions:
`sync/inbound-resolution.json` is Kotlin and Rust only, because the web reaches the same end states
through pending-push markers (`contracts/README.md:30`). Only Kotlin asserts
`backup/v4-bundle-manifest.json`; the web and Rust readers run the real `.nlkbak` bundles, and Rust
refuses a newer `formatVersion` in its own test (`nlk-native/src/backup.rs:580`). No action.

### UI (brief §10), NLK-A15

Reviewed the screenshots the e2e capture spec takes of the current build (desktop light and dark,
tablet, 390 px and 320 px) and checked the result in the browser. Light and dark are consistent, and
the editor shows "Saved on this device". One defect: at 320 px the search placeholder was cut
mid-word ("Search note") with no ellipsis, so it read as a typo. `TopBar.tsx` gives the input
`text-ellipsis`; at 320 px it now reads "Search tr…" on the Trash screen, and the page still does not
scroll sideways. Low. Not reviewed: Android and the Windows window (no device or emulator here).

---

## 2c. Third pass: account deletion, and the e2e suite on every engine

**Account-deletion e2e** (`scripts/ops/account-deletion-e2e.mjs`, local Supabase, `wrangler dev
--test-scheduled`, local R2): all 36 checks pass. Two harness defects kept it from running on Windows,
neither a product issue: `npx` is `npx.cmd`, which `spawnSync` starts only through a shell; and the
synchronous wrangler calls blocked the event loop for about 15 s, so fetch reused a keep-alive socket
the Worker had closed and the DELETE failed with ECONNRESET (reproduced alone: a fetch, a 15 s
`spawnSync`, another fetch). The helper is now asynchronous.

**Browser matrix.** CI ran `chromium` and `mobile-chrome` only. `playwright.config.ts` and
`web.yml` now have eight projects: `chromium`, `mobile-chrome`, `webkit` (Desktop Safari),
`mobile-safari` (iPhone 13), `firefox`, `mobile-firefox`, `edge`, `mobile-edge`. Each is split into two
shards, so 16 jobs instead of 4. The WebKit and Firefox builds were downloaded here with the owner's
approval. Limits worth knowing: Playwright's Firefox has no `isMobile`, so `mobile-firefox` is Gecko at
a phone viewport with touch, not Firefox for Android; Edge is Blink like `chromium`; Samsung Internet
cannot be driven by Playwright at all and was not added.

The first WebKit run failed 18 tests. Six were app defects:

- **NLK-A16.** Safari does not focus a clicked button; it focuses the nearest focusable ancestor or
  `<body>`. `useFocusTrap` and the settings route remembered `document.activeElement`, so closing the
  reminder picker, the options sheet, the sort menu or settings left keyboard and screen-reader users
  at the top of the page. `focusOrigin()` now prefers the control just pressed when the browser focused
  it or something containing it; a key press clears that, so surfaces opened from the keyboard keep
  real focus. Two unit tests, the first failing before the fix.
- **NLK-A17.** For the same reason a click in the image viewer sent focus to `<body>`, out of reach of
  the dialog's key handler. The dialog takes focus (`tabIndex={-1}`), and the canvas pans by the arrow
  keys itself: after a mouse drag WebKit stopped scrolling it with them.
- **NLK-A18.** React bubbles events out of portals: the click that ends a drag in the viewer reached
  the editor's "click empty space to focus the body" handler, which focused the note behind the modal.
  Failed on Chromium too. The handler now ignores clicks outside its own DOM.
- **NLK-A19.** The grid relied on CSS scroll anchoring, which Safari does not ship. It now keeps the
  first visible card in place itself after each change to the list; where the browser already
  anchored, the card has not moved and nothing is corrected (Chromium passes unchanged).
- **NLK-A20.** The reminder field's 44 px target came from an `::after` box, which `<input>` never
  draws; Chromium passed only because `getComputedStyle` reports undrawn pseudo-elements. The field is
  now `min-h-11` itself, and the test measures its box.
- **NLK-A21.** Safari in an ordinary iPhone tab has no Notification API. Setting a reminder said
  "Notifications are blocked for this site. Allow them in your browser's site settings", a setting
  that does not exist there. It now says to add Notelikeus to the Home Screen. New e2e test, failing
  before the fix.

The other failures were test defects, fixed in the tests: CDP touch in Chromium-only specs now skips
elsewhere; WebKit reports colours as `oklab()`, now converted through a canvas; the body placeholder
check measured `::placeholder` on a contenteditable `div`, which means nothing (Chromium returned the
text colour, so the hint's contrast was never actually checked) and now measures the hint's `::before`;
two specs injected notes before guest start-up finished reading IndexedDB; the save-failure spec could
lose a race with the 1 s autosave; `mouse.wheel` does not exist in mobile WebKit; specs that named
`mobile-chrome` as "the phone" now match any `mobile-*` project; and a shared `phoneContext` helper
leaves out `isMobile` on Firefox.

Firefox and mobile Firefox then failed two tests each:

- **NLK-A22.** After an edit made offline, the editor never left "Syncing…". The push sent while
  offline stayed pending in Firefox (Chromium fails it at once), and pushes run one after another, so
  every later push, including the one the `online` event starts, waited behind it. A real connection
  that drops mid-request can hang the same way. The Supabase client's fetch (`offlineAwareFetch`) now
  fails a request at once while the browser reports no connection and fails those still waiting when
  it loses one; the lost-reply case was already handled (`pendingPushes.ts`: a retry finding its own
  words in the cloud makes no copy). Three unit tests; the e2e test that found it passes on Firefox,
  mobile Firefox, Chromium and both WebKit projects.
- Test-only: headless Firefox never settles `Notification.requestPermission()` (still pending after
  5 s; a real user's answer settles it), so the one unstubbed-permission test skips there; and in
  mobile Firefox a keystroke could land after text inserted next, fixed by waiting between the two.

Re-running the reminders spec on WebKit found a defect of this pass: a test skipped for a missing
Notification API left its browser context open, and the leaked contexts slowed later tests into
timeouts. The context is now closed before the skip (the spec ran in 2.1 min instead of 4.9). WebKit
on this machine still stretches the spec's fixed waits (a 1.2 s wait measured 2.5 to 4.7 s), so it is
marked slow there, with every assertion unchanged.

**Results here, final build:** chromium 195 passed; mobile-chrome 182; webkit 174 and mobile-safari
171 before the last fixes, then every failing spec re-run and passing; firefox 175 and mobile-firefox
171 before their fixes, likewise. The isolated UI-surfaces spec passes on the four new local projects
(12 each). `edge` and `mobile-edge` have not run anywhere yet.

---

## 3. Store save latency (NLK-A09)

`cargo test -p notelikeus-core --release --test store -- --ignored --nocapture save_latency`, this
machine (Windows 11, Core i5-7400, 32 GB, Samsung 960 EVO NVMe, Defender real-time protection on), 21 saves per size (7 at 50,000), synthetic notes of
about three lines. Before = `35e82ac3`'s `store.rs` and `attachments.rs`; after = this pass.

| Notes | File | Save median before | Save median after | p95 after | Max after | Load |
|---:|---:|---:|---:|---:|---:|---:|
| 100 | 32 KiB | 5.7 ms | 8.5 ms | 12.7 ms | 21.2 ms | 1.2 ms |
| 1,000 | 322 KiB | 6.3 ms | 11.5 ms | 18.8 ms | 20.1 ms | 4.6 ms |
| 10,000 | 3.2 MiB | 24.8 ms | 44.9 ms | 48.4 ms | 51.4 ms | 22.6 ms |
| 50,000 | 16.3 MiB | 110.4 ms | 178.6 ms | 183.8 ms | 183.8 ms | 111.8 ms |

The durability costs about 20 ms at 10,000 notes (two synced files and one tag check). A save stays
under the 100 ms budget to 10,000 notes, and it runs after the 400 ms typing pause, not on a
keystroke (PERF-09). At 50,000 notes it is over budget before and after this change; that is the
size at which PERF-09's suggested journal or per-note files would be worth building. Not changed
here: no user library near that size is known, and the change is a storage-format migration.

---

## 4. Commands run

| Command | Result |
|---|---|
| `cargo test -p notelikeus-core --test store` before the fix | 15 passed, 1 failed (the new reproduction) |
| `cargo test -p notelikeus-core` after | all passed (store 16, plus the other suites) |
| `cargo test -p notelikeus-app` after | 48 passed |
| `cargo fmt --all --check` | clean |
| `cargo clippy --workspace --all-targets -- -D warnings` | clean |
| `cargo test --workspace` | 173 passed, 0 failed, 4 ignored (perf and seeding). Includes the 6 `live_supabase` tests that return early without a stack; CI runs them with `NLK_REQUIRE_LIVE=1` |
| `npm run typecheck`, `npm run lint` (web) | clean |
| `npm test` (web, Vitest) | 199 files, 1,592 tests passed |
| `npm run build` (web) with CI's placeholder `VITE_SUPABASE_*` | built; 57 precache entries, 1,606 KiB. Without them the CSP-pinning plugin refuses, as designed |
| `npm run typecheck`, `lint`, `test` (workers/attachments) | clean; 8 files, 175 tests passed |
| `npm run test:setup-staging`, `test:retry-on-connect`, `test:pages-bundle-secrets` | passed |
| `bash scripts/ops/require-migrations-applied.test.sh` | passed |
| `desktop-rust.yml` parsed with `yaml`; `package.ps1` parsed with the PowerShell parser | no errors |
| `supabase db reset`, then `supabase test db` (local stack, ports moved to 563xx) | 42 files, 520 tests: PASS |
| `NLK_REQUIRE_LIVE=1 cargo test -p notelikeus-core --features http --test live_supabase` | 6 passed against the stack (two devices converging, account isolation, refresh, emailed code) |
| `cargo test -p notelikeus-core --test sync_scenarios` | 15 passed, including 400 random histories; the negative control fails only the new test |
| `VITE_SUPABASE_URL=http://127.0.0.1:56326 npm run test:e2e -- --project=chromium` | 194 passed, 4 skipped (9.4 min). Built before the `TopBar.tsx` class change; that change was checked in the browser at 320 px and by `npm run typecheck`, `npm run lint` and the layout unit tests (49 passed) |
| `node scripts/ops/account-deletion-e2e.mjs` (local stack, `wrangler dev --test-scheduled`, local R2) | 36 checks passed, after the Windows fixes in §2c |
| `npx playwright test --project=<p>` for chromium, mobile-chrome, webkit, mobile-safari, firefox, mobile-firefox | chromium 195 passed / 0 failed; mobile-chrome 182 / 0; webkit 174 / 1 and mobile-safari 171 / 2 (fixed, re-run passing); firefox 175 / 2 and mobile-firefox 171 / 2 (fixed, re-run passing) |
| `npx playwright test -c playwright.surfaces.config.ts` on webkit, mobile-safari, firefox, mobile-firefox | 48 passed |
| `npm test` (web, Vitest) after §2c | 200 files, 1,598 tests passed; typecheck and lint clean (29 existing warnings) |
| `cargo audit` before / after the `serde_json` update | 3 vulnerabilities / 0 vulnerabilities, 11 warnings |
| `cargo clippy --workspace --all-targets --locked -- -D warnings`, `cargo test --workspace --locked` after the update | clean; 173 passed, 0 failed, 4 ignored |
| `packaging/native/package.ps1` (full LTO release build, no certificate) | built `NotelikeusRust-2.9.0-x86_64-pc-windows-msvc.zip`; `sbom.cdx.json` is in the zip and beside it, CycloneDX 1.5, 353 components; README says "not code-signed". Needed `RUSTC_WRAPPER=` for this process: the user-level `sccache` wrapper fails on this crate with "filename or extension is too long" (os error 206), unrelated to this change |
| same with `NLK_REQUIRE_SIGNING=1` | fails with "NLK_REQUIRE_SIGNING=1 but no signing certificate was supplied", as intended |
