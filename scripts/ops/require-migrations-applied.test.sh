#!/usr/bin/env bash
# Tests for require-migrations-applied.sh. Run: bash scripts/ops/require-migrations-applied.test.sh
set -uo pipefail
script="$(dirname "$0")/require-migrations-applied.sh"
failures=0

expect() {
  local name="$1" want="$2" input="$3"
  printf '%s' "$input" | bash "$script" >/dev/null 2>&1
  local got=$?
  if [[ "$want" == "pass" && "$got" -ne 0 ]] || [[ "$want" == "fail" && "$got" -eq 0 ]]; then
    echo "FAIL: $name (exit $got)"
    failures=$((failures + 1))
  else
    echo "ok: $name"
  fi
}

expect_args() {
  local name="$1" want="$2" input="$3"
  shift 3
  printf '%s' "$input" | bash "$script" "$@" >/dev/null 2>&1
  local got=$?
  if [[ "$want" == "pass" && "$got" -ne 0 ]] || [[ "$want" == "fail" && "$got" -eq 0 ]]; then
    echo "FAIL: $name (exit $got)"
    failures=$((failures + 1))
  else
    echo "ok: $name"
  fi
}

header=$'   Local          | Remote         | Time (UTC)\n  ----------------|----------------|---------------------\n'
expect "every migration applied" pass "${header}   20250902000000 | 20250902000000 | 2025-09-02 00:00:00
   20261015000000 | 20261015000000 | 2026-10-15 00:00:00
"
expect "a local migration not applied" fail "${header}   20250902000000 | 20250902000000 | 2025-09-02 00:00:00
   20261015000000 |                | 2026-10-15 00:00:00
"
expect "a remote-only migration is not this check's concern" pass "${header}                  | 20240101000000 | 2024-01-01 00:00:00
   20250902000000 | 20250902000000 | 2025-09-02 00:00:00
"
expect "versions in backticks (Supabase CLI 2.120)" pass "${header}   \`20250902000000\` | \`20250902000000\` | \`2025-09-02 00:00:00\`
   \`20261015000000\` | \`20261015000000\` | \`2026-10-15 00:00:00\`
"
expect "a backticked migration not applied" fail "${header}   \`20250902000000\` | \`20250902000000\` | \`2025-09-02 00:00:00\`
   \`20261015000000\` |                  | \`2026-10-15 00:00:00\`
"
expect "an unreadable listing" fail "Connecting to remote database...
"
expect "an empty listing" fail ""

# ---------------------------------------------------------------------------------------------
# --allow: the exact Worker-first acknowledgement. Without it, behavior is unchanged above.
# ---------------------------------------------------------------------------------------------
pending_one="${header}   20250902000000 | 20250902000000 | 2025-09-02 00:00:00
   20261220010000 |                | 2026-12-20 00:00:00
"
pending_two="${header}   20250902000000 | 20250902000000 | 2025-09-02 00:00:00
   20261220010000 |                | 2026-12-20 00:00:00
   20261220020000 |                | 2026-12-20 00:00:00
"
all_applied="${header}   20250902000000 | 20250902000000 | 2025-09-02 00:00:00
   20261220010000 | 20261220010000 | 2026-12-20 00:00:00
"

expect_args "--allow naming the exact pending migration" pass "$pending_one" --allow 20261220010000
expect_args "--allow naming both exact pending migrations" pass "$pending_two" --allow 20261220010000,20261220020000
expect_args "--allow with spaces and backticks is normalised" pass "$pending_two" --allow '`20261220010000`, `20261220020000`'
expect_args "--allow= form works" pass "$pending_one" --allow=20261220010000
expect_args "--allow missing a pending migration" fail "$pending_two" --allow 20261220010000
expect_args "--allow naming a migration that is not pending" fail "$pending_one" --allow 20261220010000,20261220020000
expect_args "--allow when nothing is pending" fail "$all_applied" --allow 20261220010000
expect_args "--allow with a malformed version" fail "$pending_one" --allow 2026122001000
expect_args "--allow with an empty list" fail "$pending_one" --allow ''
expect_args "--allow with a duplicate version" fail "$pending_one" --allow 20261220010000,20261220010000
expect_args "--allow with an unknown argument" fail "$pending_one" --allow-me 20261220010000
expect_args "--allow cannot acknowledge a non-Worker-first migration" fail "$(printf '%s\n' \
   '   `20261220010000` |                | `2026-12-20 00:00:00`' \
   '   `20261220030000` |                | `2026-12-20 00:00:00`')" --allow 20261220010000,20261220030000

[[ "$failures" -eq 0 ]] || exit 1
