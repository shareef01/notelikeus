# Evidence index

All files here are copies from this run; original logs/artifacts lived under `/tmp/notelikeus-*`
and were not committed to git history except as shown. No production data is included.

| Directory | Contents |
|---|---|
| `web-d03/` | D-03 before/after screenshots and measured line-overlap JSON at 390×844 and 1280×720 (plus 320×640 top/measurements); `web-d03/after-390x844-light-scrolled.png` vs `before-390x844-light-scrolled.png` is the primary pair. |
| `web-p3/` | After screenshots for D-08, D-09, D-11 and D-14. |
| `android/` | JUnit XML for `GuestAdoptionCoordinatorTest` (23), `AndroidSyncManagerGuestAdoptionTest` (4), `NoteBackupExporterTest` (9); detekt SARIF (0 findings); AND-S2 red/green editor XML. |
| `android-runtime/` | QA's `ANDROID_RUNTIME_RESULT.md`, emulator screenshots (01–17) and logcat (no FATAL) from the pre-review-fix `efd33351`/`ef3f8564` baseline. |
| `backend/` | Backend-trust's empty-DB replay/pgTAP, race scripts and controls, DB-02 abuse, Worker guards/lifecycle, account-deletion E2E logs (from QA's independent final pass on `9c15b795` / `200ae2e0`). |
| `qa/` | QA's `QUALIFICATION_REPORT.md`, web hashes, auth-flows fix result, SW/multi-tab/unavailable-browser logs and other final-run artifacts copied from `/tmp/notelikeus-phase2-qa/`. |

Key files outside this directory:

- Phase 1 baseline and evidence: [`../../2026-12-20/`](../../2026-12-20/)
- QA raw workspace (not committed): `/tmp/notelikeus-phase2-qa/`
- Web-editor before/after set (not all copied): `/tmp/notelikeus-phase2-web-editor/{before,after}/`
- Original backend-trust isolated stack logs: not preserved after stack removal; QA's independent
  rerun copies are in `backend/`.
