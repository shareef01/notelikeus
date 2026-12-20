# Notelikeus engineering, product and UX audit — 2026-12-20

> **Phase 2 update (2026-12-20):** This file is the historical Phase 1 snapshot at HEAD `4f4b2e6f`.
> Phase 2 work continued from that HEAD and is recorded in
> [`../2026-12-20-phase2/`](../2026-12-20-phase2/): AND-G1 and AND-S1 are implemented in `efd33351`,
> AND-S2 is confirmed and fixed in `ef3f8564`, DB-02/03/04 are implemented in `9c15b795`, D-03/P3
> web items and a deleted-account reload fix are in `15f7bf55`, and ARCH-03/05/07/10 and the ARCH-01
> freeze memo are in `17988cb1`. The closure ledger is
> [`../2026-12-20-phase2/CLOSURE_LEDGER.md`](../2026-12-20-phase2/CLOSURE_LEDGER.md). Where this
> snapshot and the Phase 2 ledger differ, the Phase 2 ledger is current.

**Branch:** `audit/2026-12-20-comprehensive`
**Starting HEAD:** `ae327d80` (local `audit/android-reliability`, 7 commits over `f46b3232` = origin/main)
**Production reference:** not contacted or changed. No deploy, release, tag, push or hosted migration was
performed. Local `main` pointed at `35d616d0`; `origin/main` was `f46b3232`.
**Method:** Agent Team (lead + seven specialist teammates), read-only discovery first, then
non-overlapping implementation across web, Android, Windows/Rust, database and documentation; QA and
design ran independent checks; a separate reviewer inspected the integrated diff.
**Evidence:** [`evidence/`](evidence/) and the command logs recorded in [`VERIFICATION_REPORT.md`](VERIFICATION_REPORT.md).

## 1. Executive summary

Notelikeus at `ae327d80` is in good shape: **no P0 data-loss or isolation defect was reproduced in
the web, Rust or database code**, the security model held up under a defensive review, all 541
existing pgTAP assertions passed, the web unit suite (1,721 tests), the web audit UI matrix (184
tests), 12 isolated UI-surface tests and the headless Rust suites passed. The visual audit across
329 states (nine viewports, light/dark/true black) found **zero horizontal overflow and zero
console errors**. The one P1 with P0-level consequences on a shared device is Android guest
adoption (AND-G1, open).

The audit still found and fixed real, user-visible defects:

- **P1 web editor:** pressing Enter in the title and typing immediately put the first keystrokes in
  the title (`Title 1B` / `ody text`, reproduced in 3/5 runs). Fixed with synchronous focus.
- **P1 Android privacy/contract gap (open):** guest notes and pictures still upload silently on
  sign-in; the agreed Import / Keep separate / Not now contract is not implemented. This is a
  release blocker for Android and is recorded in [GUEST_ADOPTION.md](../../GUEST_ADOPTION.md).
- **P2 data-integrity:** an attachment finalization racing a note deletion could leave a live,
  unreclaimable attachment row on a tombstoned note. Fixed by a narrowly scoped PostgreSQL migration
  (`20261220000000`), proven with a negative control and a two-session reproduction.
- **P2 Android:** a keystroke, explicit save or Back during an in-flight autosave could cancel the
  write after Room inserted the row and before the editor adopted its id, so the next save inserted
  the note again. Fixed; red→green test evidence (3/4 failing before).
- **P2 Android reminders:** synced reminders never armed alarms, and stale alarms rang after a note
  was deleted/archived/cleared. Fixed with a launch/download reconciler and a delivery gate.
- **P2/P3 web/Windows parity:** `__bold__` was read as bold on Android and Windows but mangled on the
  web (and rewritten on edit); right-to-left text aligned left on Windows; phone toasts were capped
  at half the viewport; the Filters sheet hid its primary action; creating a note from a search
  made it vanish; a blocking DB error left New note live; selected states vanished in forced-colors
  mode; several focus/a11y defects (nested confirm focus, labels accessible name, diagnostics
  keyboard access, checklist entry). All are fixed with regression coverage.
- **Documentation:** current-status claims contradicted HEAD (Android guest adoption, legacy Kotlin
  Windows support, Tauri, guest-adoption "moves on every client"). Reconciled; historical audit
  documents now carry snapshot banners.

The mission is **not** production-ready for a release: Android guest adoption remains open, Windows
runtime could not be exercised, the new migration is not yet deployed, and the legacy Kotlin desktop
app needs an owner decision. See [RELEASE_READINESS.md](RELEASE_READINESS.md).

## 2. What was inspected

| Area | Scope |
|---|---|
| Web/PWA | `web/src` (218 unit files), `web/e2e` (58 specs + new ones), editor/TipTap, IndexedDB, sync, reminders/service worker, offline/outdated-tab, accessibility, 320–1920 px, light/dark/true-black/forced-colors |
| Android/Kotlin | `androidApp`, `composeApp` (sync, Room/SQLCipher, account isolation, guest-adoption scaffolding, editor autosave, reminders, accessibility); JVM tests, detekt, desktop compile |
| Windows/Rust | `desktop-rust` (core store/writer/backup, app service, `nlk-native` Slint UI, controller, RTL, focus/keyboard, contrast); Linux headless Slint renderer and tests |
| Backend/security | `supabase/migrations` (45 files), pgTAP, RLS/RPC grants, wipe generations, tombstones, attachment claims/finalize/delete/sweep, Worker + R2, shared `contracts/` |
| Product design/UX | 329 rendered states, 9 viewports × themes, all major journeys and empty/error/offline states; Android/Windows evidence reviewed where no runtime exists |
| Repository quality | Architecture boundaries, module sizes, dead code, docs contradictions, CI/release workflows, secret scan, dependency/tooling drift |

## 3. Architecture verified at HEAD

- **Web:** React 19, TypeScript, TipTap 3, Zustand 5, IndexedDB with AES-GCM sealing, Workbox
  inject-manifest PWA, dynamic import chunks. IndexedDB remains at schema v3; no downgrade.
- **Android / legacy Kotlin desktop:** Kotlin 2.4, Compose Multiplatform 1.13, Room 2.8 + SQLCipher,
  Koin, Glance widget, WorkManager sync, AlarmManager reminders. `jvmMain` is shared by Android and
  the legacy desktop target.
- **Windows:** native Rust 2024 + Slint 1.19 (`nlk-native`, `notelikeus-app`, `notelikeus-core`,
  `nlk-cli`). Kotlin Compose desktop (MSI) was last released in 2.9.0 and is now legacy/unsupported;
  Tauri was removed in #574 (2026-12-05). `desktop-rust/README.md` was updated to say so.
- **Backend:** Supabase Postgres 17, RLS and revision/wipe/attachment RPCs; Cloudflare Worker + R2;
  shared contracts tested by TypeScript, Kotlin and Rust.
- **Guest adoption:** explicit choice is implemented on web and native Rust; Android and legacy
  Kotlin desktop still auto-upload. The Android Room v13/v14 `parked_guest_*` protocol and
  `LibraryReadinessFence` remain test-only.

## 4. Findings and status

Severity: **P0** irreversible loss / isolation failure / destructive corruption; **P1** serious
functional, reliability, core-workflow or privacy defect; **P2** meaningful usability, parity,
integrity or maintainability problem; **P3** polish/documentation/optional.

### 4.1 Fixed in this pass

| ID | Sev | Platform | Finding | Fix / evidence |
|---|---|---|---|---|
| WEB-01 | **P1** | Web | Enter in title then typing sent first keys to the title (`Title 1B`/`ody text`; 3/5 runs). TipTap `commands.focus()` deferred DOM focus to rAF. | Synchronous `view.focus()` + `Selection.atEnd`; new `editor-focus.spec.ts`; 5/5 clean afterwards. |
| WEB-02 | P2 | Web | `[] ` shortcut was wrong vs Android: empty note got a literal `"[]"` item; a written note was converted lossily. | Convert only when the note is blank except the trigger; clear trigger first; otherwise keep text. |
| WEB-03 | P2 | Web | `+ Add checklist`, toolbar Checklist, `[] ` left focus on `<body>`; Convert-to-text/removing last item lost focus. | Layout-effect focus + `data-checklist-item`; `useRichNoteEditor` content sync moved to `useLayoutEffect`; 18/18 e2e. |
| WEB-04 | P2 | Web | Nested Delete confirmation in Note options tore down the options focus trap; Escape → Escape left focus on `<body>`. | `closeOnEscape` held in a ref; unit + `dialog-a11y` regression; after: More options focused. |
| WEB-05 | P2 | Web | Labels rows failed WCAG 2.5.3 (`label-content-name-mismatch`): visible count omitted from accessible name. | `aria-labelledby` names both spans; axe clean light/dark/390; test. |
| WEB-06 | P2 | Web | Diagnostics `<pre>` was scrollable but not keyboard focusable (WCAG 2.1.1, axe serious). | `role="region"`, label, `tabIndex=0`, focus ring; axe clean; test. |
| WEB-07 | P3 | Web | Settings showed "Sign in" and "Create account" rows that opened the same one-flow screen. | One "Sign in or create an account" row; dead prop plumbing removed; tests. |
| WEB-08 | P2 | Web | `__bold__` (bold on Android/Windows) was parsed as italic + literal underscores, corrupted following `_italic_`, and was rewritten into malformed markers on edit. | `__bold__` in parser/preview; serialization normalizes to `**`; unit + runtime evidence; dead third renderer removed. |
| WEB-09 | P2 | Web | Phone toasts shrink-fitted to 195 px (half of 390) and wrapped to four lines. | `w-max` + existing viewport clamp; new e2e measures >240 px and in-viewport. |
| WEB-10 | P2 | Web | Filters sheet Show/Save/Clear actions were below the fold at 320–390 and 1280×720; header/actions scrolled away. | Sticky opaque footer; new 320×640 `toBeInViewport` test. |
| WEB-11 | P2 | Web | A note created from search/a smart view/filter vanished on return with no feedback. | Composing from a narrowed view clears the narrowing; new e2e search→create→visible. |
| WEB-12 | P2 | Web | Blocking outdated-DB error left New note/FAB/filter controls live; opening a composer could not save. | Hide New note/FAB and the filter row, and decline `N` and New note, while a blocking error is shown; the search field remains but cannot start a composer; extended outdated-DB spec. |
| WEB-13 | P2/P3 | Web | In forced colors, selected filters/view/settings and note-colour swatches collapsed to near-identical white/black. | Highlight/HighlightText selected states; swatches keep hue with system border; forced-colors e2e (Chromium). |
| WEB-14 | P3 | Web | Unpaired conflict copy offered "Keep both"/"Kept both versions" when only one version exists. | "Keep this copy"/"Kept this copy."; unit test. |
| WIN-01 | P3 | Windows | Arabic note text aligned left in cards, editor, preview and review (Slint `start` maps to parley `Left`). | `view::text_is_rtl` first-strong resolution; alignment wired through cards/editor/preview/review; direction assertions for cards/editor and pixel checks for reading paragraph, checklist rows and review in `tests/rtl.rs`; rendered frames in `evidence/windows/`. |
| WIN-02 | P3 | Windows | Live checklist row direction would stay stale while typing (rows are not rebuilt to keep the caret). | Pure callback reads direction from the field's live text; pixel test digits→Arabic. |
| WIN-03 | P3 | Windows | Black theme was called "AMOLED black" on Windows vs "Pure black" on web/Android. | Copy aligned; Slint UI test updated. |
| AND-01 | P2 | Android | A keystroke/save/Back during an in-flight autosave cancelled it; duplicate insert possible after Room commit before id adoption. | Only the 1 s countdown is cancelled; writes run behind `saveMutex`; 4 new tests (3 red before fix, green after); 153 editor tests pass. |
| AND-02 | P2 | Android | Reminders synced as note fields never armed alarms; stale alarms rang for deleted/archived/cleared/postponed notes. | `ReminderAlarmReconciler` at launch and after download; `ReminderDeliveryGate` at delivery (fails open); 12 new tests; unit-tested only. |
| DB-01 | P2 | Database | `finalize_note_attachment_put` raced `apply_note_delete`, leaving a live attachment row on a tombstoned note that neither sweep nor quota cleanup could reclaim. | New migration `20261220000000` takes `note_sync_write` then quota lock (same order as wipe/account deletion); pgTAP 5/5, full 546/546, negative control 2 failed before, two-session repro refused after. |
| DOC-01 | P2 | Docs | Guest adoption, legacy Windows support, Tauri and "moves on every client" claims contradicted HEAD. | README, SECURITY, BACKEND_ARCHITECTURE, PLATFORM_FEATURES, GUEST_ADOPTION, desktop-rust README and historical banners updated. |
| REPO-01 | P3 | Web | `MarkdownPreview.tsx` (a third divergent markdown renderer) and three `markdown.ts` helpers were referenced only by themselves/their tests. | Deleted; live functions and tests kept; unit suite still green. |

### 4.2 Open, deferred or blocked

| ID | Sev | Platform | Finding / reason | Next step |
|---|---|---|---|---|
| AND-G1 | **P1** | Android | Guest notes and pictures still upload to whichever account signs in first; no Import / Keep separate / Not now, no fingerprint/decision memory, no "Keep separate" namespace. On a shared device this is a P0 privacy exposure. Full contract in `GUEST_ADOPTION.md`; test-only Room scaffolding exists. | Dedicated, reviewed implementation across auth/sync/repository/attachments/UI and recovery; release blocker for Android. |
| ARCH-01 | P1/P2 | Legacy Kotlin desktop | Unreleased since 2.9.0 and known unable to open post-2.10 libraries, yet still documented as supported and built by three required CI jobs. Docs now say legacy/unsupported; code/CI untouched. | Owner decides freeze (retire checks, relocate shared tests) or maintain (fix library open, release path). |
| DB-02 | P2 | Database | `finalize_note_attachment_put` trusts caller-supplied `size_bytes`/`mime_type`; an authenticated owner can under-report stored bytes and exceed the 200 MB quota at operator cost (own account only). | Move finalization behind a Worker/service-role trusted path or bind size/mime into content claims; needs migration + Worker plan. |
| D-03 | P2 | Web | Sticky editor formatting pill covers body text while scrolling (whole line at 390, line start at 1280). | Move toolbar outside the scrollport or give it an opaque full-width band; needs design/layout work. |
| D-06 | P3 | Design | Web shell/sidebar paint `surface` while Windows paints `background` canvas + surface cards; documented canvas token unused on web. | Decide canvas vs surface hierarchy cross-platform. |
| D-07 | P3 | All | Several touch targets are 28–40 px (all ≥24 px AA): editor header/format buttons, checklist remove, labels rename/delete, chips. | Apply `tap-target` and enforce 44 px in touch-target spec. |
| D-08 | P3 | Web | Lone "…" line in List/Compact previews after blank lines + clamp. | Collapse blank lines in card preview; add test. |
| D-09 | P3 | Web | "Compact — more columns" is only denser at ≤1280 (same columns as Grid). | Rename "Compact — denser cards" or lower min width. |
| D-11 | P3 | Web | Phone Archive/Notes scope not labelled in chrome. | Add scope label near search when not Notes. |
| D-12 | P3 | Windows | FAB covers card timestamp at 640×480 (source unchanged since #505; not re-captured at HEAD). | Desktop-specific placement/scroll-aside. |
| D-14 | P3 | Web | Empty note's `+ Add checklist` sits far below "Start writing…". | Minor layout polish. |
| F5 | P3 | Web | Editor body/textarea focus is caret-only; other buttons show rings. Not scored as WCAG failure. | Decide if editor fields need a ring; keep caret-first editing. |
| AND-S1 | P3 | Android | `signOut` runs `isolator.isolate()` inside `onSuccess` without failure handling; a failed durable marker write throws after session end (recovered next launch). | Product decision on what to show; handle failure explicitly. |
| AND-R2 | P3 | Android | A delivered reminder remains as a past timestamp and can be treated as missed on next boot. | Product decision (clear on delivery?). |
| AND-R3 | P3 | Android | A reminder whose time passed while the app was force-stopped or offline is not replayed at next launch; the new reconciler arms only future reminders. | Decide delivery-state/catch-up semantics with AND-R2; current comment/CHANGELOG narrowed. |
| AND-S2 | P2 (suspected) | Android | Reviewer static analysis: `EditorScreen.kt` `LaunchedEffect(state.saveFailed)` calls `clearSaveFailure()` and `discardUnsavedChanges()` (which flip `saveFailed`) before awaiting the second snackbar and `onBack()`; the keyed effect may be cancelled at that suspension, so the Retry→Discard step or `onBack()` may not run. Pre-existing; not runtime-verified and no Compose UI test covers it. | Verify on emulator/Compose UI test; if confirmed, keep `saveFailed` stable until after `onBack()` or use a stable effect key/state machine. |
| ARCH-03 | P2 | CI/release | Android tag has no tag↔`versionName` check and no provenance/SBOM, unlike Rust; tag push auto-publishes release. | Add version check; consider attestation/SBOM; document accepted risk. |
| ARCH-04 | P2 | Kotlin/Rust | God classes (`NoteSyncEngine` 2.4k lines, `EditorViewModel` 1.5k, `controller.rs` 2.4k) and `data.sync`→`ui.main` layering cycles. | Incremental extraction; move status/event types out of UI. |
| ARCH-05 | P2 | Tooling | CMP 1.13.0 + Material3 1.12.0-alpha03 pairing unverified; D32/comments stale. | Resolve runtime classpath, verify pairing, update decision record. |
| ARCH-07 | P2 | CI | Path filters miss `scripts/ops/**` and web fixture inputs for Rust `native-live`, and the Worker deploy-config test; Supabase preflight exposes secrets at job scope. | Add paths, scope secrets to dispatch-gated steps. |
| DB-03 | P3 | Database | Two-session race regression is a temporary script, not in CI. | Add to `scripts/ops` + `supabase.yml` database-tests. |
| DB-04 | P3 | Database | `pull_changes(p_limit => null)` is unbounded (own changes only). | Treat null as a default/limit or document. |
| ARCH-09/10/11 | P3 | Repo | Duplicated Android/desktop sync managers; version/comment drift (`@types/node` 26 vs Node 24, stale CMP/Room comments); 27 MB audit images, duplicated fonts/test fakes. | Incremental cleanup; see architecture report in ledger. |

## 5. Historical findings reconciliation (prompt §6)

- **6.1 Guest adoption and account isolation.** The web and native Rust explicit-choice flows are
  implemented and tested. **Android remains open** (G-1 above): the contract is not wired, and the
  old `LocalAccountIsolator` first-sign-in upload is still the production path. Existing account
  switches/sealed accounts are safe and covered by prior tests. Docs corrected.
- **6.2 Windows persistence.** Prior durability/writer/backup fixes remain in place; baseline
  `cargo check --workspace --all-features --locked` and focused Rust tests pass on Linux. **Windows
  runtime was not available**, so crash/DPAPI/sharing/shutdown behaviour remains unverified here;
  no claim of Windows runtime verification is made.
- **6.3 Web data integrity and PWA.** Schema v3 and compare-and-write remain intact; prior
  multi-tab/outdated-tab/save-failure fixes were not regressed. The new focus/editor changes are
  covered by unit and Playwright tests. PWA update and multi-tab flows were inspected by QA; a
  two-service-worker update was not reproduced in this pass.
- **6.4 Attachment lifecycle.** Content claims and fail-closed Worker checks were reviewed and
  found sound. A finalize/delete race (DB-01) was found and fixed. Caller-supplied quota metadata
  (DB-02) remains open. No security weakening; migration is additive and schema-first.
- **6.5 Conflicts and backup portability.** Conflict pairing still relies on the
  `" (conflicted copy)"` title suffix as a best-effort fallback; ambiguous titles are not paired,
  so no wrong pairing is shown. A backward-compatible `conflict_of` provenance field was **not**
  added (protocol + migration across clients; deferred). Backup archive limits, duplicate-entry
  rejection, unsafe paths, depth/size caps and cross-client fixtures were reviewed and remain
  covered by unit/contract tests; no new defect was found. Unpaired conflict copy copy was fixed.

## 6. Security and privacy review

- No committed secrets found; workflows pin actions to SHAs, top-level permissions are read-only,
  deploy jobs are gated by environments/`workflow_dispatch`, release jobs verify migrations.
- RLS/grants reviewed for notes, tombstones, attachments, claims, quotas and deletion; no `anon`
  table privilege; `claim_note_attachment_content` is the only public `SECURITY DEFINER` with pinned
  search path and anon revoked; `clear_note_tombstone` remains revoked.
- Attachment race fixed; quota metadata trust gap reported (DB-02, own-account only).
- Local Supabase disclosure: backend verification started the owner's existing local DB container
  (`supabase_db_notelikeus`, port 54325), ran pgTAP/throwaway probes/two-session scripts, cleaned
  probe rows (baseline counts restored), applied the new function body manually **without** a
  migration-history row, and stopped the container. No hosted project, volume reset or production
  data was touched. The local dev DB differs from its migration history until reset/repair.
- No production systems were probed or modified.

## 7. Limits

- **Windows runtime:** unavailable (Linux host). Rust RTL tests use the headless Slint testing
  backend/software renderer; Windows DPAPI, tray, real font fallback, Narrator and high contrast
  were not run.
- **Android:** no device/emulator/instrumentation in this pass. Reminder delivery and guest sign-in
  are unit/source verified only; full unit/desktop/lint suites were not re-run.
- **Web:** Chromium only; Firefox/WebKit/Edge not run post-change. Signed-in Supabase flows,
  account deletion, cross-device sync and two-service-worker update were not run. Full 8-project
  E2E was not run; targeted specs and audit UI matrix were.
- **Backend:** full local Supabase API stack/Worker lifecycle/account-deletion E2E and hosted
  verification were not run; pgTAP ran against the local DB container.
- **Design:** web only at runtime; Android/Windows judged from source and existing dated evidence.
- **Screen readers, real touch hardware, OS zoom, real forced-colors OS theme** were not available;
  browser/axe emulation and DOM inspection were used.
