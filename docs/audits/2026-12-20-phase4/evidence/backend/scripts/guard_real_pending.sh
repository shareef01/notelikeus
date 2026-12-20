#!/usr/bin/env bash
# Rehearse scripts/ops/require-migrations-applied.sh against the REAL pending state of the p4bt
# old DB: pending = 20261220010000,20261220020000 (20261220000000 is already applied in the
# 45-migration old baseline).
set -uo pipefail
REPO=/home/shareef01/Development/Projects/Active/Notelikeus
WORKDIR=${WORKDIR:-/mnt/dev-data/archive/notelikeus-p4bt/workdir}
OUT=${1:-/mnt/dev-data/archive/notelikeus-p4bt/evidence/guard-rehearsal-real.txt}
cd "$REPO"
listing_file="$(mktemp)"; synthetic_file="$(mktemp)"; trap 'rm -f "$listing_file" "$synthetic_file"' EXIT
supabase migration list --workdir "$WORKDIR" 2>/dev/null > "$listing_file"
pending="$(awk -F'|' '{ gsub(/[`[:space:]]/, "", $1); gsub(/[`[:space:]]/, "", $2); if ($1 ~ /^[0-9]{14}$/ && $2 == "") printf "%s ", $1 }' "$listing_file" | sed 's/ *$//')"
expected_pending="20261220010000 20261220020000"
failures=0
{
  echo "=== Worker-first migration guard rehearsal (REAL pending state)"
  echo "workdir=$WORKDIR"
  echo "MODE=old DB 45 migrations (through 20261220000000); pending=[$pending]; expected=[$expected_pending]"
  echo "migration-list snapshot:"
  sed 's/^/  /' "$listing_file"
  echo
  if [[ "$pending" != "$expected_pending" ]]; then echo "FAIL: pending set mismatch"; failures=$((failures+1)); else echo "ok: real pending set matches expected pair (20261220010000 20261220020000)"; fi
  echo
  run_case() {
    local name="$1" expect="$2" listing="$3"; shift 3
    local out code
    out="$(bash scripts/ops/require-migrations-applied.sh "$@" < "$listing" 2>&1)"; code=$?
    if [[ "$expect" == "pass" && $code -eq 0 ]] || [[ "$expect" == "fail" && $code -ne 0 ]]; then
      echo "ok: $name (exit $code, expected $expect)"; echo "    $(printf '%s' "$out" | tail -n 2 | tr '\n' ' ' | cut -c1-260)"
    else
      echo "FAIL: $name (exit $code, expected $expect)"; echo "    $(printf '%s' "$out" | tr '\n' ' ' | cut -c1-400)"; failures=$((failures+1))
    fi
  }
  run_case "normal deploy with 2 pending migrations fails (denial)" fail "$listing_file"
  run_case "exact pending pair accepted with --allow (Worker-first positive)" pass "$listing_file" --allow 20261220010000,20261220020000
  run_case "--allow= exact pending pair accepted" pass "$listing_file" --allow=20261220010000,20261220020000
  run_case "backticked/spaced exact pair accepted" pass "$listing_file" --allow '`20261220010000`, `20261220020000`'
  run_case "missing second pending version rejected" fail "$listing_file" --allow 20261220010000
  run_case "missing first pending version rejected" fail "$listing_file" --allow 20261220020000
  run_case "extra already-applied 20261220000000 rejected (not pending)" fail "$listing_file" --allow 20261220000000,20261220010000,20261220020000
  run_case "full three-version allowlist set flagged as not pending" fail "$listing_file" --allow 20261220000000,20261220010000,20261220020000
  run_case "non-compatible extra version rejected" fail "$listing_file" --allow 20261220010000,20261220020000,20261220030000
  run_case "empty --allow list rejected" fail "$listing_file" --allow ''
  run_case "malformed version rejected" fail "$listing_file" --allow 2026122001000
  run_case "duplicate allowed version rejected" fail "$listing_file" --allow 20261220010000,20261220010000,20261220020000
  run_case "unknown argument rejected" fail "$listing_file" --bogus
  # Synthetic: add a non-compatible pending migration; even an exact --allow must be rejected.
  { cat "$listing_file"; echo '   `20261220030000` | ` `              | `2026-12-20 03:00:00`'; } > "$synthetic_file"
  run_case "synthetic non-compatible pending migration rejected despite exact --allow" fail "$synthetic_file" --allow 20261220010000,20261220020000,20261220030000
  echo
  echo "Guard rehearsal (real pending): $failures failure(s)"
} | tee "$OUT"
exit "${failures}"
