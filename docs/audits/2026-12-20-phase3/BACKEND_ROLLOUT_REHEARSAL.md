# Phase 3 backend rehearsal — OBS-6 test isolation, trust/ACL verification and DB-02 rollout/rollback

Date: 2026-12-20 (CET). Branch: `audit/2026-12-20-phase3`. Workstream B (`backend-p3`).

This document records the Phase 3 backend rehearsal on a disposable local stack: the OBS-6
account-deletion fixture fix, re-verification of DB-01/DB-02/DB-04 trust, ACL and boundary
semantics, the old/new Worker × old/migrated database compatibility matrix, the Worker-first
migration sequence with the exact allowlist, and the reverse/rollback rehearsal. **Nothing was
deployed, dispatched or applied to a hosted project; no production credentials were read; the
owner's local database (`supabase_db_notelikeus`, port 54325) was not started, touched or copied.**
No committed migration was edited for rollback; the reversal SQL below exists only in the
disposable stack's `/tmp` workdir and is documented here.

## 0. Identities and environment

| Item | Value |
|---|---|
| Repository / branch | `/home/shareef01/Development/Projects/Active/Notelikeus`, `audit/2026-12-20-phase3` |
| Starting HEAD for this workstream | `bcc491e2` (Phase 2 docs final); branch HEAD during rehearsal `a40cb509`, at handoff `ed5d4d96` (no changes to `supabase/` or `workers/attachments/src` from `426f4e73` to `ed5d4d96`; `scripts/ops` only gained the CI workstream's `ci-workflow-invariants.test.mjs`) |
| OBS-6 fix commit | `426f4e73` (`test: isolate account-deletion queue assertions from unrelated rows`) |
| Old Worker (pre-DB-02) | `4f4b2e6f5595f48810fe7f87f614258a8e1ee306` — `workers/attachments/src` unchanged through that commit; no trusted RPC |
| New Worker runtime | `9c15b795` introduced the trusted path; `workers/attachments/src` has **zero diff** `9c15b795..a40cb509` (later commits only changed Worker package/types/CI) |
| Old DB (baseline) | 45 migrations through `20261220000000` (DB-01 lock present; DB-02 trust `20261220010000` and DB-04 `20261220020000` absent) |
| Migrated DB | 47 migrations through `20261220020000` |
| Disposable stack | project `notelikeus-p3bt`, workdir `/tmp/notelikeus-p3bt/workdir/supabase` |
| Ports | DB 57325, API 57326, Mailpit 57324, Studio 57328, analytics 57327, API inspector 8789, Worker **8787** |
| Containers / volumes | `supabase_*_notelikeus-p3bt`; volumes `supabase_db_notelikeus-p3bt`, `supabase_edge_runtime_notelikeus-p3bt`, `supabase_storage_notelikeus-p3bt` |
| Worker R2 | Miniflare local R2 (`notelikeus-attachments-dev`) persisted under `/tmp/notelikeus-p3bt/worker/.wrangler/state` |
| Owner DB / QA stack | not touched: `supabase_db_notelikeus` (54325) never started; `notelikeus-p3qa` (563xx, Worker 8788) belongs to `qa-p3` and stayed independent |
| Hosted | **none** — no `supabase link`, `db push`, hosted migration, Worker deploy, workflow dispatch or production credentials |

Evidence lives in [`evidence/backend/`](evidence/backend/); `/tmp` workdirs and logs are disposable.
The env file shared with collaborators was `/tmp/notelikeus-p3bt/stack.env` (mode 600, local
disposable keys only; never committed or logged).

The migration/Worker source identities at rehearsal time are recorded in
[`evidence/backend/probes/sha-identities.txt`](evidence/backend/probes/sha-identities.txt).

## 1. OBS-6 — account-deletion pgTAP tests 26–28 isolation (fixed in `426f4e73`)

### Root cause

`notelikeus_account_deletion.test.sql` tests 26–28 call `public.list_pending_account_deletions(1)`
and assert that the single claimed owner is fixture `del_a`, then `del_b`, then `del_a` again.
`list_pending_account_deletions` is a **global** sweep queue (`account_deletion_requests`), so any
unrelated pending row that sorts earlier by `COALESCE(last_attempted_at, requested_at)` is claimed
first and the assertions fail even though rotation is correct. Independent QA reproduced exactly
tests 26–28 failing after E2E runs left 9 request rows (OBS-6); tests 10/23 are RLS-scoped to the
fixture's own row and were unaffected.

### Fix

`supabase/tests/database/000-setup-test-helpers.sql` adds
`tests.claim_next_pending_account_deletion(p_owner_ids uuid[])`: it calls the real
`list_pending_account_deletions(1)` repeatedly — still **one claim per RPC call**, so ordering and
`last_attempted_at` rotation are exercised as in production — and skips claims for owners outside
the fixture set until it claims a fixture owner. The three assertions in
`notelikeus_account_deletion.test.sql` use the helper with `{del_a, del_b}`.

Design properties:

- **No truncation, no queue rewrite.** Unrelated rows are never deleted or filtered out of the
  function. The pgTAP file runs `begin; … rollback;`, so any unrelated rows claimed during the
  helper loop get their `last_attempted_at` restored by the rollback; fingerprints before/after are
  identical (below).
- **Fails loudly.** Empty/null owner list, a null element, an empty or malformed claim, or hitting a
  dynamic safety cap (`2 × row_count + 2` claims) raise an exception instead of hanging or passing.
- **Coverage preserved.** All 32 plan assertions remain; the helper never changes the expected
  sequence. A broken ordering/rotation still fails:
  - clean stack, a temporary function ordering by `requested_at` only (ignoring
    `last_attempted_at`) → test 27 fails with `have: del_a, want: del_b` (assertion failure, 1/32);
  - dirty stack, pre-DB-03 body that never updates `last_attempted_at` → helper exhausts its cap and
    test file fails loudly (tests 26–28 not reached);
  - dirty stack, ordering by `requested_at` only → same cap failure (cannot advance past the oldest
    unrelated row).
  The temporary broken functions were restored from `pg_get_functiondef` afterwards; both negative
  controls live only in the disposable stack.
- **F7 legacy coverage untouched.** `notelikeus_attachment_worker_finalize.test.sql` was not
  modified. It still temporarily restores both legacy grants inside its transaction, exercises the
  7- and 6-argument finalizers as the real `authenticated` role with RLS active, and revokes; the
  file reports `ok` with plan 49 in the clean/dirty full runs.

### Red → green evidence

Synthetic dirty fixture: 12 unrelated `account_deletion_requests` rows (owners
`11111111-1111-4111-8111-111111111101…12`, requested 30 days to 30 seconds ago, one attempted and
two settled) seeded as `postgres` under the mutation guard; 12 rows / total 12; fingerprint
`02bfff868fa20731626ea8875813aaba`.

| Step | Command | Result | Evidence |
|---|---|---|---|
| Clean baseline | `supabase test db --workdir /tmp/notelikeus-p3bt/workdir` | **47 files / 614 tests PASS** (pre-fix, clean stack) | `logs/pgtap-clean-baseline.log` |
| Dirty, pre-fix (red) | `supabase test db --workdir … notelikeus_account_deletion.test.sql` | **FAIL 3/32** — tests 26–28 returned unrelated owners `…101`, `…102`, `…103` | `obs6/pgtap-dirty-obs6-red.log` |
| Dirty, post-fix (green) | `supabase test db --workdir … 000-setup-test-helpers.sql notelikeus_account_deletion.test.sql` | **2 files / 33 tests PASS** (helper + 32 tests) | `obs6/pgtap-dirty-obs6-green.log` |
| Dirty, full suite | `supabase test db --workdir …` | **47 files / 614 tests PASS** | `obs6/pgtap-dirty-full.log` |
| Unrelated rows after single test | fingerprint query | 12 rows, hash `02bfff868fa20731626ea8875813aaba` — **identical to before** | `obs6/dirty-fingerprint-before.txt`, `…-after-single.txt` |
| Unrelated rows after full dirty run | fingerprint query | 12 rows, same hash — **identical**; `total_rows=12` | `obs6/dirty-fingerprint-after-full.txt` |
| Helper guard checks (rolled-back savepoints, `service_role`) | empty list, null list, null element, non-pending owner, pending owner positive control | all three invalid inputs raise specific errors; non-pending owner hits cap after 26 claims; pending owner returns that owner | `obs6/helper-guard-checks.txt` |
| Negative control A (no rotation; pre-DB-03 body) | temporary `list_pending_account_deletions` + dirty test run | **FAIL** — helper cap error at test 26 (cannot advance) | `obs6/pgtap-obs6-negative-control-broken-rotation.log` |
| Negative control B (rotation but order by `requested_at` only) | temporary function + clean test run | **FAIL test 27** `have: del_a, want: del_b`; restore → green 33/33 | `obs6/pgtap-obs6-negative-control-broken-order.log` (dirty stack) and `obs6/pgtap-obs6-negative-control-broken-order-clean.log` (clean stack) |
| Clean stack, final HEAD tests | after `supabase db reset --yes` (47/47) + full pgTAP | **47 files / 614 tests PASS** | `logs/pgtap-clean-final.log`, `logs/clean-db-reset.log` |

After the negative controls, the unrelated-row fingerprint was rechecked and still matched
(`obs6/dirty-fingerprint-after-negative-controls.txt`). The dirty stack was then reset for the
remaining rehearsal (`clean-db-reset.log`: 47 migrations, `account_deletion_requests=0`).

### Files changed

- `supabase/tests/database/000-setup-test-helpers.sql` (+63): helper and rationale.
- `supabase/tests/database/notelikeus_account_deletion.test.sql`: tests 26–28 use the helper; comment
  explains scoping and rotation coverage.

## 2. Re-verified gates on the migrated stack

### 2.1 Clean replay and pgTAP

- `supabase db reset --workdir /tmp/notelikeus-p3bt/workdir --yes`: exit 0, 47 migrations applied,
  seed loaded (`logs/clean-db-reset.log`, `logs/phase1/db-reset.log`); `schema_migrations=47`, max
  `20261220020000`, `account_deletion_requests=0`.
- Clean full pgTAP: **47 files / 614 tests PASS** (`logs/pgtap-clean-final.log`).
- Dirty full pgTAP (12 unrelated rows): **47 files / 614 tests PASS**; unrelated rows preserved
  (see §1).
- F7 legacy authenticated-role coverage: `notelikeus_attachment_worker_finalize.test.sql` plan 49
  `ok` in clean, dirty and post-E2E full runs (file untouched; `select plan(49)` verified).
- After the E2E runs left 4 unrelated pending requests in `account_deletion_requests`, full pgTAP
  still passed **47 files / 614 tests** (`logs/phase1/pgtap-after-e2e.log`) — an additional
  dirty-stack check of the OBS-6 fix.

### 2.2 DB-04 `pull_changes` boundary probe

Direct probes (`evidence/backend/probes/db04-boundary-probe.txt`, rolled-back transaction, synthetic
user with 3 notes):

| `p_limit` | returned | `has_more` | Reading |
|---|---:|---|---|
| `NULL` | 3 | false | effective default 100; no older 1-row/null-flag behaviour |
| `0` | 1 | true | clamped to 1 |
| `-5` | 1 | true | clamped to 1 |
| `1` / `2` / `3` | 1 / 2 / 3 | true / true / false | `has_more` compared to effective limit |
| `100` / `1000` / `1001` / `2000000` | 3 | false | upper clamp 1000, all rows fit |

`wipe_generation` stayed `0` throughout. Signature/return shape unchanged; pgTAP
`notelikeus_pull_changes_limits.test.sql` passes in the 614.

### 2.3 DB-01/DB-02 trust, quota, terminal-gate and owner-binding probes

Catalog/ACL audit (`probes/acl-audit-migrated.txt`), read-only, migrated DB:

- `finalize_note_attachment_put_worker(uuid,text,text,text,text,bigint,boolean,text)`,
  `finalize_note_attachment_put` (7-arg and 6-arg) and
  `notelikeus_internal.finalize_note_attachment_put_core(...)` all have ACL
  `{postgres=X/postgres,service_role=X/postgres}`; **PUBLIC/anon/authenticated have no EXECUTE**
  (verified both by `has_function_privilege` and `aclexplode`).
- `current_user NOT IN ('service_role','postgres')` gate is present in the Worker RPC; set
  `search_path=public` on every trust function; `SECURITY INVOKER` on all finalize paths.
- Lock order in bodies: 7-arg old finalizer `note_sync_write` at offset 1385 before
  `note_attachment_quota` at 1835; `finalize_note_attachment_put_core` at 1703 before 2127 (the
  Worker RPC and 6-arg compatibility overload delegate); 6-arg body delegates to 7-arg.
- `notelikeus_internal` schema is not in `[api] schemas`; `anon` has no USAGE on it, while
  `authenticated`/`service_role` keep USAGE for SECURITY INVOKER callers/guards.
- `request_account_deletion`, `list_pending_account_deletions`, `mark_account_auth_user_deleted`,
  `complete_account_deletion` remain `service_role`-only (AUD-006); `claim_note_attachment_content`
  is unchanged (SECURITY DEFINER, authenticated/service_role).

Functional DB probe (`probes/db-trust-probe.txt`, one rolled-back transaction, real RPCs):

| Case | Observed |
|---|---|
| 20 max-size rows on one note (10,485,760 each) | **accepted**, stored bytes = **209,715,200** (inclusive quota boundary) |
| 21st attachment on same note | `22023|too many attachments on note (max 20)` |
| 1 byte on a second note once at 209,715,200 | `22023|user attachment quota exceeded` |
| Low-quota user: 20 × 100 bytes, then 21st on same note | 20 accepted (2,000 bytes), 21st `22023|too many attachments on note (max 20)` |
| `size_bytes` 0 / NULL / 10,485,761 | `22023|size_bytes must be between 1 and 10485760` |
| MIME `text/plain` | `22023|mime type not allowed` |
| `attachment_type='audio'` | `22023|attachment_type not allowed` |
| attachment id `bad/id` | `22023|invalid attachment or note id` |
| object key outside owner namespace | `22023|object_key does not match owner namespace` |
| missing note | `22023|note not found` |
| MIME `IMAGE/PNG; charset=binary` | stored as `image/png` (normalised lower-case, parameters stripped), size 5 |
| terminal gate: `begin_note_attachment_delete` then Worker RPC | RPC returned `{allowed:false, reason:"terminally_deleted", object_key:"owners/…"}` as a **value**, no exception; row stayed `deleted=true, delete_claimed=true`, size unchanged |
| tombstone gate: after `apply_note_delete` | `22023|note is tombstoned` |

Role/defence-in-depth probe (`probes/db-acl-role-probe.txt`, 12/12 `ok`, each case a rolled-back
transaction, temporary grants used only inside a rolled-back transaction):

| Case | Result |
|---|---|
| authenticated direct old 7-arg finalize | `permission denied for function finalize_note_attachment_put` (42501) |
| authenticated direct old 6-arg finalize | `permission denied for function finalize_note_attachment_put` (42501) |
| anon direct Worker RPC | `permission denied for function finalize_note_attachment_put_worker` |
| authenticated direct Worker RPC | `permission denied for function finalize_note_attachment_put_worker` (grant revoked) |
| authenticated direct internal core | `permission denied for function finalize_note_attachment_put_core` |
| temporary `GRANT EXECUTE … TO authenticated` on Worker RPC, then call as authenticated | `only the attachments Worker service role may finalize uploads` (current_user gate) |
| temporary grant on core, authenticated finalizing its **own** owner | accepted; row created (`own-1`) |
| temporary grant on core, authenticated naming **another** owner | `not authorized` (42501) |
| `service_role` calls Worker RPC with explicit owner | accepted; row `svc-1` stored with owner, `image/png`, size 7 |

Confirmed after the script: `has_function_privilege('authenticated', …)` is `false` for both the
Worker RPC and core (no grant leaked from the temporary-grant cases).

## 3. Worker unit/guard gates

Run on the repository worktree at rehearsal HEAD (`a40cb509`; Worker runtime source identical to
`9c15b795`):

| Gate | Command | Result | Evidence |
|---|---|---|---|
| Worker unit tests | `npm --prefix workers/attachments test` | **8 files / 210 tests pass** | `logs/worker-test.log` |
| Worker typecheck | `npm --prefix workers/attachments run typecheck` | exit 0 (0 errors) | `logs/worker-typecheck.log` |
| Worker lint | `npm --prefix workers/attachments run lint` | **0 warnings, 0 errors** on 18 files (run from the repo workdir; the `/tmp` copy symlinks `node_modules`, which `oxlint` would otherwise scan) | `logs/worker-lint-repo.log` |
| Migration/deploy guard unit tests | `bash scripts/ops/require-migrations-applied.test.sh` | **19/19 `ok`** (exact allowlist, missing/extra/non-compatible/empty/malformed/duplicate cases) | `logs/guard-migrations-test.log` |
| Worker deploy config tests | `node --test scripts/ops/attachments-worker-deploy.test.mjs` | **8 pass / 0 fail** (rate-limit binding, no secrets in vars) | `logs/guard-worker-deploy-test.log` |
| Guard allowlist rehearsal (synthetic real-format listing) | `bash scripts/guard_rehearsal.sh all` | **0 failures**: normal deploy with pending fails; all three allowlisted pending versions (`20261220000000,20261220010000,20261220020000`) accepted; subset, extra non-pending and non-compatible cases rejected | `logs/phase2/guard-rehearsal-all-synthetic.log` |

The Worker run used the current source (`workers/attachments/src` at `a40cb509`); the old Worker
matrix lane used a `git archive 4f4b2e6f workers/attachments` copy with the same `node_modules` and
its own generated `wrangler.toml`/`.dev.vars` pointing at the p3bt stack.

## 4. Compatibility matrix and Worker-first rehearsal

### 4.1 Recorded matrix outcomes

SHAs: old Worker `4f4b2e6f`, new Worker runtime `9c15b795..a40cb509`; old DB = 45 migrations
(through `20261220000000`), migrated DB = 47; "reversed DB" = migrated DB after the temporary
reversal SQL in §5 (trusted RPC/core dropped, legacy overloads granted to `authenticated` and
revoked from `service_role`) — the same finalize contract as a pre-DB-02 database.

| Worker × DB | Expected | Observed | Evidence |
|---|---|---|---|
| Old Worker + old DB (45) baseline | full PUT/GET/retry/delete works through legacy user-token finalize | **NOT RUN on a clean 45-migration DB** — the disposable old-DB reset did not complete (container init race, §8). The old Worker's legacy path **was** exercised against the reversed DB (below) and passed 11/11. | `logs/phase2/phase2-old-db-reset.log` (failure) |
| Old Worker + migrated DB (47) | intentionally incompatible: legacy finalize grant is revoked | **REFUSED as intended**: `PUT /v1/attachments/7/smoke-att` → **HTTP 403 Forbidden**, **0 DB rows**; the Worker had already written bytes to R2 before finalize denial (`R2 object present=true` — orphaned until retry/sweep); account-deletion cleanup 200. Smoke 3/3. | `logs/phase2/phase2-old-worker-migrated-db.log` (old Worker log for this lane was overwritten by the later old-Worker reversed-DB run; the smoke log records the 403/no-row/R2-present evidence) |
| New Worker + old DB (45) fallback | fall back to legacy finalize **only** because trusted RPC is missing; smoke PUT/GET/retry/delete | **NOT RUN on a clean 45-migration DB** (same reset failure). Behaviourally exercised against the reversed DB: trusted RPC missing → fallback warning logged once, full smoke **11/11**, DB row `100|image/png|<owner>`. | `logs/phase2/phase2-new-worker-reversed-db.log`, `logs/phase2/worker-new-reversed.log` |
| New Worker + migrated DB (47) | trusted finalize; direct user/anon denial | **PASS**: HTTP matrix **67/67**, abuse 0 failures, DB-01/02/03/04 races + controls, lifecycle 16/16, account deletion 36/36, fail-closed 10/10, full pgTAP 47/614. | §2, §3, §6 |
| New Worker + reversed DB | keeps working by falling back when trusted RPC is absent | **PASS 11/11**: `PUT 200`, row `100|image/png`, GET/retry(409 same id different bytes)/cross-owner/delete/terminal re-upload all correct; Worker log: `[Worker] Trusted attachment finalization RPC unavailable; using the legacy user-token finalize` (once). | `logs/phase2/phase2-new-worker-reversed-db.log`, `logs/phase2/worker-new-reversed.log` |
| Old Worker + reversed DB | rollback completes: old Worker uses restored legacy grant | **PASS 11/11** full smoke; legacy grant path works. | `logs/phase2/phase2-old-worker-reversed-db.log`, `logs/phase2/worker-old-reversed.log` |

Fallback-only semantics were also instrumented directly: on the reversed DB, the trusted RPC and
core are absent (`worker_rpc_count=0`, `core_count=0`), and the new Worker still succeeded because
the legacy overloads were executable by the user token. On a migrated DB, the legacy path is
denied to users, so a fallback attempt cannot silently succeed — this is why a Worker without the
service key fails closed (503) rather than falling back (§6). Worker `5xx`/`401`/`403`/malformed
trusted answers never fall back (code path reviewed; covered by Worker unit tests 210/210).

### 4.2 Worker-first migration sequence

The real-state Worker-first transition (old DB 45 → new Worker fallback → apply pending migrations
→ trusted path) **could not be completed** because the genuine 45-migration DB reset failed in the
timebox. What was rehearsed instead:

- **Guard unit tests**: `require-migrations-applied.test.sh` **19/19 `ok`**, including exact pending
  pair `20261220010000,20261220020000` accepted, single pending `20261220010000` accepted, missing
  version, extra/non-pending version, non-Worker-first version, empty, malformed, duplicate and
  unknown-argument cases rejected.
- **Synthetic real-format listing** (`guard_rehearsal.sh all`): pending set
  `[20261220000000 20261220010000 20261220020000]` — normal deploy fails; exact all-three
  `--allow` passes with the Worker-first warning; subset, extra non-pending
  (`20261220030000`) and incompatible cases fail. Evidence:
  `logs/phase2/guard-rehearsal-all-synthetic.log`.
- **Guard against live local migration state** (`MODE=both` / `MODE=db02`): not run; the real
  pending state required the old-DB reset that failed. (The guard's `--allow` branch is the same
  script in both cases; unit tests cover the exact pending-pair and single-pending inputs.)
- **The migration itself is additive/replay-safe**: clean 47-migration replay, pgTAP 47/614,
  DB-02 trust semantics and the reversal were all verified on the migrated schema (§2, §5). The
  forward migration was not applied via `supabase migration up` in this rehearsal.

The rollout order and stop conditions below remain the operative plan; the missing real-state
transition is an explicit rehearsal gap, not a product failure. A follow-up can rerun it on a
fresh disposable workdir once no emulator/build load competes for RAM.


## 5. Reverse/rollback rehearsal

The reversal was performed on the migrated DB only. The SQL lives at
`/tmp/notelikeus-p3bt/scripts/reversal_DB02_temporary.sql` (copied to
`evidence/backend/scripts/reversal_DB02_temporary.sql`); **it was never added to
`supabase/migrations/`, was not committed and was not applied to any hosted or owner database.**
No committed migration was edited.

Reversal SQL contents:

1. `GRANT EXECUTE` on the old 7-arg and 6-arg `finalize_note_attachment_put` overloads to
   `authenticated`.
2. `REVOKE EXECUTE` on those overloads from `service_role` (restoring the pre-DB-02 ACL).
3. `DROP FUNCTION public.finalize_note_attachment_put_worker(uuid,text,text,text,text,bigint,boolean,text)`.
4. `DROP FUNCTION notelikeus_internal.finalize_note_attachment_put_core(uuid,text,text,text,text,bigint,boolean,text)`.

### 5.1 Observed result

| Step | Observed | Evidence |
|---|---|---|
| Apply reversal | `BEGIN; GRANT; GRANT; REVOKE; REVOKE; DROP; DROP; COMMIT` exit 0 | `logs/phase2/phase2-reversal-apply.log` |
| Object/ACL check | `worker_rpc_count=0`, `core_count=0`; both legacy overloads ACL `{postgres=X/postgres,authenticated=X/postgres}`; `auth=true`, `svc=false`, `anon=false` | `probes/reversal-verify.txt` |
| Reopened legacy trust risk | as authenticated, direct 7-arg finalize returned the row object and stored caller-supplied **`size_bytes=1`** (and 6-arg likewise) for simulated large uploads — the under-reporting vector DB-02 closed is **re-opened** by design once the legacy grant is restored | `probes/reopened-trust-after-reversal.txt` |
| New Worker on reversed DB | fallback warning logged once; smoke **11/11**; DB row has Worker-measured `100|image/png`; trusted RPC absent | `logs/phase2/phase2-new-worker-reversed-db.log` |
| Old Worker rollback on reversed DB | smoke **11/11**; old Worker legacy finalize works | `logs/phase2/phase2-old-worker-reversed-db.log` |

### 5.2 Rollback risk and stop conditions

- **Order is mandatory**: reversal migration first, then Worker rollback. Rolling the Worker back
  while `20261220010000`'s grant state is still active makes **every upload fail** (old Worker's
  finalize is denied; proven by the old Worker + migrated DB row). The new Worker keeps serving
  during the reversal window because it falls back when the trusted RPC disappears.
- **Reopened trust hole**: while reversed, an authenticated owner can again call the legacy 7/6-arg
  finalizers directly and write caller-supplied size/MIME (demonstrated with `size_bytes=1`). Treat
  the reversed state as a **security regression to ship only as a temporary rollback**, not a
  steady-state configuration. Because the Worker itself still sends real bytes/MIME, uploads made
  through the Worker during the window remain truthful; the risk is direct RPC abuse.
- **History divergence**: the disposable reversal was not a migration, so the
  `20261220010000` history row remained while its objects were dropped. A real production rollback
  must ship as a **new** migration (history row remains, new row records the revert); do not edit
  or delete history rows and do not hand-drop objects on a hosted database.
- **DB-04 and DB-01 are unaffected**: `20261220000000` (lock order) and `20261220020000` (pull limit)
  stay applied; the old Worker does not call the trusted RPC. The legacy overloads still carry the
  DB-01 lock order (verified in §2.3).
- **Never roll back blindly on symptoms**: distinguish a missing key (`503 SUPABASE_SERVICE_ROLE_KEY`)
  and an old schema (`404/PGRST202` → intended fallback) from a real failure. 5xx/401/403/malformed
  trusted answers are fail-closed and must not be answered with a rollback; check the Worker log and
  DB row first.
- After a rollback completes, re-run the isolated checks (direct authenticated RPC denial must be
  **absent** in reversed state and **present** in migrated state; pgTAP; races) before reopening
  writes; if the rollback is abandoned, re-apply the forward migration (new migration or CI) and
  verify the denial again.


## 6. Worker lifecycle, account-deletion E2E and abuse

All on the migrated stack with the new Worker (unless noted); synthetic accounts only.

| Lane | Command | Result | Evidence |
|---|---|---|---|
| Worker/DB HTTP trust matrix | `node scripts/worker_http_matrix.mjs` | **67/67 checks pass** | `logs/phase1/worker-http-matrix-fixed.log` |
| Missing/wrong service-role key fail-closed | `node scripts/worker_key_failclosed.mjs` (two temporary Workers on 8790/8791) | **10/10 checks pass** | `logs/phase1/worker-key-failclosed.log` |
| DB-02 direct abuse | `QA_ENV_FILE=… DB_CONTAINER=… bash scripts/db02-abuse-p3bt.sh` | **0 failures** (9 `ok`) | `logs/phase1/db02-abuse.log` |
| Two-session DB-01/DB-02 race + control | `NOTELIKEUS_DB_CONTAINER=… bash scripts/db01-db02-final-race-p3bt.sh` | **0 failures** (5 `ok`): forward delete blocked 2,099 ms then tombstone refused; reverse delete blocked then soft-deleted; control reproduced live row on tombstone and was restored | `logs/phase1/db01-db02-race.log` |
| Committed DB-03 race script | `NOTELIKEUS_DB_CONTAINER=… bash scripts/ops/attachment-finalize-delete-race.test.sh` | **9/9 `ok`** (scenario 1 refused after 3,037 ms, no row/claim; scenario 2 refused after 2,935 ms, 209,715,200 bytes / 20 rows) | `logs/phase1/race-attachment.log` |
| DB-03 control `note-lock` | `ATTACHMENT_RACE_CONTROL=note-lock …` | **caught**: 4 expected failures; control reproduced live attachment on tombstone; core restored | `logs/phase1/race-attachment-control-note-lock.log` |
| DB-03 control `finalize-locks` | `ATTACHMENT_RACE_CONTROL=finalize-locks …` | **caught**: 8 expected failures; quota overshoot 220,200,960 bytes / 21 rows; core restored | `logs/phase1/race-attachment-control-finalize-locks.log` |
| Committed note-write race | `NOTELIKEUS_DB_CONTAINER=… bash scripts/ops/note-write-race.test.sh` | **5/5 `ok`** (B conflicted after 3,836 ms; conflict carried A's revision/title) | `logs/phase1/race-note-write.log` |
| Committed wipe-lock race | `NOTELIKEUS_DB_CONTAINER=… bash scripts/ops/wipe-lock-race.test.sh` | **2/2 `ok`** (wipe waited ~3 s; no note outlived wipe) | `logs/phase1/race-wipe-lock.log` |
| Worker lifecycle E2E (Miniflare R2) | `node scripts/lifecycle.e2e.p3bt.mjs` | **16/16 checks pass** (two accounts same IDs, v1 retry `alreadyUploaded`, v2 races 200/409, commit, cross-account isolation, delete/terminal/re-upload, cleanup) | `logs/phase1/lifecycle-e2e.log` |
| Account-deletion E2E (real `wrangler dev --test-scheduled`, local R2) | `node scripts/account-deletion-e2e.p3bt.mjs` | **36/36 checks pass** (`DELETE /v1/account` 200, old-token NL003/refusal, amr retention across refresh, direct RPC refusal, interrupted sweep, stray/late R2 bytes, bystander isolation) | `logs/phase1/account-deletion-e2e.log` |

Notes from the lanes:

- **Matrix coverage** (`worker_http_matrix.mjs`): missing/garbage bearer 401; disallowed MIME
  `text/plain` and `image/svg+xml` 415 with no row; `IMAGE/PNG; charset=binary` accepted and stored
  as `image/png` with the real 600-byte length; v2 row provisional until note commit, then listed;
  GET returns identical bytes/hash and `nosniff`/attachment headers; cross-owner PUT 403 with no row
  or R2 object; identical retry `alreadyUploaded`; different bytes under same id 409; 0-byte upload
  refused with no row; 1-byte accepted (size 1); exactly 10 MiB accepted and stored at 10,485,760
  bytes; 10 MiB + 1 byte 413 with no row; bytes-without-row retry recovers; live row with deleted
  object repairs on retry without duplicating; DELETE 200 `deleted+confirmed`, row soft-deleted /
  delete-claimed / object-confirmed, GET 404, R2 object gone, repeat DELETE idempotent, re-upload
  409; cross-owner DELETE 404 leaves object intact; direct old 7/6-arg and Worker RPC denied to
  authenticated/anon with 401/403 and no rows; `service_role` direct trusted RPC accepted, stores
  explicit owner + normalised `image/webp` + size 9, wrong object key rejected with `object_key
  does not match owner namespace` and no row. Stored-bytes sum after delete equals 10,487,161
  (confirmed-deleted row excluded).
- **Fail-closed** (`worker_key_failclosed.mjs`): temporary Workers without `SUPABASE_SERVICE_ROLE_KEY`
  and with the anon key placed in that slot both answer **503** naming `SUPABASE_SERVICE_ROLE_KEY`
  and create no row; the real Worker with the service key accepts the positive-control upload for
  the same note (48 bytes). Both temporary Workers' logs were preserved in `logs/worker-nokey.log`
  and `logs/worker-wrongkey.log` (in `/tmp`, not copied) and their dirs removed; their local R2 state
  was separate from the main Worker's.
- Account-deletion E2E leaves its synthetic bystander account plus two `account_deletion_requests`
  rows per deleted account (the 2-hour fence by design); the 4 queue rows visible in the final pgTAP
  run were these plus the two cleanup requests from the lifecycle run. They were removed only by
  the subsequent old-DB reset, never by truncating the queue.

## 7. Production rollout/rollback sequence, stop conditions, monitoring and owner preconditions

This rehearsal **did not deploy or migrate anything**. The production sequence remains
[`docs/DEPLOYMENT_RUNBOOK.md`](../../../DEPLOYMENT_RUNBOOK.md) §5; the rehearsal supports it as
follows.

### 7.1 Owner preconditions (must be confirmed before any hosted action)

1. **`SUPABASE_SERVICE_ROLE_KEY` exists** for the attachments Worker. The deploy job now fails
   early without it; after `20261220010000`, uploads fail closed (503) without it, account deletion
   answers 503 and sweeps do nothing. (Rehearsed fail-closed: 503, no rows.)
2. Cloudflare deployment secrets (`CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`) and the Supabase
   project secrets (`SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`, `SUPABASE_PROJECT_REF`,
   `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`) are configured; `confirm_worker_name` and exact
   `r2_bucket` typed for the dispatch.
3. Database backup/snapshot and an explicit rollback decision; DB-02 changes no table or row data,
   but the trust model does.
4. Read the exact pending migration list before dispatching: only `20261220000000`,
   `20261220010000`, `20261220020000` may be acknowledged Worker-first. Any other pending migration
   must be applied first (guard rejects it).
5. Owner acceptance of the rollback trade-off: reversal re-opens the legacy caller-supplied metadata
   trust hole until the Worker is rolled back and the schema re-migrated.

### 7.2 Sequence

1. Confirm preconditions (1–4) and that the target production Worker has the service-role key.
2. Dispatch `attachments-worker.yml` from `main` with `allow_pending_migrations` set to the **exact**
   pending set (typically `20261220010000`, or `20261220010000,20261220020000` if DB-04 is also
   pending). The guard accepts only an exact non-empty match drawn from the allowed three.
3. With the new Worker live on the old schema, smoke: upload (through the Worker), GET on a second
   device, identical retry, delete; check the Worker log shows the one-time fallback warning and no
   schema error. Confirm direct authenticated old RPC still succeeds **only** in this pre-migration
   window (expected legacy state).
4. Run `supabase.yml` (`target: production`, typed project ref) to apply the migration(s); verify
   `migration list --linked` shows them applied.
5. Smoke on a throwaway note: upload → DB row `size_bytes`/`mime_type` match the bytes sent; retry;
   delete; then as an authenticated user `POST /rest/v1/rpc/finalize_note_attachment_put` and
   `..._worker` both answer 403/`42501`; account deletion (`DELETE /v1/account`) works.
6. Re-run the local/CI gates: pgTAP, race scripts + controls, Worker tests, and the account-deletion
   E2E (this workspace's evidence shows the expected outcomes).

### 7.3 Rollback sequence

1. Ship and apply a **new** reversal migration: grant `EXECUTE` on both legacy overloads to
   `authenticated`, revoke `service_role` EXECUTE, drop `finalize_note_attachment_put_worker` and
   its internal core (never edit history or hand-drop objects on hosted). Verify the trusted RPC is
   gone and legacy grants are restored.
2. Roll the Worker back (`wrangler rollback` / previous commit). The new Worker keeps working during
   the interval by falling back; the old Worker then uses the restored grant.
3. **Never reverse the order** (Worker first while the grant is revoked breaks all uploads).
4. Re-run the isolated checks before reopening writes; if rollback is abandoned, re-apply the forward
   migration and re-verify direct-RPC denial.

### 7.4 Stop conditions / abort criteria

- Worker deploy fails on missing `SUPABASE_SERVICE_ROLE_KEY` or any secret check → abort; fix
  preconditions.
- Guard rejects the pending list (mismatch, extra, missing, non-compatible, empty, malformed) →
  apply the non-compatible migration(s) first; do not widen the allowlist.
- After new Worker is live on the old schema: uploads fail 5xx/403 instead of the expected fallback
  200; the fallback warning is absent while pending migrations remain; retry/delete behaves
  differently from the isolated baseline → stop and roll back the Worker (old DB is unchanged).
- After migration: any user upload returns 503 `SUPABASE_SERVICE_ROLE_KEY` (key missing or wrong
  role), or direct authenticated 7/6-arg/worker RPCs are **not** denied, or stored row metadata
  disagrees with uploaded bytes → stop; do not open writes; investigate ACL/key, roll back only via
  the ordered sequence above.
- Account deletion starts answering 503 or leaves `account_deletion_requests` growing; sweeps do
  nothing → service-role key/deploy misconfiguration; stop and fix before proceeding.
- Any sign of a Cloudflare-origin 5xx storm, orphan-object growth, or unexpected 401/403 from the
  trusted RPC (the Worker treats these as fail-closed configuration errors, not fallbacks) → stop.

### 7.5 Monitoring/verification signals

- Worker log: `[Worker] Trusted attachment finalization RPC unavailable; using the legacy
  user-token finalize` (expected once during Worker-first window only), `Upstream database schema
  out of date`, `Attachment finalization requires the Worker service-role key`, `Attachment
  delete left unconfirmed`, account-deletion `left for the sweep`, plus any 403/503 rate change.
- DB: `note_attachments.size_bytes`/`mime_type` equal to uploaded bytes/normalised Content-Type;
  `account_deletion_requests` drained after the 2-hour fence; no live attachment rows on tombstoned
  notes (DB-01); stored bytes ≤ 200 MB and ≤ 20 live rows per note.
- Direct API probes as an authenticated synthetic user: old 7/6-arg and worker RPC return 403/`42501`
  in migrated state; anon returns 401/403.
- The scripted matrix/races/E2E in `evidence/backend/scripts/` are repeatable local gates; keep the
  committed race script in CI.


## 8. Limitations and residuals

- **Nothing hosted was exercised**: no hosted migration, Worker/R2 deploy, Cloudflare cron,
  rate-limited edge, or production `SUPABASE_SERVICE_ROLE_KEY`; local Worker uses Miniflare R2 and
  no `ATTACHMENT_RATE_LIMITER` binding (the log correctly warns rate limiting is off locally).
- **Old-DB reset failure**: `supabase db reset --workdir /tmp/notelikeus-p3bt/old-db-workdir` (45
  migrations) failed during container re-initialisation (`role "postgres" does not exist`, then
  `container is not ready: read ECONNRESET`) and left the DB container unhealthy. Resurrecting it
  was stopped to respect the host-RAM/timebox (QA emulator starts next; 15 GiB host). Consequences:
  - old Worker + old DB baseline (45 migrations) and new Worker + old DB fallback are **not-run on a
    clean 45-migration DB**;
  - the Worker-first `supabase migration up` transition and real pending-state guard
    (`MODE=both`/`db02`) are **not-run**;
  - the reverse state and fallback contract were exercised on the migrated DB after the temporary
    reversal SQL, and the old Worker's legacy path passed 11/11 there. This is strong but not
    identical to a 45-migration DB (the reversed DB retains the DB-02 history row and DB-04).
- **Test-script corrections**: two first-run matrix failures were test harness defects, fixed and
  re-run to 67/67: (a) a disallowed-MIME case used a label containing `/` in the attachment id, so
  the Worker correctly answered 404 before the MIME check; (b) the stored-bytes expectation included
  an attachment created later in the script. Neither exposed a product issue.
- **Account-deletion E2E leaves synthetic state by design**: a bystander account and 2-hour fence
  rows remain; they were cleared by the subsequent reset. The E2E used 3 synthetic users and did
  not touch owner/prod data. The lifecycle run's two cleanup deletions also left request rows.
- **Old Worker on migrated DB leaves orphaned R2 bytes**: bytes are written before finalize; the
  403 refusal leaves an unreferenced object recoverable by retry/sweep. Documented for the
  "intentionally incompatible" case; do not run this combination in production.
- **Temporary reversal SQL is not a migration** and leaves migration history divergent; it was
  applied once on the disposable stack.
- **Dirty-stack fingerprint check** was recorded for the 12-row synthetic fixture; the 4 leftover
  E2E rows were additionally covered by full pgTAP 47/614 (OBS-6).
- **Rust live lanes**: run on this stack by `rust-p3` (core 6/6, native window 1/1, app 3/3 after a
  lead-approved test-only fix); their evidence lives under `evidence/rust/` and is not duplicated
  here. 12 synthetic users/14 notes/3 attachments were left by those runs and cleared by the
  reset; `stack.env` keys were local disposable keys only.
- **Secrets**: the shared `/tmp/notelikeus-p3bt/stack.env`, `.dev.vars` and temp Worker dirs were
  removed during teardown; no local keys or tokens appear in the committed docs/evidence. (The
  shared env file was mode 600 and never committed/logged.)
- The old-DB workdir and temp Workers' R2 states remain only under `/tmp` as disposable artefacts
  (not required for reproducibility; all logs/scripts were copied into `evidence/backend/`).
- **Stack teardown**: `supabase stop --workdir /tmp/notelikeus-p3bt/workdir --no-backup --yes` exit 0;
  no p3bt containers or volumes remain; ports 57324–57329/8787/8789 are free; the QA `p3qa` stack
  and the owner DB (`supabase_db_notelikeus`, stopped) were not touched.


## 9. Evidence index and exact commands

Directory: `docs/audits/2026-12-20-phase3/evidence/backend/`.

| Path | Contents |
|---|---|
| `obs6/` | clean baseline pgTAP, dirty red (26–28 fail), dirty green (33/33), dirty full 47/614, unrelated-row fingerprints before/after, helper guard checks, negative-control logs (broken rotation; broken order dirty + clean) |
| `probes/` | `acl-audit-migrated.txt`, `db-trust-probe.txt`, `db-acl-role-probe.txt`, `db04-boundary-probe.txt`, `sha-identities.txt`, `reversal-verify.txt`, `reopened-trust-after-reversal.txt` |
| `logs/` | `clean-db-reset.log`, `pgtap-clean-final.log`, Worker test/typecheck/lint logs, guard test logs; `phase1/` (reset, matrix fixed, fail-closed, abuse, DB-01/02 race, DB-03 race + both controls, note-write, wipe-lock, lifecycle, account-deletion E2E, post-E2E pgTAP); `phase2/` (old Worker vs migrated DB, reversal apply, new/old Worker vs reversed DB, old-DB reset failure, guard synthetic allowlist, Worker logs, DB state); `cleanup/` |
| `scripts/` | Rehearsal scripts and probes (`worker_http_matrix.mjs`, `worker_key_failclosed.mjs`, `worker_smoke.mjs`, `worker_ctl.sh`, `db_trust_probe.sql`, `db_acl_role_probe.sh`, `db04_boundary_probe.sql`, `acl_audit.sql`, `seed_dirty.sql`, `fingerprint_dirty.sql`, `guard_rehearsal.sh`, `reversal_DB02_temporary.sql` + verify, `reopened_trust_demo.sql`, `db02-abuse-p3bt.sh`, `db01-db02-final-race-p3bt.sh`, `lifecycle.e2e.p3bt.mjs`, `account-deletion-e2e.p3bt.mjs`) — copies for evidence; originals ran from `/tmp/notelikeus-p3bt/scripts/` |
| `stack/stack-identity.txt` | project/container/port/volume identity, migration count, Worker health at rehearsal |
| `logs/cleanup/` | `supabase-stop.log`, `cleanup-verification.txt` (no p3bt containers/volumes/ports; owner DB stopped; QA stack untouched) |

Key exact commands (run from the repository or `/tmp/notelikeus-p3bt`):

```bash
# stack (disposable, project notelikeus-p3bt; ports 57325/57326/57324/57328, Worker 8787)
supabase start --workdir /tmp/notelikeus-p3bt/workdir
supabase db reset --workdir /tmp/notelikeus-p3bt/workdir --yes          # 47 migrations, 47/614 pgTAP
supabase test db --workdir /tmp/notelikeus-p3bt/workdir
# OBS-6 dirty fixture + red/green (see §1)
PGPASSWORD=postgres psql -h 127.0.0.1 -p 57325 -U postgres -d postgres -f scripts/seed_dirty.sql
supabase test db --workdir /tmp/notelikeus-p3bt/workdir .../notelikeus_account_deletion.test.sql
# clean-stack negative control: temporary broken ordering, then restore pg_get_functiondef output
psql ... -f scripts/list_pending_broken_order.sql
# Worker & trust probes (migrated DB, new Worker)
node scripts/worker_http_matrix.mjs
node scripts/worker_key_failclosed.mjs
QA_ENV_FILE=/tmp/notelikeus-p3bt/stack.env DB_CONTAINER=supabase_db_notelikeus-p3bt \
  WORKER_URL=http://127.0.0.1:8787 bash scripts/db02-abuse-p3bt.sh
NOTELIKEUS_DB_CONTAINER=supabase_db_notelikeus-p3bt bash scripts/ops/attachment-finalize-delete-race.test.sh
NOTELIKEUS_DB_CONTAINER=supabase_db_notelikeus-p3bt ATTACHMENT_RACE_CONTROL=note-lock  bash scripts/ops/attachment-finalize-delete-race.test.sh
NOTELIKEUS_DB_CONTAINER=supabase_db_notelikeus-p3bt ATTACHMENT_RACE_CONTROL=finalize-locks bash scripts/ops/attachment-finalize-delete-race.test.sh
node scripts/lifecycle.e2e.p3bt.mjs
# account-deletion E2E required Worker restarted with --test-scheduled:
W=$(ls ~/.npm/_npx/*/node_modules/.bin/wrangler | head -1); (cd worker && "$W" dev --port 8787 --ip 127.0.0.1 --test-scheduled)
# env above is read from stack.env; worker smoke helper:
scripts/worker_ctl.sh start old   # 4f4b2e6f copy; EXPECT=denied smoke against migrated DB -> 403, no row
psql ... -f scripts/reversal_DB02_temporary.sql
psql ... -f scripts/reversal_verify.sql
psql ... -f scripts/reopened_trust_demo.sql
scripts/worker_ctl.sh start new   # smoke full against reversed DB -> fallback 11/11
scripts/worker_ctl.sh start old   # smoke full against reversed DB -> 11/11
bash scripts/guard_rehearsal.sh all
# Worker/guard unit gates (repo worktree):
npm --prefix workers/attachments test && npm --prefix workers/attachments run typecheck && npm --prefix workers/attachments run lint
bash scripts/ops/require-migrations-applied.test.sh
node --test scripts/ops/attachments-worker-deploy.test.mjs
```

## 10. Status summary

| Item | Status |
|---|---|
| OBS-6 fixture isolation (tests 26–28) | **FIXED / CODE VERIFIED** (`426f4e73`); clean + two dirty stacks pass; unrelated rows preserved; negative controls fail loudly; F7 plan 49 untouched |
| DB-01 lock order + races/controls | **RE-VERIFIED** on migrated stack (9/9 + 4-failure note-lock control + 8-failure finalize-locks control, both restored; DB-01/DB-02 two-session race 5 `ok`) |
| DB-02 trust/ACL/quota/terminal/fail-closed | **RE-VERIFIED** locally: ACLs, `current_user`/`search_path`, direct-RPC denials, owner binding, 20/209,715,200 boundaries, terminal gate, real bytes/normalized MIME, missing/wrong key 503, matrix 67/67, abuse 9 `ok`, lifecycle 16/16, account deletion 36/36 |
| DB-04 `pull_changes` | **RE-VERIFIED**: pgTAP + direct boundary probes (`NULL`, 0, negative, huge, 1/2/3/100/1000) |
| Compatibility matrix | **PARTIAL**: new Worker+migrated (PASS); old Worker+migrated (403 refused as designed); new Worker+reversed (fallback 11/11); old Worker+reversed (11/11); **old Worker+old DB and new Worker+old DB (clean 45) NOT RUN** due to reset failure |
| Worker-first sequence | **PARTIAL**: guard unit tests 19/19 + synthetic all-three allowlist pass; **real old-DB migration-up transition NOT RUN** |
| Reverse/rollback rehearsal | **PASS** on disposable stack: reversal SQL applied, trusted/core gone, legacy grants restored, reopened legacy trust demonstrated, new Worker fallback and old Worker rollback 11/11; rollback order warning documented |
| Hosted deploy/migration | **NOT RUN** (out of scope; owner preconditions in §7) |
| Stack teardown | p3bt containers/volumes/Worker stopped and removed; owner DB and QA stack untouched (see `logs/cleanup/`) |
