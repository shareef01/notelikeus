# Phase 4 backend rehearsal — clean 45-migration old DB, Worker-first rollout, legacy refusal, reversal/recovery

Date: 2026-12-20 (CET). Branch: `audit/2026-12-20-phase4`. HEAD at rehearsal start:
`6ea1073e9e866a41691ea894ea7e56140d6248d3`; the repository HEAD advanced during the rehearsal to
`3dca69182322b8131b911b5baef13cd7a8402e11` (Android/CI/Web workstream commits) with **zero diff**
to `workers/attachments/src`, `supabase/`, `scripts/ops/require-migrations-applied.sh` or the three
race scripts (`git diff --stat 6ea1073e..3dca6918 -- <those paths>` empty), so the backend tree
tested is the current HEAD tree. Workstream: Agent 2 (`backend-p4`), shared task `task-24`.

This closes the Phase 3 backend gaps on a **new disposable local stack** (`notelikeus-p4bt`): a
genuinely clean 45-migration old DB, old Worker baseline, new Worker fallback on that DB, the real
Worker-first `supabase migration up` transition with the actual guard against the real pending
state, legacy old-Worker refusal on the migrated DB, controlled reversal/recovery, and OBS-6
dirty/negative-control re-verification. **Nothing was deployed, pushed, migrated on a hosted
project, or applied to the owner's local database (`supabase_db_notelikeus`, port 54325).** No
committed migration was edited and no `supabase/` or `workers/attachments` source was modified.

## 0. Identities and scope

| Item | Value |
|---|---|
| Repository / branch / HEAD | `/home/shareef01/Development/Projects/Active/Notelikeus`, `audit/2026-12-20-phase4`; rehearsal start HEAD `6ea1073e9e866a41691ea894ea7e56140d6248d3`, current HEAD `3dca69182322b8131b911b5baef13cd7a8402e11` (backend-relevant paths unchanged) |
| Phase 3 code candidate | `0ad1445e453a8171ca02e559c5db320ba8d6bca9` (present in history) |
| Old Worker | `git archive 4f4b2e6f5595f48810fe7f87f614258a8e1ee306 workers/attachments` → `/mnt/dev-data/archive/notelikeus-p4bt/old-worker-extract/workers/attachments`; legacy user-token finalize only, no trusted RPC |
| New Worker | committed HEAD `workers/attachments/src` (`index.ts` SHA-256 `80dac96a97add5a2677299ed3215f3582b4af6885e00d6bea95812ed19466be5`); trusted finalize + old-schema fallback; runtime introduced in `9c15b795` |
| Old DB baseline | **45 migrations**, max `20261220000000` (through `20261220000000_attachment_finalize_note_write_lock.sql`), 0 users/notes/attachments/queue |
| Migrated DB | **47 migrations**, max `20261220020000` |
| Disposable stack | project `notelikeus-p4bt`; workdir `/mnt/dev-data/archive/notelikeus-p4bt/workdir`; ports DB 58325, API 58326, Mailpit 58324, Studio 58328, analytics 58327, shadow 58320, pooler 58329, inspector 58330; Worker **8787** (Miniflare local R2) |
| Containers / volumes | `supabase_*_notelikeus-p4bt`; volumes `supabase_db_notelikeus-p4bt`, `supabase_edge_runtime_notelikeus-p4bt`, `supabase_storage_notelikeus-p4bt` (unique, fresh; not Phase 3's) |
| Owner DB / Phase 3 stack / hosted | never started/connected/reset: `supabase_db_notelikeus` (54325) untouched; no `supabase link`, `db push`, hosted migration, Worker deploy or production credentials |

Logs/scripts originals: `/mnt/dev-data/archive/notelikeus-p4bt` (`logs/`, `scripts/`, `evidence/`).
Selected sanitized copies are in this directory (no keys or tokens).

### Code identity vs Phase 3

`logs/identity-diff-since-p3-candidate.txt` is **empty**: `git diff 0ad1445e..HEAD -- workers/attachments/src supabase/ scripts/ops/require-migrations-applied.sh scripts/ops/attachment-finalize-delete-race.test.sh scripts/ops/note-write-race.test.sh scripts/ops/wipe-lock-race.test.sh` has **zero diff**. The new Worker runtime and the `supabase/` tree tested here are byte-identical to the Phase 3 candidate `0ad1445e`. Old→new Worker delta (`logs/identity-diff-old-worker.txt`): `auth.ts` (+7/-), `index.ts` (+175/-), `index.test.ts` (+280) — all from `9c15b795`; no other Worker runtime commits. Tests vs Phase 2 baseline `bcc491e2` (`logs/identity-diff-tests-p2.txt`): only the OBS-6 helper fix in `000-setup-test-helpers.sql` and `notelikeus_account_deletion.test.sql` (+80/-3).

## 1. Migration history and allowlist findings (verified, not assumed)

- `git ls-tree --name-only 4f4b2e6f:supabase/migrations` → **45** entries; last is `20261220000000_attachment_finalize_note_write_lock.sql`.
- `216edfe6`, `bcc491e2`, `9c15b795`, `HEAD` → **47** entries; the two additions are `20261220010000_attachment_worker_finalize_trust.sql` and `20261220020000_pull_changes_effective_limit.sql`, both introduced by `9c15b795`. `20261220000000` was introduced by `c8000a11` and is **already part of the old 45**.
- Therefore: old DB baseline = the 45 migrations through `20261220000000` (DB-01 note-write lock present; DB-02 trust and DB-04 pull-limit absent). At the Worker-first transition the **real pending set is `{20261220010000, 20261220020000}`** — not three versions. `20261220000000` is already applied and is only in the guard's compatibility allowlist.
- Guard allowlist in `scripts/ops/require-migrations-applied.sh`: `worker_first_compatible=(20261220000000 20261220010000 20261220020000)` (verified in source and exercised below).
- Workdir migration files were taken from `git show HEAD:…` blobs; all **47/47** workdir files are byte-identical (SHA-256, LF) to the committed HEAD blobs. The first 45 are the exact `4f4b2e6f` blobs (the earlier `diff -rq` against the working tree differed only by CRLF checkout line endings; `git diff --stat 4f4b2e6f..HEAD -- supabase/migrations` shows only the two new files added). **No migration was edited.**

## 2. New stack and genuinely clean 45-migration old DB (Phase 3 gap closed)

Phase 3 failed to obtain a clean 45-migration old DB because `supabase db reset` on its old-DB workdir hit a container re-init race. Here the old DB was produced by a **fresh `supabase start` on brand-new unique volumes and a brand-new project**, with a workdir containing exactly the 45 old migrations (+ config/seed/templates/tests copied from the repo, project id/ports remapped):

```bash
# workdir prep: git archive 4f4b2e6f supabase/migrations | tar -x -C workdir; config project_id=notelikeus-p4bt, ports 583xx
supabase start --workdir /mnt/dev-data/archive/notelikeus-p4bt/workdir    # exit 0; applies 45 migrations
# NOTE: no `db reset` was required to create the clean old DB
psql -h 127.0.0.1 -p 58325 -U postgres -d postgres -X -Atc "<baseline checks>"  # probes/old-db-baseline.txt
```

Baseline (`probes/old-db-baseline.txt`): `migrations=45 max=20261220000000`, `worker_rpc=0`, `core=0`, `old7_auth=true old7_svc=true old7_anon=false`, `old6_auth=true old6_svc=true`, `queue=0 users=0 notes=0 attachments=0`. Migration list showed all 45 local = DB; `supabase migration list` after adding the two committed migration files to the workdir local set showed exactly `20261220010000` and `20261220020000` pending (`probes/migration-list-before-up.txt`).

## 3. Lane results

### Lane 1 — old Worker `4f4b2e6f` on clean old DB (45)
`scripts/worker_ctl.sh start old` (Worker 8787, old archive, `.dev.vars` with local keys) then `EXPECT=full SMOKE_LABEL=old-worker-old-db node scripts/worker_smoke.mjs` → **11/11 passed** (`logs/lane1-old-worker-old-db-smoke.log`). PUT 200; DB row `100|image/png|<owner>`; R2 object present; GET identical bytes; identical retry `alreadyUploaded`; different bytes 409; cross-owner GET/DELETE 404; DELETE 200 confirmed; GET after delete 404; re-upload 409; cleanup 200. Old Worker log healthy (`logs/lane1-old-worker.log`).

### Lane 2 — new Worker (HEAD) on clean old DB (45): fallback path
`scripts/worker_ctl.sh start new` then smoke `EXPECT=full SMOKE_LABEL=new-worker-old-db` → **11/11 passed** (`logs/lane2-new-worker-old-db-smoke.log`). PUT 200, DB row `100|image/png`, R2 object present. Worker log (`logs/lane2-new-worker.log`) contains exactly one `[Worker] Trusted attachment finalization RPC unavailable; using the legacy user-token finalize`; no schema error. This is the intended fallback because `finalize_note_attachment_put_worker` is absent on the old DB.

### Lane 3 — Worker-first transition (real pending state + real `migration up`)
New Worker live on old DB (45). Guard against the real pending state (`scripts/guard_real_pending.sh`, `probes/guard-rehearsal-real.txt`): **15 ok lines, 0 failures** (real pending-set check + 14 guard cases) — normal deploy denied; exact pending pair `20261220010000,20261220020000` accepted (`--allow`, `--allow=`, backticked/spaced) with Worker-first warning; missing either version rejected; extra already-applied `20261220000000` rejected as "not pending" (and the full three-version allowlist set is rejected because `20261220000000` is not pending); non-compatible `20261220030000` rejected; synthetic additional pending non-compatible version rejected even with exact allow; empty/malformed/duplicate/unknown-arg rejected.

Repo guard unit tests: `bash scripts/ops/require-migrations-applied.test.sh` → **19 ok** (`logs/repo-guard-migrations-test.log`). Worker deploy config tests: 8 pass (`logs/repo-guard-worker-deploy-test.log`).

While the new Worker stayed live on 8787, executed the actual migration command with the two pending migrations acknowledged as Worker-first-compatible:

```bash
supabase migration up --workdir /mnt/dev-data/archive/notelikeus-p4bt/workdir
# Applying migration 20261220010000_attachment_worker_finalize_trust.sql...
# Applying migration 20261220020000_pull_changes_effective_limit.sql...
# Local database is up to date.   (exit 0; logs/lane3-migration-up.log)
```

Post-migration state (`probes/after-migration-up-state.txt`): `migrations=47 max=20261220020000`, `worker_rpc=1`, `core=1`, `old7_auth=false old7_svc=true old7_anon=false`, `old6_auth=false old6_svc=true old6_anon=false`, `worker_rpc_auth=false worker_rpc_anon=false worker_rpc_svc=true`, `queue=0 users=0`. Worker stayed live (405 health) throughout. Post-migration smoke with the **same live Worker** → **11/11**, row `100|image/png`, trusted path; fallback warning count in its log remained **1** (only the old-DB lane) (`logs/lane4-new-worker-migrated-smoke.log`, `logs/lane4-new-worker-migrated.log`).

### Lane 4 — new Worker on migrated DB (47): full regression
Batch `scripts/lane4_migrated.sh` (`logs/lane4-batch.out`):

| Lane | Command | Result | Evidence |
|---|---|---|---|
| HTTP trust matrix | `node scripts/worker_http_matrix.mjs` | **67/67 checks, 0 failures** | `logs/lane4-http-matrix.log` |
| Missing/wrong service-role key fail-closed | `node scripts/worker_key_failclosed.mjs` (temp Workers 8790/8791) | **10/10 checks** (503 naming `SUPABASE_SERVICE_ROLE_KEY`, no rows; positive control 200) | `logs/lane4-key-failclosed.log` |
| DB-02 direct abuse | `DB_CONTAINER=… bash scripts/db02-abuse-p4bt.sh` | **9 ok, 0 failures** (direct old 7/6-arg + Worker RPC 401/403; no rows; Worker upload row `70|image/png`) | `logs/lane4-db02-abuse.log` |
| DB-01/DB-02 two-session race + control | `DB01_CONTROL=1 NOTELIKEUS_DB_CONTAINER=… bash scripts/db01-db02-final-race-p4bt.sh` | **0 failures**: control reproduced live row on tombstone (`0|1|1|1`) and restored; forward delete blocked 2859 ms then attachment soft-deleted (`10|image/png|true`); reverse finalize blocked 2392 ms then refused (tombstoned), no live row | `logs/lane4-db01-db02-race.log` |
| DB-03 finalize/delete race | `NOTELIKEUS_DB_CONTAINER=… bash scripts/ops/attachment-finalize-delete-race.test.sh` | **9/9 ok** (refused after 3333 ms; quota race waited 2892 ms; 209,715,200 boundary; 20 rows) | `logs/lane4-race-attachment.log` |
| DB-03 control `note-lock` | `ATTACHMENT_RACE_CONTROL=note-lock …` | **caught**: 4 expected failures (live attachment on tombstone); restored | `logs/lane4-race-control-note-lock.log` |
| DB-03 control `finalize-locks` | `ATTACHMENT_RACE_CONTROL=finalize-locks …` | **caught**: 8 expected failures (quota 220,200,960 bytes / 21 rows); restored | `logs/lane4-race-control-finalize-locks.log` |
| Note-write race | `bash scripts/ops/note-write-race.test.sh` | **5/5 ok** (B conflicted after 3293 ms with A's revision/title) | `logs/lane4-race-note-write.log` |
| Wipe-lock race | `bash scripts/ops/wipe-lock-race.test.sh` | **2/2 ok** (wipe waited 2 s; no note outlived wipe) | `logs/lane4-race-wipe-lock.log` |
| Worker lifecycle E2E (Miniflare R2) | `node scripts/lifecycle.e2e.p4bt.mjs` | **16 checks passed** | `logs/lane4-lifecycle-e2e.log` |
| Account-deletion E2E (scheduled Worker) | `node scripts/account-deletion-e2e.p4bt.mjs` | **not clean 36/36 on p4bt under load** — see §5 | `logs/lane4-account-deletion-e2e*.log` |
| DB trust/quota/terminal probes | `psql -f scripts/db_trust_probe.sql` | all expected values; same 7,253-byte shape as Phase 3; 20×10 MiB accepted, 21st/over-quota/size/MIME/type/key/note/terminal/tombstone gates as expected | `logs/lane4-db-trust-probe.log` |
| ACL/role probe | `bash scripts/db_acl_role_probe.sh` | **12/12 ok, 0 failures** (authenticated/anon old 7/6-arg + worker RPC + core denied 42501; temp-grant current_user gate; own-owner vs other-owner; service_role accepted) | `logs/lane4-acl-role-probe.log` |
| DB-04 boundary probe | `psql -f scripts/db04_boundary_probe.sql` (after pgTAP) | PASS: NULL→3/false, 0 & -5→1/true, 1/2/3→1/2/3 (true/true/false), 100/1000/1001/2000000→3/false, wipe_generation 0 | `logs/lane4-db04-boundary-probe-rerun.log` |
| pgTAP clean | `supabase test db --workdir …` | **47 files / 614 tests PASS** | `logs/lane4-pgtap-clean.log` |
| Worker unit tests | `npm --prefix workers/attachments test` | **8 files / 210 tests pass** | `logs/repo-worker-test.log` |
| Worker typecheck | `npm --prefix workers/attachments run typecheck` | exit 0 | `logs/repo-worker-typecheck.log` |
| Worker lint | `npm --prefix workers/attachments run lint` | **0 warnings, 0 errors** (18 files) | `logs/repo-worker-lint.log` |

Catalog audit (`logs/lane4-acl-audit.log`): post-migration ACLs `{postgres=X,service_role=X}` on both legacy `finalize_note_attachment_put` overloads, `finalize_note_attachment_put_worker` and `notelikeus_internal.finalize_note_attachment_put_core`; no anon/authenticated/PUBLIC EXECUTE via `has_function_privilege` and `aclexplode`; `SECURITY INVOKER`; `search_path=public`.

### Lane 5 — legacy old Worker `4f4b2e6f` on migrated DB (47): must fail closed
`EXPECT=denied SMOKE_LABEL=old-worker-migrated-db … node scripts/worker_smoke.mjs` → **3/3 passed**
(`logs/lane5-old-worker-migrated-smoke.log`): `PUT /v1/attachments/7/smoke-att` → **HTTP 403 Forbidden**;
`DB row count=0`; **`R2 object present=true`** (the Worker writes bytes before finalize; the denied
finalize leaves orphaned R2 bytes until retry/sweep — intentional "do not run in production" case);
old Worker log `PUT … 403 Forbidden`; DB `live_rows=0 all_rows=0 queue=0` (`logs/lane5-db-state.txt`).

### Lane 6 — controlled reversal and recovery
Temporary reversal SQL (`scripts/reversal_DB02_temporary.sql`; **not a migration, never committed, never in `supabase/migrations/`**) applied on the migrated DB: grants EXECUTE on both legacy overloads to `authenticated`, revokes `service_role`, drops `finalize_note_attachment_put_worker` and `finalize_note_attachment_put_core`; the `20261220010000` history row is deliberately left in place (rollback rehearsal, not history rewrite).

- Apply: exit 0 (`logs/lane6-reversal-apply.log`); history still `migrations=47 max=20261220020000`.
- Verify (`logs/probes-reversal-verify.txt`): `worker_rpc_count=0`, `core_count=0`; both legacy ACLs `{postgres=X,authenticated=X}` with `auth_exec=t svc_exec=f anon_exec=f`.
- Reopened trust (`logs/probes-reopened-trust-after-reversal.txt`): as `authenticated`, direct 7-arg and 6-arg `finalize_note_attachment_put` accepted and stored caller-supplied `size_bytes=1` for both rows — the DB-02 trust hole re-opens by design until the Worker is also rolled back.
- New Worker on reversed DB: fallback smoke **11/11**, row `100|image/png`; fallback warning count in new log **1** (`logs/lane6-new-worker-reversed-smoke.log`).
- Old Worker on reversed DB: rollback completes, **11/11** (`logs/lane6-old-worker-reversed-smoke.log`).
- Recovery: clean `supabase db reset --workdir … --yes` re-applied 47 migrations; final state (`logs/lane6-final-state.txt`): `migrations=47 max=20261220020000`, `queue=0`, `users=0`, `trusted_rpc=1`, `core=1`, `legacy7_auth=false`, `legacy7_svc=true`, `legacy7_anon=false`, `legacy6_auth=false`, `worker_rpc_svc=true`, `worker_rpc_auth=false`; migration list clean (no pending, `logs/lane6-final-migration-list.txt`); final clean pgTAP **47 files / 614 tests PASS** (`logs/lane6-final-pgtap-clean.log`); new Worker restarted in final migrated state (`GET /v1/account` → 405). Corrected lane 5/6 run: `logs/lane5_6b.out`.

**Final proven state (also `logs/lane6-final-state.txt`)**: `migrations=47`, `max=20261220020000`, `queue=0`, `users=0`, `trusted_rpc=1`, `core=1`, `legacy7_auth=false`, `legacy7_svc=true`, `legacy7_anon=false`, `legacy6_auth=false`, `worker_rpc_svc=true`, `worker_rpc_auth=false`; migration list `Local = Local DB` for all 47 (no pending); clean pgTAP 47/614 PASS; new Worker (committed HEAD src) live.

Rollback order remains mandatory: **reversal first, then Worker rollback**. Rolling the Worker back first while `20261220010000` grants are active makes every upload fail (old Worker + migrated DB 403, lane 5). Treat the reversed state as a temporary rollback only (reopened direct-RPC metadata trust); a production rollback must ship the reversal as a **new** migration, not hand-dropped objects, and history must not be edited.

## 4. OBS-6 re-verification (dirty + clean + negative controls)

On a clean 47-migration DB (`logs/obs6-pre-reset.log`), seeded 12 unrelated pending `account_deletion_requests` rows (`scripts/seed_dirty.sql`): `unrelated_rows=12 total_rows=12`, fingerprint `e848ea2555f02629dd235312b4db24ab` (`obs6/obs6-fingerprint-before.txt`).

| Step | Result | Evidence |
|---|---|---|
| Dirty scoped test (helper + account-deletion) | **2 files / 33 tests PASS** | `obs6/obs6-dirty-scoped.log` |
| Dirty full suite | **47 files / 614 tests PASS** | `obs6/obs6-dirty-full.log` |
| Fingerprint after scoped + full dirty | **identical**: 12 rows, hash `e848ea2555f02629dd235312b4db24ab`, total 12 | `obs6/obs6-fingerprint-after-full.txt` |
| Helper guard checks (rolled-back; 12 rows → cap 26) | empty list → "needs at least one fixture owner"; null list → same; null element → "must not contain null"; non-pending owner → cap error "did not reach a fixture owner in 26 claims"; positive control (owner `…101`) returns `11111111-1111-4111-8111-111111111101` | `obs6/obs6-helper-guard-checks.log` |
| Negative control A — pre-DB-03 no-rotation body | **FAILS loudly** at test 26: `claim_next_pending_account_deletion did not reach a fixture owner in 30 claims` (14 rows in tx → cap 30); result FAIL | `obs6/obs6-neg-control-broken-rotation.log` |
| Negative control B — rotation but order by `requested_at` only (dirty stack) | **FAILS loudly** (same cap error: the oldest unrelated row cannot be advanced past); result FAIL | `obs6/obs6-neg-control-broken-order.log` |
| Restore original function; scoped test | **2 files / 33 tests PASS** | `obs6/obs6-restored-scoped.log` |
| Fingerprint after negative controls | **identical**: 12 rows, same hash | `obs6/obs6-fingerprint-after-controls.txt` |

The helper (`tests.claim_next_pending_account_deletion`, `supabase/tests/database/000-setup-test-helpers.sql`, Phase 3 commit `426f4e73`) is present at HEAD and unchanged since the Phase 3 candidate. No truncation/queue rewrite: unrelated rows preserved across dirty runs and negative controls; the dirty rows were only removed by the subsequent clean reset.

## 5. Failures, harness defects and limitations (honest)

- **No product, migration, Worker, ACL, quota, or race defect was found.** All lanes above passed on the first run except the items below, which were harness/environment issues on this host under load (load average 9–19 while other workstreams built/tested):
  - **Account-deletion E2E (product checks passed; harness R2 CLI flaked).** Three attempts on p4bt:
    1. `logs/lane4-account-deletion-e2e.log`: **35 ok / 1 FAIL** — only `seed: uploaded object visible in R2`; all HTTP/DB/WAF/amr/sweep/bystander checks passed and the run completed (`1 check(s) failed`).
    2. `logs/lane4-account-deletion-e2e-rerun.log`: seed visibility passed (confirming a transient visibility lag), **23 ok**, then the script aborted at its own `putStrayObject` because `wrangler r2 object put --local` returned `Network connection lost`.
    3. `logs/lane4-account-deletion-e2e-attempt3.log`: **22 ok**, `interrupted: object still there before the sweep` (an R2-CLI `get` check) failed, then the same `putStrayObject` `Network connection lost` abort.
    All failures are in the harness's separate-process `wrangler r2 object --local` calls (reading/writing Miniflare's persisted state while `wrangler dev` holds it) under host load — **not** in Worker HTTP responses or DB assertions. Phase 3 ran this E2E 36/36 on an unloaded host. **Not claimed as 36/36 on p4bt.** Suggested fixture fix (not committed): bounded retry around `objectExists`/`putStrayObject`, or verify via Worker GET. QA (`qa-p4`) will independently rerun account deletion unloaded.
  - **DB-04 boundary probe first attempt invalid.** `logs/lane4-db04-boundary-probe.log` ran before pgTAP created the `tests` schema and printed `ERROR: schema "tests" does not exist` while psql exited 0 without `ON_ERROR_STOP`; that run proves nothing. Rerun after pgTAP (`logs/lane4-db04-boundary-probe-rerun.log`) passed with the full table; pgTAP `notelikeus_pull_changes_limits.test.sql` also passed in the 614.
  - **Lane 5/6 first attempt harness bug.** `scripts/lane5_6.sh` first run (`logs/lane5_6.out`) had `run_env` treat `EXPECT=...` as a command (`export 127`, no smoke executed); only its DB steps (reversal apply/verify, reopened-trust demo, recovery reset) were valid. Fixed to `env "$@"` in `scripts/lane5_6b.sh`; all smoke results quoted above are from the corrected rerun (`logs/lane5_6b.out`).
  - **Slow resets under load.** Fresh `supabase start` produced the old DB without `db reset` (avoiding Phase 3's old-DB reset failure); the migrated workdir's `db reset` completed every time but took ~3–4 min under load.
- **Not exercised (out of scope):** hosted Supabase project, hosted migration/`migration list --linked`, Cloudflare Worker/R2 deploy, rate-limit binding, production secrets, owner DB. The `migration up` ran against the local disposable DB; the guard was exercised with real `supabase migration list` output (local 47 vs DB 45) and the repo unit tests.
- **Temporary reversal SQL** is not a migration; migration history remained 47 while its objects were dropped during the window (recovered by clean reset). No committed migration or `supabase/` file was edited.
- **Worker runtime source and tests were not modified** by this workstream; only `docs/audits/2026-12-20-phase4/evidence/backend/**` was written in the repo. `supabase/` and `workers/attachments` are untouched by `backend-p4`.
- **Rust live lanes / QA / perf** used or will use the final clean migrated window (or their own stacks); their results are not duplicated here.

## 6. Evidence index

Directory: `docs/audits/2026-12-20-phase4/evidence/backend/` (bulky originals + full logs in `/mnt/dev-data/archive/notelikeus-p4bt`).

| Path | Contents |
|---|---|
| `probes/` | `old-db-baseline.txt`, `migration-list-before-up.txt`, `guard-rehearsal-real.txt`, `after-migration-up-state.txt`, `probes-reversal-verify.txt`, `probes-reopened-trust-after-reversal.txt` |
| `logs/` | lane 1–6 logs (`lane1-*`, `lane2-*`, `lane3-migration-up.log`, `lane4-*`, `lane5-*`, `lane6-*`, `lane5_6b.out`), repo gates (`repo-worker-*`, `repo-guard-*`), identity diffs (`identity-diff-*`), `stack-start.log`, `lane4-batch.out`, E2E attempts, OBS-6 run output, `worker-raw/` representative raw Worker logs |
| `obs6/` | dirty scoped/full, helper guard checks, both negative-control logs, restored scoped, fingerprints before/after-full/after-controls |
| `stack/stack-identity.txt` | project/workdir/ports/volumes, container states, migration count, API and Worker health at the final window |
| `scripts/` | adapted Phase 3 scripts (p4bt paths/ports), `guard_real_pending.sh`, `obs6.sh`, `helper_guard_checks.sql`, `lane4_migrated.sh`, `lane5_6*.sh`, `reversal_*`, probes |
| `logs/cleanup-verification.txt` + `logs/cleanup-supabase-stop.log` + `logs/cleanup-run.out` | teardown verification (see §7) |
| `logs/post-window-state.txt` | pre-teardown state after the Rust/Perf window (47, queue=0, trusted_rpc=1, legacy7_auth=false) |

## 7. Teardown and stack state

After the final clean reset and verification (19:16 CET), the stack was held in the final stable migrated state for the Phase 4 Rust live lanes and Perf DB EXPLAIN (lead-coordinated; `stack.env` mode 600, local disposable keys only; no resets, migrations or writes from this workstream during the window). Perf's DB EXPLAIN benchmark ran in a single rolled-back transaction (56 `EXPLAIN (ANALYZE, BUFFERS)` statements, 0 errors; post-rollback `users=0, notes=0, note_tombstones=0, note_attachments=0, queue=0, migrations=47`, bench UUIDs absent; only `sync_revision_seq` advanced). Rust live lanes then ran against the stack: `core live_supabase` 6/6, `nlk-native live` 1/1, `app signed_in` 3/3 (Rust's own evidence under `evidence/rust/live/`), leaving 10 synthetic users / 13 notes / 2 attachments that were removed with the disposable volumes. `stack/stack-identity.txt` was captured at 19:15 CET; `logs/post-window-state.txt` captures the pre-teardown state (47, queue=0, trusted_rpc=1, legacy7_auth=false).

Teardown at 19:23 CET: Workers stopped, `supabase stop --workdir … --no-backup --yes` exit 0, then `logs/cleanup-verification.txt` verified: **no `notelikeus-p4bt` container, volume, network, listener (58320/58324-58330/8787/8790/8791) or wrangler/workerd process remains**; owner DB `supabase_db_notelikeus` is untouched (`Exited (0)` as before, no listener on 54325); `stack.env`, `status.json`, `.dev.vars` and temp Worker dirs removed. Archive logs/scripts remain under `/mnt/dev-data/archive/notelikeus-p4bt` (no secrets). Evidence copies contain no keys or tokens (the CLI startup banner in `logs/stack-start.log` was redacted; grep for JWT/`sb_secret`/`sb_publishable` across the evidence directory is clean).
