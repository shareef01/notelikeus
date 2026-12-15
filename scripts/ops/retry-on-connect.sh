#!/usr/bin/env bash
# Run a Supabase CLI command, retrying only when it fails to reach the database.
#
# Supavisor caches credentials per pooler node, so for a window after a database
# password reset one node can still reject the new password while another accepts it.
# That surfaces as `FATAL: password authentication failed` on a credential that is
# demonstrably correct -- we have watched the same command succeed and then fail three
# minutes later inside a single workflow run.
#
# Only connection and authentication failures are retried. A SQL error from a migration
# is a real failure and must surface on the first attempt, because retrying it would
# just fail again more slowly and bury the error.
#
# Also retried: the Supabase management API answering a 5xx through its CDN ("Unexpected error
# retrieving remote project status ... Error 502"). The CLI reads that status before it does
# anything else, so nothing has run yet and trying again cannot repeat a side effect. It cost a
# release run (desktop-rust 49615281762) its migration gate on a transient 502.
#
# RETRY_EXTRA_PATTERNS ("a|b", plain substrings) adds more transient shapes for a caller that
# wraps something other than the Supabase CLI, e.g. an apt mirror answering 403.
#
# RETRY_ON_TIMEOUT=1 also retries exit status 124, what `timeout N <command>` returns when it kills
# a hung command. The Ubuntu mirror once crawled through a Playwright `--with-deps` install for 29
# minutes (Web CI run 49575482783, webkit 1/2) and the 35-minute job limit ended the shard; the
# same step takes about 30 seconds normally, so a short timeout and a fresh attempt is the fix.
#
# Usage: retry-on-connect.sh npx supabase db push
set -uo pipefail

MAX_ATTEMPTS="${RETRY_MAX_ATTEMPTS:-4}"
BASE_DELAY="${RETRY_BASE_DELAY:-15}"

attempt=1
while :; do
  # `status` must be read inside the else branch: after `fi`, $? is the status of the
  # `if` compound itself, which is 0 when no branch ran -- that would report a failed
  # migration as a successful deploy.
  if output="$("$@" 2>&1)"; then
    printf '%s\n' "$output"
    exit 0
  else
    status=$?
  fi
  printf '%s\n' "$output"

  transient=0
  case "$output" in
    *'failed to connect to postgres'*|*'SQLSTATE 28P01'*|*'connection refused'*|*'i/o timeout'*|*'Unexpected error retrieving remote project status'*)
      transient=1
      ;;
  esac
  if [ "$transient" -eq 0 ] && [ "${RETRY_ON_TIMEOUT:-0}" = 1 ] && [ "$status" -eq 124 ]; then
    transient=1
  fi
  if [ "$transient" -eq 0 ] && [ -n "${RETRY_EXTRA_PATTERNS:-}" ]; then
    IFS='|' read -r -a extra <<< "$RETRY_EXTRA_PATTERNS"
    for pattern in "${extra[@]}"; do
      if [ -n "$pattern" ] && [[ "$output" == *"$pattern"* ]]; then transient=1; break; fi
    done
  fi
  if [ "$transient" -eq 0 ]; then
    # Not a transient failure. Surface it now.
    exit "$status"
  fi

  if [ "$attempt" -ge "$MAX_ATTEMPTS" ]; then
    echo "Still failing after ${MAX_ATTEMPTS} attempts. Giving up."
    exit "$status"
  fi

  delay=$((BASE_DELAY * attempt))
  echo "Transient failure (unreachable database, stale pooler credential, or a 5xx from an"
  echo "upstream service), so retrying in ${delay}s (attempt $((attempt + 1))/${MAX_ATTEMPTS})."
  sleep "$delay"
  attempt=$((attempt + 1))
done
