# DB-02/03/04: attachment trust, races and page limits

Commit `9c15b795` (migrations `20261220010000_attachment_worker_finalize_trust.sql`,
`20261220020000_pull_changes_effective_limit.sql`, Worker and CI) closes DB-02/03/04 in the branch.
Nothing was deployed or applied to a hosted project; the owner's local DB was not started or
modified.

## DB-02: attachment metadata is Worker-authoritative

### Problem

`finalize_note_attachment_put` accepted caller-supplied `p_size_bytes` and `p_mime_type`. Only the
Worker knows the bytes actually stored in private R2, but an authenticated owner could call the RPC
directly to pre-create or rewrite its own attachment rows with an under-reported size, defeating
the per-owner 200 MB quota at operator cost. Cross-account access was not reachable. `claim_
note_attachment_content` binds only a SHA-256, not size/MIME, and is itself user-callable.

### Trust model

- `public.finalize_note_attachment_put_worker(p_owner_id, ...)` is the new entry point.
  - Granted to `service_role` only; revoked from PUBLIC/anon/authenticated.
  - Defence-in-depth: `current_user` must be `service_role` (or the migration/test owner `postgres`).
  - The Worker authenticates the bearer, derives the owner UID and object key itself, reads the
    body under the size cap, and sends the real byte length plus the normalised Content-Type.
  - It delegates to `notelikeus_internal.finalize_note_attachment_put_core`, which carries the one
    authoritative body: validation, DB-01 lock order (`note_sync_write` then
    `note_attachment_quota`), terminal-delete gate, 20-per-note/200 MB quota accounting,
    provisional/commit semantics and `ON CONFLICT` behaviour. Existing positive-limit behaviour is
    unchanged.
- The old seven-argument and six-argument `finalize_note_attachment_put` functions keep their exact
  signatures and bodies (including the DB-01 lock) for rollback and legacy compatibility, but their
  EXECUTE grants are revoked from PUBLIC/anon/authenticated and granted to `service_role` only.
- No web/Android/Rust client calls finalize directly; they upload through the Worker. The old
  Android `register_note_attachment` client declaration is dead code (no production caller) and its
  RPC is already revoked elsewhere.
- Content claims are unchanged (hash binding only); authoritative size/type comes from the Worker.

### Worker behaviour and compatibility

- New Worker calls the trusted RPC with `SUPABASE_SERVICE_ROLE_KEY`.
- Fallback to the old user-token finalize happens only when the trusted RPC is absent (database
  predates the migration; HTTP 404/PGRST202) and the old path is still executable. This makes
  Worker-first deployment safe against an old database.
- Once the migration is applied, the old path is denied. If the Worker lacks the service-role key
  against a migrated database, uploads fail closed with a clear 503
  (`SUPABASE_SERVICE_ROLE_KEY`); they do not silently fall back to caller-supplied metadata.
  5xx/401/403/malformed trusted answers never fall back.
- The Worker deploy job now requires `SUPABASE_SERVICE_ROLE_KEY`; this is a release precondition.
- Bytes written before metadata finalization remain recoverable via retry (existing F-08 policy).

### Rollout sequence (not performed)

1. Rehearse on an isolated stack.
2. Confirm production Worker has `SUPABASE_SERVICE_ROLE_KEY`.
3. Dispatch `attachments-worker.yml` with `allow_pending_migrations` set to the **exact** pending
   migration version (`20261220010000`). The new Worker runs against the old DB using the legacy
   fallback.
4. Smoke upload/download/retry/delete on an authenticated account.
5. Dispatch `supabase.yml` to apply migrations; verify migration list.
6. Smoke trusted upload, retry, delete, and direct-RPC denial (`42501`).

The `allow_pending_migrations` input is empty by default and only accepts the exact non-empty
pending set, and only versions the current Worker tolerates while absent (`20261220000000`,
`20261220010000`, `20261220020000`); mismatch, extra, missing, non-compatible, empty or malformed
values are rejected (19 guard tests).
Worker-first is required for this migration because an old Worker would be denied finalization
after the grant change.

### Rollback order

Reverse of rollout:

1. Apply a reversal migration restoring EXECUTE on the old 7/6-arg finalizers to `authenticated`
   and dropping the worker RPC/core. The new Worker keeps working because it falls back when the
   trusted RPC is absent.
2. Roll the Worker back (`wrangler rollback` or previous commit). The old Worker uses the restored
   grant.

No table or row changes are involved in DB-02.

## DB-03: committed race coverage

`scripts/ops/attachment-finalize-delete-race.test.sh` uses two real sessions and a
`pg_stat_activity` barrier (application_name), with timeouts and cleanup:

- **Scenario 1:** finalize holds the note-write lock while delete waits; delete wins, finalize is
  refused by the tombstone, no live row or claim remains. Negative control
  (`ATTACHMENT_RACE_CONTROL=note-lock`) removes the DB-01 note lock and reproduces the stale row.
- **Scenario 2:** concurrent quota finalizations serialize on the quota lock; stored bytes stay at
  the 209,715,200-byte boundary with 20 rows. Negative control
  (`ATTACHMENT_RACE_CONTROL=finalize-locks`) removes the lock and shows quota overshoot
  (220,200,960 bytes / 21 rows).

Wired into `supabase.yml` database-tests after the existing wipe/note-write races. QA independently
ran the script (9/9) and both controls; each control restores the function afterwards.

## DB-04: `pull_changes` effective limit

The old body read `LIMIT GREATEST(p_limit,1)` but compared `has_more` with raw `p_limit`.
PostgreSQL ignores NULL in `GREATEST`, so `p_limit => null` returned **one** change (not unbounded
as first suspected) and `has_more: null`. The fix uses
`GREATEST(1, LEAST(COALESCE(p_limit,100),1000))` for both the LIMIT and `has_more`; signature,
return shape, NL003 account-deletion fence and `wipe_generation` are unchanged. Every existing
positive client limit (web 100, Rust 100, tests 1/100) behaves as before. 19 pgTAP checks cover
null, zero, negative, huge and boundary values.

## Verification

Isolated stack (`notelikeus-bt`, API 54426/DB 54425, unique volume; removed afterwards), then
independently by QA on a fresh `notelikeus-qa2` stack:

| Gate | Result |
|---|---|
| Fresh migration replay | 47/47 applied from empty DB (`schema_migrations=47`) |
| pgTAP | 47 files / 611 tests pass (was 45/546; +46 DB-02, +19 DB-04) |
| DB-01 / DB-03 races | wipe-lock 2/2, note-write 5/5, new attachment race 9/9; both negative controls caught and restored |
| Worker | 8 files / 210 tests (was 198); typecheck 0; lint 0/0; deploy/guard tests 8/8 + 19/19 |
| DB-02 abuse | authenticated 7-arg/6-arg direct RPC → HTTP 403 `42501`, 0 rows; authenticated/anon worker RPC → 403/401; real Worker PUT → DB row recorded exact bytes/MIME (70|image/png) |
| Worker lifecycle / account deletion E2E | 16/16 and 36/36 on QA isolated stack with service key |

The 23 existing pgTAP files whose call sites finalized as the authenticated user now call the test
helper `tests.finalize_note_attachment_put`, a `SECURITY DEFINER` wrapper that invokes the trusted
RPC with `auth.uid()` as owner (the test owner is trusted by the RPC's `current_user` check).
Existing direct-call authorization/abuse assertions were kept direct, and new tests assert the
revoked direct grants and metadata authority, so the helper does not weaken the coverage.
An independent-review follow-up (`200ae2e0`) adds a transaction-local test that temporarily
restores the legacy grants, exercises both 7- and 6-argument finalizers as the real `authenticated`
role with RLS active, then revokes again, so the rollback path keeps direct test coverage. QA
confirmed that file passes (49/49).

The Rust live test that seeded a positioned image through the old user-token finalizer was updated
in the same follow-up to call the trusted Worker RPC with
`NLK_TEST_SUPABASE_SERVICE_ROLE_KEY`; the `desktop-rust.yml` live job passes that key from the local
stack. `cargo check` for the test target passes; the live run itself was not executed on this host.

## Local DB repair / adoption plan (owner consent required)

The owner's local Supabase DB `supabase_db_notelikeus` (port 54325) is currently stopped and was
not touched. The DB-01 function body was applied manually earlier without a migration-history row.
When the owner wants local parity:

1. Back up the local database/volume first; confirm no other local process uses it.
2. Inspect `supabase_migrations.schema_migrations` for which of `20261220000000`,
   `20261220010000`, `20261220020000` are recorded, and compare the deployed DB-01 function body
   with migration `20261220000000`.
3. Prefer a normal migration path (`supabase migration up`/`supabase start`) with owner consent;
   do not hand-edit functions again if avoidable. If the DB-01 row is missing while the body is
   already applied, reconcile history deliberately (record or re-apply idempotently) rather than
   resetting the database.
4. Confirm `SUPABASE_SERVICE_ROLE_KEY` is configured for any local Worker before exercising the new
   finalize path; otherwise uploads fail closed by design on the migrated DB.
5. Re-run pgTAP and the race scripts against the local DB; never copy the owner's DB into CI.

## Owner/release actions

- Confirm production `SUPABASE_SERVICE_ROLE_KEY` is set for the attachments Worker.
- Follow the Worker-first rollout and rollback order above; do not apply the migration before the
  new Worker is live.
- Hosted migration/deploy was **not** performed in this audit.
