#!/usr/bin/env bash
# Rehearse the Worker-first migration guard (scripts/ops/require-migrations-applied.sh) against the
# real local migration list state. MODE=both (pending 20261220010000,20261220020000),
# MODE=db02 (pending 20261220010000), or MODE=all (synthetic listing with all three allowed).
set -uo pipefail
REPO=/home/shareef01/Development/Projects/Active/Notelikeus
WORKDIR=${WORKDIR:-/mnt/dev-data/archive/notelikeus-p4bt/workdir}
MODE=${1:-both}
OUT=${2:-/mnt/dev-data/archive/notelikeus-p4bt/evidence/guard-rehearsal-$MODE.txt}
cd "$REPO"
listing_file="$(mktemp)"
trap 'rm -f "$listing_file"' EXIT

if [[ "$MODE" == "all" ]]; then
  cat > "$listing_file" <<'LIST'
   Local          | Remote         | Time
   `20261215000000` | `20261215000000` | `2026-12-15 00:00:00`
   `20261220000000` |                | `2026-12-20 00:00:00`
   `20261220010000` |                | `2026-12-20 01:00:00`
   `20261220020000` |                | `2026-12-20 02:00:00`
LIST
else
  supabase migration list --workdir "$WORKDIR" > "$listing_file" 2>/dev/null
fi

pending="$(awk -F'|' '
  { gsub(/[`[:space:]]/, "", $1); gsub(/[`[:space:]]/, "", $2);
    if ($1 ~ /^[0-9]{14}$/ && $2 == "") printf "%s ", $1 }
' "$listing_file" | sed 's/ *$//')"
case "$MODE" in
  both) expected_pending="20261220010000 20261220020000" ;;
  db02) expected_pending="20261220010000" ;;
  all)  expected_pending="20261220000000 20261220010000 20261220020000" ;;
  *) echo "unknown MODE $MODE"; exit 2 ;;
esac

failures=0
{
  echo "=== Worker-first migration guard rehearsal (mode=$MODE)"
  echo "workdir=$WORKDIR"
  echo "pending=[$pending] expected=[$expected_pending]"
  if [[ "$pending" != "$expected_pending" ]]; then
    echo "FAIL: pending set does not match MODE expectation"
    failures=$((failures + 1))
  else
    echo "ok: pending set matches MODE expectation"
  fi
  echo

  run_case() {
    local name="$1" expect="$2"; shift 2
    local out code
    out="$(bash scripts/ops/require-migrations-applied.sh "$@" < "$listing_file" 2>&1)"
    code=$?
    if [[ "$expect" == "pass" && $code -eq 0 ]] || [[ "$expect" == "fail" && $code -ne 0 ]]; then
      echo "ok: $name (exit $code, expected $expect)"
      echo "    $(printf '%s' "$out" | tail -n 2 | tr '\n' ' ' | cut -c1-240)"
    else
      echo "FAIL: $name (exit $code, expected $expect)"
      echo "    $(printf '%s' "$out" | tr '\n' ' ' | cut -c1-400)"
      failures=$((failures + 1))
    fi
  }

  # Without --allow, any pending migration must fail a normal deploy.
  run_case "normal deploy with pending migrations fails" fail

  case "$MODE" in
    both)
      run_case "exact pending pair accepted with --allow" pass --allow 20261220010000,20261220020000
      run_case "backticked/spaced exact pair accepted" pass --allow '`20261220010000`, `20261220020000`'
      run_case "--allow= exact pair accepted" pass --allow=20261220010000,20261220020000
      run_case "missing second pending version rejected" fail --allow 20261220010000
      run_case "extra non-pending allowed version rejected" fail --allow 20261220010000,20261220020000,20261220000000
      run_case "only DB-01 version (not pending) rejected" fail --allow 20261220000000
      run_case "non-compatible migration rejected" fail --allow 20261220010000,20261220020000,20261220030000
      run_case "empty --allow list rejected" fail --allow ''
      run_case "malformed version rejected" fail --allow 2026122001000
      run_case "duplicate allowed version rejected" fail --allow 20261220010000,20261220010000
      ;;
    db02)
      run_case "single pending DB-02 version accepted with --allow" pass --allow 20261220010000
      run_case "only DB-01 version rejected" fail --allow 20261220000000
      run_case "extra DB-04 version rejected" fail --allow 20261220010000,20261220020000
      run_case "non-compatible version rejected" fail --allow 20261220010000,20261220030000
      run_case "empty --allow list rejected" fail --allow ''
      run_case "malformed version rejected" fail --allow 2026122001000
      ;;
    all)
      run_case "all three allowlisted pending versions accepted" pass --allow 20261220000000,20261220010000,20261220020000
      run_case "subset of allowlisted pending versions rejected" fail --allow 20261220000000,20261220010000
      run_case "extra non-pending version rejected" fail --allow 20261220000000,20261220010000,20261220020000,20261220030000
      run_case "non-compatible version among pending rejected" fail --allow 20261220000000,20261220010000,20261220020000,20261220030000
      ;;
  esac
  echo
  echo "Guard rehearsal ($MODE): $failures failure(s)"
} | tee "$OUT"
exit "${failures}"
