# Phase 4 owner decisions and release prerequisites

Phase 3's decisions #1–#18 remain in force; the Phase 4 prompt is **not** blanket approval. Status
changes and new Phase 4 decisions are below. Nothing in this column was executed without prior
owner authorization: no push, merge, tag, release, deploy, hosted migration/workflow, production
credentials, owner DB, production signing, protection/environment change, destructive cleanup,
legacy desktop removal, product-semantic change, or historical-evidence rewrite.

## A. Status of Phase 3 decisions after Phase 4

| # | Decision | Phase 4 status / what still needs the owner |
|---|---|---|
| 1 | ARCH-01 legacy Kotlin/Compose desktop | **Unchanged: freeze; removal not executed.** Owner must separately authorize any removal PR + required-check/branch-protection changes. |
| 2 | DB-02 Worker-first production rollout | **Rehearsal gap closed on disposable p4bt** (45-migration old DB, old/new Worker, real `migration up`, old-Worker refusal 403/no row/R2 orphan, reversal/fallback/rollback, recovery, ACL/trust, pgTAP 47/614). Production rollout remains **owner-gated**: confirm production `SUPABASE_SERVICE_ROLE_KEY`, exact pending set (`{20261220010000, 20261220020000}` on a 45-migration DB), backup/rollback window, monitoring/on-call, operator rights. Follow `BACKEND_ROLLOUT_REHEARSAL.md` + `ROLLBACK_RUNBOOK.md`. |
| 3 | Android release | **Still HOLD for release**, but Phase 4 closed QA3-02 (debug overlay) and G-P3-02/G-P3-05, and Phase 4 added signed-in runtime evidence (see `ANDROID_RUNTIME_QUALIFICATION.md`; QA independent run in `QUALIFICATION_REPORT.md`). Remaining before a signed release: version bump (not 2.10.1), signing secrets, `environment: production` approval, detekt disposition (2 pre-existing findings), physical-device/OEM matrix, G-P3-04 upgrade caveat acknowledgement. |
| 4 | D-06 canvas / V-06 dark palette | Unchanged: keep current defaults. |
| 5 | AND-R2/R3 reminder semantics | Unchanged: retain current semantics. |
| 6 | Windows qualification, D-12, 2.9.0 migration | **D-12 source fix + headless regression done (`a44e1ece`)**; **Windows runtime still BLOCKED** — no Windows 11/MSVC host; real Windows visual/DPI pass still required before any Windows release claim. 2.9.0 migration unchanged. |
| 7 | Owner local DB (`supabase_db_notelikeus`, 54325) | Unchanged: stopped/untouched all Phase 4; separate explicit maintenance task after backup. |
| 8 | Remaining browser / device limits | **Improved in Phase 4**: Playwright WebKit 27.2 + real Edge 155 run in user space (accessibility + gate runtime; 8-project matrix attempted by QA). Still not real Safari/iOS, not the system msedge channel, and no real screen reader/AT or real devices. Owner must accept these documented limits or require CI/real-device runs before web release. |
| 9 | SBOM, provenance and release approval environment | **Partially implemented**: Rust attestation now covers zip/`.sha256`/`.cdx.json`; Android tag release now generates/attaches `.sha256` sidecars covered by attestation. **Not implemented (owner-gated)**: Android CycloneDX SBOM, production approval environment, tag/branch protection, hosted attestation verification. Proposals in `evidence/ci/P4_PROPOSALS.md`. |
| 10 | Architecture debt (ARCH-04/09/11) | Unchanged: separate follow-up. |
| 11 | CI-P3-03 pin Wrangler | **DONE (`81871b40`)**: exact `wrangler@4.173.1` in root package/lock + `wranglerVersion` on 4 actions + `npx --no-install` everywhere; verified locally. Future bumps must update pin/lock/invariants together. |
| 12 | CI-P3-04 Rust release gate + toolchain | **DONE (`81871b40`)**: `release` needs `[changes,test,audit]` + explicit result checks; tag checkout; `rust-toolchain.toml` pins `1.100.0`. First hosted tag/dispatch still required to prove the workflow run and attestation. |
| 13 | ARCH-05 Material3/adaptive bump | Unchanged: deferred; no silent bump. |
| 14 | SBOM / attestation / release approval (expanded #9) | As #9: subjects/sha256 improved; Android SBOM, approval env, tag protection and hosted attestation proof still owner-gated. |
| 15 | App live tests in CI + historical local secret | App live tests now run in `native-live` with a strict guard (F-R3 job-level closed). Phase 2 historical local `sb_secret_…` evidence remains immutable and is **excluded from Phase 1–4 archives**; sanitization/rotation remains an owner decision in a separate change. Manual app runs without `NLK_REQUIRE_LIVE` still skip silently (proposal P4-CI-08). |
| 16 | Docs drift (OC-5) | Phase 4 updated current README/CHANGELOG/deployment runbook/SECURITY_AUTOMATION/decisions for the changes made here; any remaining ARCH-01/OC-5 drift is recorded as residual, not rewritten silently. |
| 17 | D-12 FAB overlap + Windows qualification | **D-12 code fixed (`a44e1ece`) and headlessly proven**; Windows qualification remains **NOT QUALIFIED/BLOCKED**. |
| 18 | QA3-01 account-switch reload | Unchanged: keep fix; Phase 4 QA re-runs the A→B reload lane where run (see `VERIFICATION_REPORT.md`). |

## B. New Phase 4 decisions needed before a release

| # | Decision | Recommendation | Why / evidence | Owner action |
|---|---|---|---|---|
| 19 | **Release verdict for Phase 4 code + docs** | **HOLD release** (code is reviewable/approvable; do not publish/deploy yet). | Product security PASS; backend rehearsal complete; CI pins/gates done; D-12 done; web fix done; but Windows BLOCKED, Android release prerequisites (version/signing/approval/detekt), owner-gated backend rollout, and some QA lanes bounded by the host reboot/timebox remain. | Review `RELEASE_READINESS.md` / `QUALIFICATION_REPORT.md`; explicitly approve or defer release. |
| 20 | **Detekt's 2 pre-existing findings** | Accept as baseline debt with a follow-up ticket, or authorize a small refactor/suppression in a separate PR. **Do not** claim detekt green. | `ReminderDeliveryGate.kt:26` LongParameterList; `GuestAdoptionCoordinator.kt:469` LongMethod — both present at `6ea1073e` baseline; not introduced by Phase 4. | Choose disposition (fix / suppress with justification / accept). |
| 21 | **P4-SEC-001 web reminder notification owner binding** | Accept as Low pre-existing residual or authorize follow-up binding + dismissal on sign-out/account switch. | Stale A notification clicked while B is active can open B's same-id note; no A data disclosed. | Accept residual or authorize next-phase fix. |
| 22 | **P4-SEC-002 non-F12 raw Throwable logcat sites** | Accept Low residual or authorize a small sanitization pass. | F12 paths are clean; remaining diagnostic sites outside F12 still attach raw throwables. | Accept or authorize follow-up. |
| 23 | **G-P3-04 unbound pre-upgrade reminders** | Keep fail-closed; record release-note caveat for upgrades from builds that predate owner binding. | Reminders created before binding cannot be proven owner-bound; fail closed until re-resolved. | Acknowledge caveat in release notes. |
| 24 | **Host reboot / incomplete lanes** | Re-run any lane required for release-gate evidence on a healthy host (Android signed-in independent QA, full web matrix, detekt, Windows). | Host rebooted ~19:25 CET mid-runtime; see `VERIFICATION_REPORT.md` for exact completed vs interrupted lanes; nothing interrupted is reported as passed. | Authorize a short follow-up QA window if a fully green independent matrix is required before release. |
| 25 | **First hosted release run** | After owner approvals: run PR/tag test for new Rust/Android attestation subjects, `wrangler-action` install path, Windows pinned-toolchain build, and staging deploy. | No hosted workflow/deploy was run in Phase 4. | Authorize hosted test tag/dispatch and production rollout window. |
| 26 | **P4-QA-002 guest list refresh after sign-out** | Accept as Low/Medium UX residual or authorize a follow-up list refresh on restore. | After sign-out the guest rows are restored (relaunch shows `QA guest note`), but the list stayed empty for ~6 s until force-stop/relaunch; no data loss/leak. | Accept or schedule follow-up (not fixed after final code SHA). |
| 27 | **P4-QA-001 Koin wiring fix** | **Resolved in `530ef2a5`**; QA verified prompt on-device; no owner action needed beyond release process. | Adoption prompt was unreachable on Android (`getOrNull<GuestAdoptionManager>()` null); fixed to resolve the registered `GuestAdoptionController` + wiring test; QA confirmed prompt/Not now/no-upload/Import. | Review `QUALIFICATION_REPORT.md`; include in release notes/test evidence. |
