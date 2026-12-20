#!/usr/bin/env bash
# OBS-6 re-verification on p4bt dirty stack: dirty green, full dirty, helper negative controls,
# unrelated-row fingerprints.
set -uo pipefail
ROOT=/mnt/dev-data/archive/notelikeus-p4bt
LOG=$ROOT/logs
export PGPASSWORD=postgres
PSQL=(psql -h 127.0.0.1 -p 58325 -U postgres -d postgres -X -v ON_ERROR_STOP=1)
TESTS="$ROOT/workdir/supabase/tests/database"
scoped() { supabase test db --workdir "$ROOT/workdir" "$TESTS/000-setup-test-helpers.sql" "$TESTS/notelikeus_account_deletion.test.sql"; }
echo '=== seed dirty fixture (12 unrelated rows)'
"${PSQL[@]}" -f "$ROOT/scripts/seed_dirty.sql" > "$LOG/obs6-seed.log" 2>&1; echo "seed EXIT=$?"
echo '=== fingerprint before'
"${PSQL[@]}" -f "$ROOT/scripts/fingerprint_dirty.sql" > "$LOG/obs6-fingerprint-before.txt" 2>&1; cat "$LOG/obs6-fingerprint-before.txt"
echo '=== dirty scoped test (helper + account deletion)'
scoped > "$LOG/obs6-dirty-scoped.log" 2>&1; echo "scoped EXIT=$?"; grep -E '^(ok|not ok)|Result:|passed|failed|Files=|Tests=' "$LOG/obs6-dirty-scoped.log" | tail -6
echo '=== full dirty pgTAP (47 files / 614 tests expected)'
supabase test db --workdir "$ROOT/workdir" > "$LOG/obs6-dirty-full.log" 2>&1; echo "full-dirty EXIT=$?"; tail -8 "$LOG/obs6-dirty-full.log"
echo '=== fingerprint after single+full'
"${PSQL[@]}" -f "$ROOT/scripts/fingerprint_dirty.sql" > "$LOG/obs6-fingerprint-after-full.txt" 2>&1; cat "$LOG/obs6-fingerprint-after-full.txt"
echo '=== helper guard checks (negative inputs + positive control)'
"${PSQL[@]}" -f "$ROOT/scripts/helper_guard_checks.sql" > "$LOG/obs6-helper-guard-checks.log" 2>&1; echo "helper-guards EXIT=$?"; grep -E 'NOTICE|ERROR' "$LOG/obs6-helper-guard-checks.log"
echo '=== save current list_pending_account_deletions definition'
"${PSQL[@]}" -Atc "select pg_get_functiondef('public.list_pending_account_deletions(integer)'::regprocedure)" > "$ROOT/scripts/list_pending_original.sql"
echo '=== negative control A: pre-DB-03 no-rotation body (expect helper cap failure)'
"${PSQL[@]}" -f "$ROOT/scripts/list_pending_broken_rotation.sql" > /dev/null 2>&1
scoped > "$LOG/obs6-neg-control-broken-rotation.log" 2>&1; echo "broken-rotation EXIT=$? (expect non-zero)"; grep -E 'not ok|ERROR|claim_next|Result:|passed|failed' "$LOG/obs6-neg-control-broken-rotation.log" | head -8
"${PSQL[@]}" -f "$ROOT/scripts/list_pending_original.sql" > /dev/null 2>&1
echo '=== negative control B: rotation but order by requested_at only (expect test 27 failure)'
"${PSQL[@]}" -f "$ROOT/scripts/list_pending_broken_order.sql" > /dev/null 2>&1
scoped > "$LOG/obs6-neg-control-broken-order.log" 2>&1; echo "broken-order EXIT=$? (expect non-zero)"; grep -E 'not ok|have:|want:|Result:|passed|failed' "$LOG/obs6-neg-control-broken-order.log" | head -10
"${PSQL[@]}" -f "$ROOT/scripts/list_pending_original.sql" > /dev/null 2>&1
echo '=== restore check: scoped test green again'
scoped > "$LOG/obs6-restored-scoped.log" 2>&1; echo "restored-scoped EXIT=$?"; grep -E 'Result:|passed|failed|Files=|Tests=' "$LOG/obs6-restored-scoped.log" | tail -4
echo '=== fingerprint after negative controls'
"${PSQL[@]}" -f "$ROOT/scripts/fingerprint_dirty.sql" > "$LOG/obs6-fingerprint-after-controls.txt" 2>&1; cat "$LOG/obs6-fingerprint-after-controls.txt"
echo 'OBS6 DONE'
