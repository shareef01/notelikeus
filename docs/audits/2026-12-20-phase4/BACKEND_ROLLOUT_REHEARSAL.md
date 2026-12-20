# Phase 4 backend rollout and migration rehearsal

**Owner:** Agent 2 (`backend-p4`). **Full evidence:** [`evidence/backend/BACKEND_P4_RESULT.md`](evidence/backend/BACKEND_P4_RESULT.md)
(127 files, ~708 KB; secret-scanned clean; raw logs/scripts retained at
`/mnt/dev-data/archive/notelikeus-p4bt/`).
**Disposable stack:** `notelikeus-p4bt` (DB 58325, API 58326, Mailpit 58324, Worker 8787; unique
volumes/workdir) — torn down 19:23 CET with no containers/volumes/ports left. Owner DB
`supabase_db_notelikeus` (54325) was never touched; no hosted migration/Cloudflare deploy.

## 1. Migration facts verified from Git (not assumed)

- `git ls-tree 4f4b2e6f:supabase/migrations` → **45 migrations**, latest
  `20261220000000_attachment_finalize_note_write_lock.sql`.
- `216edfe6` / `bcc491e2` / `9c15b795` / final HEAD → **47 migrations**; additions:
  `20261220010000_attachment_worker_finalize_trust.sql` and
  `20261220020000_pull_changes_effective_limit.sql` (both introduced in `9c15b795`).
- Therefore `20261220000000` is already in the 45-migration old DB; the **real pending pair at the
  Worker-first transition is `{20261220010000, 20261220020000}`**. The guard allowlist still lists
  `{20261220000000, 20261220010000, 20261220020000}`, and the rehearsal verified exact/subset/extra/
  malformed/non-compatible handling against the live pending set.
- Worker source tested = committed `workers/attachments/src` (zero diff to current final HEAD and
  Phase 3 candidate), old Worker = `4f4b2e6f` archive; no migration/Worker source edits.

## 2. Lanes executed on the new stack

| Lane | Result |
|---|---|
| Clean 45-migration old DB (fresh `supabase start`, unique project/volumes; no reset) | `migrations=45 max=20261220000000 worker_rpc=0 core=0 old7_auth=true old7_svc=true old7_anon=false`; 0 users/notes/attachments/queue |
| Old Worker (`4f4b2e6f`) on clean old DB | **11/11** PUT/GET/retry/409/cross-owner/delete/terminal |
| New Worker on clean old DB | **11/11** with one-time fallback warning; row `100|image/png`; trusted RPC absent path handled |
| Worker-first guard + real transition | Guard rehearsal **15 ok / 0 failures** (denial, exact pair accepted, subsets/extra/non-compatible/malformed rejected); actual `supabase migration up` applied `10000`→`20000` with Worker live → `47, worker_rpc=1, old7_auth=false, worker_rpc_svc=true`; post-migration trusted smoke **11/11**, fallback warning stayed 1 |
| Migrated DB regression | HTTP matrix **67/67**; key fail-closed **10/10**; DB-02 abuse **9 ok/0 fail**; DB-01/02 race + control caught; DB-03 **9/9** + note-lock (4 expected failures) + finalize-locks (8 expected failures) controls caught/restored; note-write **5/5**; wipe-lock **2/2**; lifecycle **16/16**; trust probe ok; ACL role **12/12**; DB-04 boundary PASS (after first invalid probe was rerun and documented); pgTAP **47/614 PASS**; Worker tests **210/210**, typecheck/lint clean; guard unit 19 ok; deploy config 8 pass |
| Legacy old Worker on migrated DB | PUT **403**, 0 DB rows, R2 orphan present=true — **3/3** fail-closed, no row created |
| Reversal / rollback | Temporary reversal SQL (never committed): `worker_rpc=0/core=0`, legacy ACL `auth=t/svc=f/anon=f`; reopened trust stored caller-supplied `size_bytes=1` for 7-arg and 6-arg; history stayed 47. New Worker on reversed DB **11/11** with fallback warning once; old Worker on reversed DB **11/11** |
| Recovery | Clean reset restored `migrations=47, queue=0, users=0, trusted_rpc=1, legacy7_auth=false, legacy6_auth=false, worker_rpc_svc=true`; final clean pgTAP **47/614 PASS** |
| OBS-6 | Dirty full **47/614 PASS**; unrelated 12-row fingerprint identical before/after full and after controls (`e848ea2555f02629dd235312b4db24ab`); helper guards raise as designed; both negative controls (no rotation, order by requested_at only) fail loudly; restore **2/33 PASS** |

## 3. Rollout order (confirmed as mandatory)

1. Deploy **new Worker** first (with production `SUPABASE_SERVICE_ROLE_KEY`); it can run against the
   old DB via the one-time legacy fallback (warning logged once).
2. Verify old-schema fallback smoke and Worker health/account-deletion readiness.
3. Apply the pending migrations in order (`20261220010000`, `20261220020000`; `20261220000000` is
   already present on a 45-migration DB) using the repository guard with the exact allowlist; never
   bypass/expand without review.
4. Verify trusted path (`worker_rpc=1`, `legacy7_auth=false`), upload/GET/delete/account deletion and
   old-Worker refusal (403/no row; expect R2 orphan bytes until cleanup/retry).
5. Only then deploy web/other consumers, with monitoring and rollback window.

Rollback: do **not** roll the DB back to old ACLs while an old Worker would accept caller-supplied
size/MIME; prefer rolling forward with the new Worker. If DB reversal is ever required, restore
old grants/revoke `service_role` while the new Worker stays live (fallback proven 11/11), roll the
Worker back only after reversal, then restore migrated state; see
`evidence/backend/BACKEND_P4_RESULT.md` and `ROLLBACK_RUNBOOK.md`.

## 4. Limitations (honest)

- **Account-deletion E2E** was 35/36 under host load (only `seed: uploaded object visible in R2`),
  then retries hit `wrangler r2 object put --local` / R2-CLI "Network connection lost"/read failures
  while all Worker-HTTP/DB product assertions passed (Phase 3 unloaded was 36/36). QA reruns
  independently; harness/R2-CLI flakiness documented, not product failure.
- First DB-04 probe was invalid (ran before pgTAP `tests` schema; rerun passed); first lane5/6 harness
  run had an `run_env` bug (127s) and is retained; corrected `lane5_6b` is the reported run.
- Nothing hosted/staging deployed; no production credentials; no rate-limit binding locally
  (expected warning); no old-vs-new DB performance A/B (schema identical).
- Owner preconditions remain: production service-role key, hosted backup/rollback window,
  monitoring/on-call, exact pending-migration check, and staging dry run.
