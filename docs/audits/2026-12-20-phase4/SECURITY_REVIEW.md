# Phase 4 independent security, privacy and data-integrity review

**Reviewer:** Agent 6 (`security-p4`), independent and read-only on product code/commits.
**Reviewed final code SHA:** `632f12ed34ab5e8f3a88ac1d212d2689b47d8f82` (7 Phase 4 commits,
`6ea1073e..632f12ed`; 31 files, +4,227/−210).
**Full report:** [`evidence/security/SECURITY_P4_RESULT.md`](evidence/security/SECURITY_P4_RESULT.md)
(+ `baseline-rechallenge.md`, `post-commit-verification-632f12ed.txt`,
`android-manifest-release-isolation.txt`, `android-focused-rerun-140-tests.txt`,
`web-focused-tests.txt`, `secret-scan-final-632f12ed.txt`).

## 1. Verdict

- **Product security / privacy / data integrity: PASS** — no P0/P1/P2 security or data-integrity
  defect in the Phase 4 diff; F1–F12 re-challenged and intact.
- **Release readiness: HOLD on non-security gates** — Android signed-in runtime/QA, Windows
  BLOCKED, hosted deploy owner-gated, detekt's two pre-existing findings, governance decisions, and
  explicit acceptance/follow-up of two Low pre-existing residuals. No release is authorized.

## 2. Findings and dispositions

| ID | Severity | Finding | Status |
|---|---|---|---|
| P4-SEC-001 | Low (pre-existing, non-blocking) | Web reminder notification click / `?note=` deep link carries only noteId and no owner binding; posted notifications are not dismissed on sign-out/account switch, so a stale A notification clicked while B is active can open B's same-id note. No A data disclosure; same class as Android F8, which is owner-bound. | **OPEN Low** — accepted residual/follow-up (owner decision/next phase); no release block on its own. |
| P4-SEC-002 | Low (pre-existing, non-blocking) | Raw `Throwable` still attached at non-F12 logcat diagnostic sites; F12 paths are clean (class-chain/category-only). | **OPEN Low residual**; follow-up optional. |
| P4-SEC-003 | Low (CI) | New app-live CI step filtered `signed_in_`, which also matched the offline `failed_signed_in_store_load_preserves_guest_notes`, while expecting 2 passed. | **FIXED** in `81871b40` (filter `between_installs` + exact names/count/no-skip guard; invariant test pins it). |
| P4-SEC-004 | Low (CI test) | Invariant test failed on CRLF fixture handling. | **FIXED** in `81871b40`; invariants 28/28. |
| P4-SEC-005 | Low (test gate; release integrity) | `CloudSyncControllerFailureLogTest` at `870ed898`/`d34fda76` failed: first `initCause` overwrite, then `FileNotFoundException` cause constructor compile error. Product code was fine. | **CLOSED in `632f12ed`** (IOException cause fixture): focused JVM **16 classes / 140 tests, 0 failures**; `androidApp` tests 7/7. |
| P4-SEC-001 (earlier draft) | — | Guest-reminder sign-out binding concern. | **WITHDRAWN** after trace: `persistState` sets `liveOwner`/`intentPending` before `finishTransition`; Phase 4 added explicit `liveOwner = owner` + binding-aware assertions as hardening. |
| G-P3-02 / G-P3-05 | Low | Departing alarm/notification sweep timing; raw logcat throwable in F12. | **FIXED** (`870ed898`+`3dca6918`): `finishTransition` sweep + tests; `failureDiagnostic` class-chain-only logging + 8 tests. |
| QA3-02 | Low/Med QA tooling | Debug build could not reach local HTTP QA stack. | **FIXED** debug-only `networkSecurityConfig` restricted to 4 local hosts (`870ed898`); fresh merged manifests: debug has config, release+benchmark have neither it nor `usesCleartextTraffic`; main/Gradle untouched. |
| G-P3-03 / QA3-03 | Low UX | Gate cleanup notice/Retry; duplicate toast. | **FIXED** (`cd94c160`); independent focused web tests 26/26, gate runtime on Chromium+WebKit+Edge, security reviewed; QA verifies. |
| CI-P3-03 / CI-P3-04 | Low/Med supply chain | Wrangler unpinned; Rust release gate/toolchain. | **FIXED** (`81871b40`); independently verified by security. |
| D-12 | Low visual | FAB covered card timestamp at 640×480. | **FIXED** (`a44e1ece`): +4.0 px clear gap at all reviewed sizes/densities; Windows visual pass still required. |
| Backend old-DB / Worker-first gap | High rehearsal gap | 45-migration baseline and real transition not exercised. | **CLOSED** on p4bt: old DB 45, old/new Worker, real `migration up`, legacy refusal 403/no row, reversal/fallback/rollback, recovery 47/614, ACL/trust; independently reviewed by security. |

## 3. Verified strengths (re-challenged against committed code/evidence)

- F1–F12 guards present/intact: guest coordinator restore/seal/fail-closed, AndroidSyncManager
  cleanup, ReminderDeliveryGate/NavigationIntents owner binding, web F11 owner/epoch cleanup and
  shared-session guard, SW caches limited to precache/fonts/reminders (no API caching), CSP
  `connect-src` pinned by `verifyPagesArtifacts`, CI invariants.
- Debug-only cleartext config isolated by source set; fresh merged release/benchmark manifests
  verified free of `networkSecurityConfig`/`usesCleartextTraffic`; release uses HTTPS default.
- Phase 1–3 docs, migrations, Worker source, `androidApp/src/main`, Gradle files and non-audit docs
  untouched; 7/7 commits author+committer `shareef01`, no AI trailers; `git diff --check` clean.
- Secret scan at `632f12ed` over 301–315 evidence files: 0 secrets (only 2 benign public local demo
  anon JWTs); p4bt stack.env/.dev.vars removed on teardown; owner DB untouched (`Exited (0)`).

## 4. What the reviewer could not verify

Android signed-in emulator runtime and QA's independent APK/runtime (QA/Agent 1), full Playwright
matrix/WebKit/Edge, hosted workflows/attestation/deploy, Windows runtime, real screen reader/iOS/
physical Android, and the two open Low residuals' remediation (not implemented).

## 5. Addendum — P4-QA-001 fix (`530ef2a5`) and runtime confirmation

After the `632f12ed` review, Android signed-in runtime (Agent 1) and QA independently found that
the guest-adoption prompt never appeared: `Koin.kt` requested `GuestAdoptionManager` while
`PlatformModule` registers `single<GuestAdoptionController>`; Koin's exact-type lookup returned
null, so `CloudSyncController` never observed the offer while `AndroidSyncManager` parked guest
rows and blocked sync. **No upload or data disclosure occurred** (users/notes/Worker/R2 receipts
show none before consent).

- Security independently reviewed the fix commit **`530ef2a5`** (parent `632f12ed`):
  `Koin.kt` resolves `getOrNull<GuestAdoptionController>()`; `MainViewModelWiringTest` asserts an
  offer reaches `MainViewModel.state.guestAdoptionOffer`. Diff is +7/−1 and the test only; author/
  committer `shareef01`, no trailers, `git diff --check` clean, secret scan clean; product files
  outside those two untouched; Phase 1–3 docs/migrations/Worker/`androidApp/src/main`/Gradle
  untouched. Addendum in `evidence/security/SECURITY_P4_RESULT.md` §12 +
  `post-530ef2a5-verification.txt`.
- Security/consent analysis: owner binding/fail-closed gates unchanged; same singleton controller
  already used by sync gate/workers/startup is now injected as the manager; Import is still the
  only upload path; Keep separate leaves rows parked; Not now/Back/Escape only dismiss in memory
  and call download-only path; API exposure unchanged (`GuestAdoptionManager?` only); desktop has
  no controller (still null).
- **Runtime confirmation (QA, clean APK from `530ef2a5`, emulator-5554):** prompt appeared with
  `Notes from guest mode` + Not now/Keep separate/Import guest notes; prompt-open DB/Worker/R2
  counts unchanged (no upload before consent); Not now closed the prompt without upload; Import
  copied the guest note locally; sign-out restored guest rows (list refresh lag P4-QA-002). Full
  lanes/NOT RUN in `QUALIFICATION_REPORT.md`.
- **Verdict unchanged:** product security/data-integrity **PASS**; release **HOLD** on non-security
  gates; P4-SEC-001/002 Low pre-existing residuals; detekt 2 pre-existing findings; P4-QA-002
  (guest list refresh after sign-out) recorded as a Low/Medium UX residual, no data loss/leak.
