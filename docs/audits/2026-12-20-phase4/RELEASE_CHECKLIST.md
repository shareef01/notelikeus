# Phase 4 release checklist (owner-operated)

**Current recommendation: HOLD release.** The checklist is the gate for a later owner-authorized
release; no item may be skipped or inferred. "Phase 4 evidence" is on the disposable p4bt/p4qa
local stacks; hosted runs were not performed.

## A. Code and review

- [x] Phase 4 code frozen at `530ef2a5a6a898998f72f766e3b2bbdca386be5f` (parent `632f12ed` = security-reviewed SHA); docs-only commit after it.
- [x] Independent security review PASS (no P0/P1/P2; `SECURITY_REVIEW.md`,
  `evidence/security/SECURITY_P4_RESULT.md`); P4-SEC-005 closed in `632f12ed`.
- [x] Independent QA report and unverified-lane list reviewed by lead (`QUALIFICATION_REPORT.md`); owner review still required for release.
- [x] `git diff --check` clean; 7 commits authored/committed by `shareef01`; no AI trailers; no
  Phase 1–3 evidence edits; no `supabase/` or `workers/attachments/src` edits.
- [x] D-12 headless regression green (`fab_geometry` 1/1; gap 4 px); live 6/6 + 1/1 + 3/3.
- [ ] **Owner approval to release** (prompt not blanket approval); release notes drafted incl.
  G-P3-04 upgrade caveat.
- [ ] **detekt disposition**: 2 pre-existing findings accepted/fixed (do not claim green).

## B. Android release (only when owner picks a version)

- [ ] Signed-in runtime evidence accepted (`ANDROID_RUNTIME_QUALIFICATION.md` + QA independent pass);
  debug APK is QA-only and does not qualify a release artifact.
- [ ] Version bump (not 2.10.1), versionCode, release notes.
- [ ] Production signing material in approved secret store only; never in repo/archive.
- [ ] `environment: production` approval gate + tag protection (owner-gated; not yet configured).
- [ ] Fresh release merged manifest verified: no cleartext, no `networkSecurityConfig` (Phase 4
  release/benchmark manifests already show this).
- [ ] Physical-device/OEM matrix (not done; emulator only).
- [ ] Rollback plan/halt staged rollout ready.

## C. Backend production rollout (Worker-first)

- [ ] Owner confirms production `SUPABASE_SERVICE_ROLE_KEY`, exact pending migrations, backup and
  rollback window, monitoring/on-call, operator rights.
- [ ] Deploy **new Worker first**; verify fallback smoke + health 405.
- [ ] Apply migrations via guard with exact allowlist (`10000`, `20000`; `00000` already present).
- [ ] Verify `migrations=47`, `worker_rpc=1`, `legacy7_auth=false`, `worker_rpc_svc=true`, queue 0,
  HTTP matrix/smoke, old-Worker refusal (403/no row), pgTAP 47/614 clean+dirty.
- [ ] Account-deletion E2E unloaded run (QA independent rerun; p4bt R2-CLI flake documented).
- [ ] Rollback runbook rehearsed with on-call (`ROLLBACK_RUNBOOK.md`).
- [ ] Owner DB `supabase_db_notelikeus` (54325) explicitly out of scope unless separately authorized.

## D. Web deploy

- [ ] Final e2e/prod build from final SHA verified (`verify:pages`), hashes recorded.
- [ ] QA independent static/matrix/targeted result accepted (standard 4 + WebKit/Edge extra projects;
  label Playwright WebKit ≠ real Safari, extracted Edge ≠ msedge channel).
- [ ] `npm ci` at repo root; pinned Wrangler `4.173.1`; staging deploy first; production deploy
  owner-authorized only.
- [ ] Rollback: previous Pages deployment or revert `cd94c160`.
- [ ] OBS-2 labels/Firefox/WebKit/Edge + OBS-1 SW two-build + F11 lanes accepted; QA3-01 reload lane
  accepted.
- [ ] Owner accepts real-browser/AT/device limits or requires CI/real-device runs.

## E. Windows / Rust

- [ ] Real Windows 11/MSVC qualification run: build/install/tray/window loop/DPAPI/SChannel/editor
  IME/RTL/Narrator/DPI 100–150% and D-12 visual check at 640×480 (BLOCKED: no host).
- [ ] First hosted Rust tag/dispatch proves pinned-toolchain build, `.cdx.json`/`.sha256` attestation
  subjects, and release gating (`needs: test/audit`).
- [ ] `cargo clippy --workspace ... -D warnings` and full workspace tests completed on the release
  candidate (interrupted by host reboot in Phase 4; Phase 3 baseline green).

## F. CI / supply chain

- [ ] First hosted PR/tag run verifies `wrangler-action@v4.1.3` install path with
  `wranglerVersion: "4.173.1"`, pinned Rust toolchain, Android `.sha256` sidecar attestation, Rust
  three-subject attestation, `apk-live` job guard.
- [ ] Android CycloneDX SBOM decision; approval environments; branch/tag protection; hosted
  attestation prerequisites; historical Phase 2 local-secret decision; ARCH-05 decision.
- [ ] No secrets/signing material in repo/archive; archive secret scan clean.

## G. Evidence, archive and cleanup

- [ ] Phase 4 docs/evidence complete and committed (docs-only commit after code SHA); code SHA vs docs
  SHA recorded.
- [ ] Archive built with Phase 4 docs/evidence + current docs/README/CHANGELOG, manifest, internal
  `SHA256SUMS`, external `.sha256` sidecar; verified `sha256sum -c`, `unzip -t`, internal
  consistent, no duplicate entries, no `.audit/`, no credentials, no Phase 1–3 raw evidence.
- [ ] Stacks/containers/volumes/emulator/ports cleaned; owner DB untouched/stopped; `.audit/`
  preserved; git branch/HEAD as intended; no push/tag/release.
