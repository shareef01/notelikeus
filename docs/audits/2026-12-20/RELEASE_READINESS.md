# Release readiness — 2026-12-20

> **Phase 2 update (2026-12-20):** Historical Phase 1 verdict at `4f4b2e6f`. The current per-platform
> verdict, owner decisions and release gates after Phase 2 are in
> [`../2026-12-20-phase2/RELEASE_READINESS.md`](../2026-12-20-phase2/RELEASE_READINESS.md).

**Verdict: not production-ready for a release as a whole.** The web and database changes are
individually deployable after CI; Android must not claim guest-adoption parity until G-1 is closed;
Windows changes are not runtime-verified; the legacy Kotlin desktop client needs an owner decision.
Nothing in this pass was committed to main, pushed, tagged, deployed or applied to a hosted system.

## 1. Platform verdicts

| Platform | Verdict | Why |
|---|---|---|
| **Web/PWA** | **Ready to merge/deploy after CI** | Lint/typecheck/unit (1,718 tests), production build + Pages artifact verification, targeted Playwright (72 passed, 2 skipped) and the post-fix audit UI matrix (184 passed) passed; no IndexedDB, sync, auth, CSP or backup-format change. Remaining: full 8-project E2E/CI, manual screen-reader and non-Chromium checks. |
| **Database** | **Ready after local/CI validation; migration not yet deployed** | New additive migration `20261220000000_attachment_finalize_note_write_lock.sql`; pgTAP 546/546, negative control and two-session race prove it. Hosted migration has not been applied. Apply **before** claiming DB-01 in a release. |
| **Android** | **Not ready** | P1 G-1 (silent guest upload on sign-in) is open and is a shared-device privacy exposure. AND-01/AND-02 are JVM-unit verified only; no emulator/device/instrumentation, no full suite/lint/assemble in this pass. |
| **Windows (native Rust)** | **Partially verified** | RTL and copy changes pass Linux headless/pixel tests; no Windows host, so Windows runtime, DPAPI, tray, real Arabic font fallback/IME and Narrator are unverified. |
| **Legacy Kotlin desktop** | **Do not release** | Last released 2.9.0; 2.10 libraries cannot be opened; documented as unsupported now. Three required CI jobs still build it pending ARCH-01. |
| **Worker / R2** | **No change** | 198 tests/typecheck/lint pass; no deploy required for this pass. |
| **Legacy UI / PWA cache** | No schema/version change | IndexedDB stays v3; existing update/reload flows unchanged; a two-service-worker update was not reproduced in this pass. |

## 2. Release blockers

1. **AND-G1 — Android guest adoption (P1; P0 on a shared device).** Signing in uploads local guest
   notes and staged pictures to the account with no Import / Keep separate / Not now prompt. The
   Room/epoch scaffolding is test-only; there is no consent/decision store or non-Room fence.
   Acceptance criteria are in [GUEST_ADOPTION.md](../../GUEST_ADOPTION.md) and
   [AUDIT_REPORT.md](AUDIT_REPORT.md) §4.2. Until fixed, Android release notes and privacy wording
   must disclose that local notes upload at sign-in; do not advertise parity with web/Windows.
2. **ARCH-01 — legacy Kotlin desktop stance.** It is documented as unsupported now, but still
   built/tested by `Desktop build`, `windows-crypto` and `package` and described as a supported
   client in older docs. The owner must choose freeze (retire checks, relocate shared tests) or
   maintain (fix library-open regression, restore release/support path). Do not attach a 2.10+ MSI.
3. **Windows runtime verification.** The RTL fix and Pure black copy are verified under the Linux
   headless Slint software renderer only. A real Windows pass (window loop, Arabic font fallback,
   IME, Narrator/contrast, tray, DPAPI) is still required before calling Windows verified.
4. **Database migration deployment.** `20261220000000` has not been applied to hosted production.
   The SQL is additive and idempotent (`CREATE OR REPLACE`, 7-arg signature and ACL preserved,
   6-arg overload unchanged). Do not deploy the migration from a dirty worktree; commit the exact
   reviewed SQL first and dispatch through the guarded workflow.
5. **DB-02 — caller-supplied attachment metadata (P2, own account only).** A direct authenticated
   RPC can under-report `size_bytes`/`mime_type`, bypassing the 200 MB quota at operator cost. No
   cross-account access. Close via a trusted finalize path or content-claim binding before treating
   the attachment quota as an enforced billing/security boundary.

## 3. Deployment sequence (when the owner chooses to ship)

1. **Commit and review** the branch; run CI (web lint/unit/build, full E2E, Android, Rust, Worker,
   pgTAP, account-deletion E2E). Do not merge with the two-session script or local DB caveats
   unaddressed.
2. **Apply database migration** `20261220000000_attachment_finalize_note_write_lock.sql` from
   `main` through `supabase.yml` (`workflow_dispatch`, confirm project ref, `production` approval).
   No Worker change is required by this pass. Verify `migration list --linked` shows no pending.
   Rollback: restore `finalize_note_attachment_put` from `20261102000000` (only difference is the
   added note write lock); no data change.
3. **Deploy web** through the Pages workflow (migration gate passes). Smoke-test: guest create/edit/
   reload/offline, `__bold__` rendering, Enter title→body, checklist entry, labels name, diagnostics
   keyboard scroll, filters at 320×640, forced-colors if possible.
4. **Android release** only after G-1 is closed and the full unit/lint/assemble + instrumentation
   gates run. If shipping the two reliability fixes alone, write an honest release note (no guest
   parity) and re-run the full suite first.
5. **Windows release** after a Windows runtime pass; include RTL and Pure black copy; keep the
   existing Authenticode/attestation/SBOM flow.
6. **Do not publish** the legacy Kotlin MSI.

## 4. Residual risks and manual verification required

- **Manual, required before release:** Windows runtime (window, RTL/cards/editor/checklist, DPAPI/
  tray, high contrast/Narrator); Android real device/emulator (guest sign-in, reminder delivery
  including force-stop/boot, autosave on pause, account switch); web screen reader (NVDA/VoiceOver),
  WebKit/Firefox/Edge full E2E, two-tab/two-device sync, PWA update with unsaved editor; hosted
  migration and post-deploy smoke; backup restore rehearsal with images.
- **Local environment caveat:** backend verification applied the new function body to the owner's
  existing local Supabase DB without a migration-history row, then stopped the container; probe
  rows were removed and counts restored. A local reset/repair is needed before relying on
  `migration list` locally. No production system was touched.
- **Android save-failed snackbar (suspected, AND-S2):** reviewer static analysis suggests the
  `LaunchedEffect(state.saveFailed)` may cancel before the second (Discard) snackbar or `onBack()`
  because `clearSaveFailure()`/`discardUnsavedChanges()` change the effect key. Not runtime-verified;
  check on a device/Compose UI test before relying on the Retry→Discard flow.
- **Android reminder catch-up:** a reminder whose time passed while the app was force-stopped or
  offline is not replayed at launch; the reconciler arms only future reminders (AND-R3, tied to
  AND-R2). Do not describe Android reminders as exact/replayed.
- **Known open product/design items:** D-03 sticky toolbar over text, D-06 canvas hierarchy, D-07
  touch-target visual sizes, D-08 ellipsis, D-09 compact copy, D-11 phone scope label, D-12 Windows
  FAB overlap, V-02 row stretch, V-06 dark note palette, F5 editor field focus. None blocks web
  deployment individually; D-03 is the most visible.
- **Maintainability/CI:** ARCH-03 (Android tag/version/provenance), ARCH-04 (god classes/layering),
  ARCH-05 (CMP/Material pairing), ARCH-07 (path filters/secret scoping), DB-03 (race test not in
  CI), DB-04 (`pull_changes` null limit). Schedule as follow-ups; none changed in this pass.
- **Privacy/legal:** until G-1 is fixed, the published policy's "when you sign in and use sync"
  wording does not explicitly say Android uploads notes written offline; consider an interim
  disclosure if an Android release ships first.
- **No claim of production readiness** is made for any platform beyond the web candidate pending
  its normal CI and owner approval.
