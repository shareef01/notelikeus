# Phase 4 rollback runbook

Scope: changes in `6ea1073e..530ef2a5` (8 commits; `530ef2a5` adds P4-QA-001 Koin wiring fix) plus the docs-only Phase 4 commit. No production
deploy was performed in Phase 4; this runbook is for the owner's later rollout. Never print secrets;
use the operator's secret store/environment. Owner DB `supabase_db_notelikeus` (54325) is out of
scope.

## 1. Decision tree (fast)

| Symptom | Action |
|---|---|
| New Worker deployed on old DB misbehaves, migrations not yet applied | Roll back Worker to old build (`4f4b2e6f` behaviour). Old DB + old Worker was proven 11/11; no migration rollback needed. |
| Migrations applied, new Worker deployed, bug found | **Roll forward/prefer**: new Worker + migrated DB is the trusted state. If you must roll back Worker, keep new Worker live; do **not** run old Worker on a 47-migration DB (old Worker on migrated DB returns 403 and leaves orphan R2 bytes — verified 3/3). |
| Must revert DB ACLs to old schema while old Worker will run | Follow §2 reversal window: new Worker stays live with legacy fallback (proven 11/11 on reversed DB); apply reversal SQL; roll Worker; smoke; restore migrated state. Reopened legacy trust accepts caller-supplied size/MIME — keep window short and monitored. |
| Web gate UX regression | Redeploy previous Cloudflare Pages deployment (or revert `cd94c160` and rebuild); SW/static artifact rollback in §3. |
| Android release issue | Halt staged rollout (once released), publish previous version; do not downgrade users' data; see §4. |
| Rust D-12/Windows issue | Revert `a44e1ece` and rebuild; old geometry has the D-12 overlap — release notes must state the trade-off. |
| CI pins break a workflow | Revert `81871b40` (single revert); Wrangler/rust-toolchain pins revert together. |

## 2. Backend (Worker-first migration) — proven procedure

Preconditions: backup/snapshot of DB (owner-managed), production service-role key available to the
**new** Worker only, exact pending migrations verified (`20261220010000`, `20261220020000` on a
45-migration DB; `20261220000000` already present), maintenance window and monitoring, operator with
Supabase + Cloudflare rights. Commands are illustrative; use the repository scripts/guard rather than
hand-editing migrations.

1. **Deploy new Worker first** (with `SUPABASE_SERVICE_ROLE_KEY`). Old DB path uses the one-time
   legacy fallback (warning logged once). Smoke: upload/GET/delete/account-deletion, health `GET
   /v1/account → 405`.
2. **Apply migrations through the guard** with the exact allowlist, e.g.
   `bash scripts/ops/require-migrations-applied.sh --supabase-url "$API_URL" --pending 20261220010000,20261220020000 --allow 20261220000000,20261220010000,20261220020000`
   (matching the guard's actual interface/CI job) and then the normal `supabase migration up`/managed
   deploy for that project. Verify the real pending set before applying; the guard denies
   subsets/extras/malformed/non-compatible sets.
3. **Verify trusted state**: `worker_rpc=1`, `legacy7_auth=false`, `worker_rpc_svc=true`,
   `legacy6_auth=false`, `migrations=47`, queue drained, pgTAP 47/614 PASS (clean and dirty), smoke
   11/11, old-Worker refusal expected (403/no row; R2 orphan bytes possible).
4. **Rollback while new Worker + migrated DB**: prefer roll forward. If DB reversal is unavoidable:
   - keep **new Worker live** (fallback path proven on reversed DB: 11/11, fallback warning once);
   - apply the reversal SQL (Phase 4 used a temporary uncommitted reversal script; recreate from
     `evidence/backend/` and have DBA review — it restores legacy grants and removes trusted ACLs);
   - verify `worker_rpc=0`, `core=0`, legacy ACL `auth=t/svc=f/anon=f`, history still 47;
   - only then deploy the old Worker if truly required; smoke 11/11; keep window short;
   - **restore** migrated state (clean reset/migrations + trusted ACLs), verify state/pgTAP, deploy
     new Worker, and confirm fallback warning does not recur.
5. **Emergency stop**: if trust/ACL state is uncertain, keep the new Worker (it fails closed when
   trusted RPC is absent and falls back safely) and disable uploads/account-deletion traffic via
   Cloudflare/maintenance until verified. Never bypass the migration guard or widen the allowlist ad
   hoc.

Rehearsal evidence: `evidence/backend/BACKEND_P4_RESULT.md` lanes 1–6, OBS-6, probes; raw scripts/logs
under `evidence/backend/` and `/mnt/dev-data/archive/notelikeus-p4bt/`.

## 3. Web

- Code rollback: `git revert cd94c160` (or revert the release commit) and redeploy Pages; or use the
  Cloudflare Pages dashboard/rollback to the previous production deployment (owner auth required).
- Artifact checks: rebuild from the target SHA; `npm run build && npm run verify:pages`; deploy with
  the pinned Wrangler (`npm ci` at root; `npm --prefix web run deploy:pages` or
  `node scripts/ops/deploy-staging-pages.mjs` — staging target only unless owner-authorised).
- Service worker: the new build changes precache entries; clients receive the normal SW update.
  If a bad SW must be withdrawn, deploy the previous build (same-origin SW update) and verify
  `OBS-1` two-build/update behavior; do not delete SW caches by hand on user devices.
- No API/schema change in web; deleted-account cleanup markers/rows are owner-scoped and persisted
  locally — rolling back the UI does not lose data. Reverting `cd94c160` re-hides the gate ToastHost
  and Retry (QA3-03 regression); acceptable only for a short emergency window.

## 4. Android

- No signed release was built, signed or published in Phase 4. Debug-only cleartext config
  (`androidApp/src/debug/**`) never enters release; reverting `870ed898` would re-open QA3-02 for
  local QA and G-P3-02/G-P3-05; prefer keeping the fix.
- If a future release is rolled back: halt staged rollout, ship a new version with a fix (do not ask
  users to downgrade), preserve local guest/adopted data and pending cleanup markers. Account
  deletion and owner binding are server/client fail-closed; do not disable them as a rollback
  shortcut.
- Reminder caveat G-P3-04: reminders created pre-upgrade without owner binding stay fail-closed; a
  downgrade does not re-bind them.

## 5. Rust / Windows

- Revert `a44e1ece` (app.slint + fab_geometry test) and rebuild. Reverting restores D-12 overlap at
  640×480; do not release that build without a note/alternative.
- Windows runtime/DPAPI/tray/SChannel were not exercised in Phase 4; no Windows release should be
  published on the strength of Linux/headless evidence. Keep the previous Windows release as
  rollback target until a Windows 11/MSVC qualification pass is recorded.

## 6. CI / supply chain

- Single revert of `81871b40` restores floating Wrangler and the previous Rust release gate; it also
  removes `rust-toolchain.toml` and the new invariant tests. If a workflow breaks because `npm ci` was
  not run, run `npm ci` at repo root rather than relaxing `--no-install`.
- Attestation/checksum subjects changed: existing releases are unaffected; only new releases use the
  new subjects. If the first hosted attestation fails, fix/disable the attest step in a reviewed PR —
  never publish unverified artifacts silently.

## 7. Evidence and cleanup

- Phase 1–3 evidence is immutable; do not edit it to match Phase 4 outcomes.
- Reusable stack assets live under `/mnt/dev-data/archive/notelikeus-p4*`; do not retain `.dev.vars`,
  `stack.env`, `status.json` or secrets in the repository/archive. p4bt was torn down (no
  containers/volumes/ports); owner DB untouched. QA stack is disposable and must be torn down after
  the Phase 4 QA window.
- Verification commands and expected outputs: `VERIFICATION_REPORT.md`, `RELEASE_CHECKLIST.md`,
  `evidence/README.md`.
