# Phase 2 closure ledger

Status vocabulary: **Closed** = implemented and verified with evidence; **Implemented (deploy
pending)** = code/migration merged in this branch but not applied to hosted production; **Deferred**
= accepted, not implemented; **Owner decision** = needs an explicit product/owner call; **Blocked**
= cannot be verified on this host. Every claim below links to evidence in this directory or the
Phase 1 report; independent QA results are in [VERIFICATION_REPORT.md](VERIFICATION_REPORT.md).

## Android

| ID | Priority | Status | Evidence / remaining action |
|---|---|---|---|
| AND-01 | P2 | **Closed** | Phase 1 `00801b45`: autosave/save/Back serialization and duplicate-insert fix; 153 editor tests. Phase 2 editor suite 159/159 green. |
| AND-02 | P2 | **Closed** | Phase 1 `00801b45`: launch/download reminder re-arm and delivery gate; 12 tests. |
| AND-G1 | **P1** | **Implemented and JVM/Robolectric verified; ADOPTION RUNTIME NOT QUALIFIED** | `efd33351` + review fixes `247cf420`: explicit Import/Keep separate/Not now, no upload on auth, durable park/switch/restore intents, per-account decisions, fenced sync/workers/attachments/reminders/widgets, legacy fail-closed classification; F1–F5 fixed. Tests: coordinator 23, manager 4, dialog UI 4, backup exporter 9; detekt 0. Emulator baseline (pre-fix) verified guest local note/picture + no upload while guest, but **stopped before the prompt/Import/Keep/Not now** (time-box). Requires new Android release + post-fix device/emulator qualification; not backported to 2.10.1. |
| AND-S1 | P3 | **Closed** | `efd33351`: failed post-session cleanup always refreshes account state, returns explicit `SignOutLocalCleanupPendingException`/string, keeps gate closed and recovers from durable intent; marker-failure tests included. |
| AND-S2 | P2 | **Closed** | `ef3f8564`: red pre-fix Compose UI test (2/3 failed; Discard prompt never appeared, `backs=0`), green 3/3 desktop UI + 5/5 recovery tests + 159/159 editor unit tests. |
| AND-R2 / AND-R3 | P3 | **Owner decision** | Delivered reminders retain a past timestamp; missed-while-stopped/offline reminders are not replayed. Phase 1 narrowed comments/CHANGELOG; not changed in Phase 2. Decide delivery-state/catch-up semantics. |

## Database and backend

| ID | Priority | Status | Evidence / remaining action |
|---|---|---|---|
| DB-01 | P2 | **Closed** (Phase 1) | `c8000a11` migration `20261220000000`: note write lock before quota lock; 5 pgTAP tests; two-session race. Phase 2 full pgTAP 47 files/611 tests re-run by QA. |
| DB-02 | P2 | **Implemented (deploy pending)** | `9c15b795` + `200ae2e0`: `finalize_note_attachment_put_worker` service-role-only over shared core; old 7/6-arg finalizers keep signatures/bodies but lose authenticated EXECUTE; Worker derives owner from JWT and sends actual body length/normalised MIME, falls back only when trusted RPC absent, fails closed without service key. QA independent abuse: direct authenticated/anon RPCs 403/401; Worker row exact bytes/MIME. Review fixes: legacy authenticated test (49/49), Rust live test uses trusted RPC, Worker-first allowlist/secret handling. **Not deployed.** Follow [BACKEND_TRUST_AND_MIGRATION.md](BACKEND_TRUST_AND_MIGRATION.md). |
| DB-03 | P3 | **Closed** | `9c15b795`: deterministic `scripts/ops/attachment-finalize-delete-race.test.sh` (finalize-vs-delete, concurrent quota) wired into `supabase.yml`; 9/9 + negative controls caught (note-lock 4 failures, finalize-locks 8 failures with quota overshoot). |
| DB-04 | P3 | **Closed** | `9c15b795`: `pull_changes` normalises `COALESCE(p_limit,100)` clamped 1..1000 and compares `has_more` to the effective limit; 19 new pgTAP checks. Corrected finding: `NULL` previously returned 1 row with `has_more:null`, not unbounded. |
| — | — | **Owner precondition** | Confirm `SUPABASE_SERVICE_ROLE_KEY` exists for the production Worker before the DB-02 migration; Worker deploy now fails early without it. |

## Web UX

| ID | Priority | Status | Evidence / remaining action |
|---|---|---|---|
| D-01, D-02, D-04, D-05, D-10, D-13 | P2/P3 | **Closed** (Phase 1) | Phase 1 web fixes; audit UI 184 tests green in Phase 2. |
| D-03 | P2 | **Closed** | `15f7bf55`: toolbar is a non-scrolling opaque band above `[data-editor-scrollport]`; before 2–4 lines covered at 320/390/640/1280/1440, after 0 covered lines in light/dark/AMOLED/forced-colors. Measured and screenshot evidence in `evidence/web-d03/`; E2E `editor-toolbar-layout.spec.ts` 7/7 chromium + 7/7 mobile-chrome; full QA matrix running. |
| D-07 | P3 | **Partially closed** | `15f7bf55`: 44 px effective targets for editor header/format buttons, checklist remove, labels rename/delete. Compact card chips, card selection circle and view radios left (44 px would overlap neighbours); bottom-bar 40 px buttons untouched. |
| D-08 | P3 | **Closed** | `15f7bf55`: preview-only blank-line collapsing (`cardPreview.ts` 6 unit tests); no lone ellipsis lines. |
| D-09 | P3 | **Closed** | `15f7bf55`: renamed "Compact — denser cards" (measured: at 1280 same 3 columns; at 1440 expanded 3 vs compact 4, so "more columns" was not guaranteed). |
| D-11 | P3 | **Closed** | `15f7bf55`: phone-only "Viewing Archive/Trash" status pill under pinned search (`TopBar.tsx` + test + E2E). |
| D-14 | P3 | **Closed** | `15f7bf55`: empty note body no longer stretches; `+ Add checklist` cue 124 px below body top at 390 and 1280. |
| D-06 / V-06 | P3 | **Owner decision** | Keep existing tokens (web/Android `surface` shell; Windows `background` canvas; V-06 dark note palette) and document, or fund a cross-platform token change (needs Windows runtime). Recommendation: keep defaults. |
| D-12 | P3 | **Blocked on Windows runtime** | FAB/timestamp overlap at 640×480; source unchanged since Phase 1, not reproduced on a Windows host in Phase 2. |
| V-02 | P3 | **Deferred** | Equal-height row stretch; no regression found, no fix attempted. |
| F5 | P3 | **Deferred** | Editor body/textarea focus is caret-only; not scored as an accessibility failure. |
| QA2-01 | P2 (discovered Phase 2) | **Closed** | Pre-existing: after account deletion on another device, reload kept deleted local notes/session and raw error until visibility/online event. `15f7bf55` covered first hydration; QA found reload uses the realtime baseline instead, so `df6d8233` also handles NL003 in the realtime `onError` and `retryNotesLoad`. QA two-device auth-flows **23/23** on `df6d8233`; unit/typecheck pass. |

## Architecture / CI / tooling

| ID | Priority | Status | Evidence / remaining action |
|---|---|---|---|
| ARCH-01 | P1/P2 | **Owner decision** (freeze recommended) | `17988cb1`; freeze plan in [the ARCH-01 memo](ARCH_01_FREEZE_MEMO.md): legacy Kotlin desktop last released 2.9.0, cannot open post-2.10 libraries; still built by three required CI jobs. Remove target/checks only after owner approval and branch-protection coordination. |
| ARCH-03 | P2 | **Implemented; live verification pending** | `17988cb1`: `require-release-version.mjs` guards tag↔`versionName` in Android build and release jobs (8/8 tests); provenance attestation added to tag-only release job (untested live; repo attestation prerequisite). SBOM not added; assessed follow-up. Release approval gate (`environment: production`) left as owner decision. |
| ARCH-04 | P2 | **Deferred** | God classes/layering; incremental refactor. New guest coordinator is ~1.3k lines with narrow interfaces and detekt suppressions documented; no broad split attempted. |
| ARCH-05 | P2 | **Documented; dependency bump pending** | `17988cb1`: resolved graph verified (CMP 1.13.0, Material3 1.12.0-alpha03, adaptive 1.3.0; no skiko split; `verifyComposeLine` passes); pairing mismatch documented in `libs.versions.toml`/`DECISIONS.md`. Move to Material3 1.13.0 + adaptive 1.4.0-alpha01 with checksum regeneration when network/cache allows. |
| ARCH-07 | P2 | **Closed** | `17988cb1`: Rust `changes` job covers `scripts/ops/**`, lockfiles and web fixture inputs; Worker paths include guard/deploy tests; Supabase secrets removed from job scope and placed only on dispatch-gated steps; account-deletion paths updated. actionlint clean. |
| ARCH-09 | P3 | **Deferred** | Duplicated Android/desktop sync managers; unchanged. |
| ARCH-10 | P3 | **Closed** | `17988cb1`: `@types/node` 26→24 matching Node 24, `.nvmrc` added, stale CMP/Room/detekt comments corrected. |
| ARCH-11 | P3 | **Deferred** | 27 MB audit images, duplicated fonts/test fakes; heavy evidence kept under `/tmp`/this directory not bloating wider repo (new screenshots copied are small). |

## Cross-cutting gates and limits

- **Release verdicts:** see [RELEASE_READINESS.md](RELEASE_READINESS.md). No push, release, deploy or
  hosted migration was performed.
- **No Windows runtime claim:** D-12, ARCH-01 freeze execution, Windows Rust install and Windows
  Compose MSI were not run on this Linux host.
- **Browser qualification limits:** Chromium, mobile-chrome, Firefox and mobile-firefox runnable;
  WebKit/mobile-Safari missing host dependencies; Edge/mobile-edge unavailable. QA reports exact
  results and does not rename unavailable projects.
- **Android runtime:** qa2 ran the emulator checklist on `efd33351`; result is recorded in
  [ANDROID_GUEST_ADOPTION.md](ANDROID_GUEST_ADOPTION.md). JVM/Robolectric alone does not prove
  SQLCipher/Keystore/AlarmManager/WorkManager/TalkBack behaviour.
- **Owner local DB:** `supabase_db_notelikeus` on 54325 was never started or altered. If the owner
  wants the DB-01/DB-02 migrations applied to that local database, follow the repair plan in
  [BACKEND_TRUST_AND_MIGRATION.md](BACKEND_TRUST_AND_MIGRATION.md) with explicit owner consent.
