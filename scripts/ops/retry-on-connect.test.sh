#!/usr/bin/env bash
# Regression cover for retry-on-connect.sh.
#
# The first version of that script read $? after `fi`, where it is the status of the
# `if` compound -- 0 when no branch ran -- so every failure exited 0 and a failed
# migration would have been reported as a successful deploy. Case 2 and case 3 are
# there to keep that from coming back.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RETRY="$HERE/retry-on-connect.sh"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

failures=0
check() {
  local name="$1" expected="$2" actual="$3"
  if [ "$expected" = "$actual" ]; then
    echo "ok   - $name"
  else
    echo "FAIL - $name (expected $expected, got $actual)"
    failures=$((failures + 1))
  fi
}

cat > "$WORK/sql-error.sh" <<'X'
echo 'ERROR: relation "notes" already exists (SQLSTATE 42P07)' >&2
exit 1
X

cat > "$WORK/connect-error.sh" <<'X'
echo 'failed to connect to postgres: server error (FATAL: password authentication failed for user "postgres" (SQLSTATE 28P01))' >&2
exit 1
X

cat > "$WORK/flaky.sh" <<'X'
n=$(cat "$COUNTER" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$COUNTER"
if [ "$n" -lt 2 ]; then
  echo 'failed to connect to postgres: SQLSTATE 28P01' >&2
  exit 1
fi
echo "migrations applied"
X

cat > "$WORK/api-502.sh" <<'X'
n=$(cat "$COUNTER2" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$COUNTER2"
if [ "$n" -lt 2 ]; then
  echo 'Unexpected error retrieving remote project status: {"status":502,"error_name":"origin_bad_gateway"}' >&2
  exit 1
fi
echo "Local | Remote"
X

cat > "$WORK/apt-403.sh" <<'X'
n=$(cat "$COUNTER3" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$COUNTER3"
if [ "$n" -lt 2 ]; then
  echo 'E: Failed to fetch https://packages.microsoft.com/x/InRelease  403  Forbidden' >&2
  exit 100
fi
echo installed
X

cat > "$WORK/exit-three.sh" <<'X'
echo 'ERROR: something else entirely' >&2
exit 3
X

RETRY_BASE_DELAY=1 bash "$RETRY" echo ok >/dev/null 2>&1
check "a command that succeeds exits 0" 0 $?

RETRY_BASE_DELAY=1 bash "$RETRY" bash "$WORK/sql-error.sh" >/dev/null 2>&1
check "a SQL error fails instead of being swallowed" 1 $?

start=$SECONDS
RETRY_MAX_ATTEMPTS=3 RETRY_BASE_DELAY=1 bash "$RETRY" bash "$WORK/connect-error.sh" >/dev/null 2>&1
code=$?
check "a persistent connection failure fails" 1 "$code"
[ $((SECONDS - start)) -ge 2 ] && echo "ok   - it retried before giving up" || {
  echo "FAIL - it gave up without retrying"; failures=$((failures + 1)); }

export COUNTER="$WORK/counter"
RETRY_MAX_ATTEMPTS=4 RETRY_BASE_DELAY=1 bash "$RETRY" bash "$WORK/flaky.sh" >/dev/null 2>&1
check "a transient connection failure recovers" 0 $?
check "it recovered on the second attempt" 2 "$(cat "$COUNTER")"

export COUNTER2="$WORK/counter2" COUNTER3="$WORK/counter3"
RETRY_BASE_DELAY=1 bash "$RETRY" bash "$WORK/api-502.sh" >/dev/null 2>&1
check "a 502 from the management API is retried" 0 $?
check "it recovered on the second attempt (502)" 2 "$(cat "$COUNTER2")"

RETRY_BASE_DELAY=1 bash "$RETRY" bash "$WORK/apt-403.sh" >/dev/null 2>&1
check "an apt 403 is not retried unless the caller opts in" 100 $?
rm -f "$COUNTER3"
RETRY_BASE_DELAY=1 RETRY_EXTRA_PATTERNS='Temporary failure|E: Failed to fetch' bash "$RETRY" bash "$WORK/apt-403.sh" >/dev/null 2>&1
check "an opted-in apt failure is retried" 0 $?

cat > "$WORK/hang.sh" <<'X'
n=$(cat "$COUNTER4" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$COUNTER4"
[ "$n" -lt 2 ] && sleep 5
echo done
X
export COUNTER4="$WORK/counter4"
RETRY_BASE_DELAY=1 bash "$RETRY" timeout 1 bash "$WORK/hang.sh" >/dev/null 2>&1
check "a timeout is not retried unless the caller opts in" 124 $?
rm -f "$COUNTER4"
RETRY_BASE_DELAY=1 RETRY_ON_TIMEOUT=1 bash "$RETRY" timeout 1 bash "$WORK/hang.sh" >/dev/null 2>&1
check "an opted-in timeout is retried" 0 $?

# `timeout` must take the hung command's children with it, or a half-finished install keeps
# holding apt/dpkg locks while the next attempt starts.
cat > "$WORK/spawner.sh" <<'X'
sleep 30 &
echo $! > "$CHILD_PID"
wait
X
export CHILD_PID="$WORK/child.pid"
RETRY_MAX_ATTEMPTS=1 bash "$RETRY" timeout --kill-after=2 1 bash "$WORK/spawner.sh" >/dev/null 2>&1
sleep 0.5
if kill -0 "$(cat "$CHILD_PID")" 2>/dev/null; then
  echo "FAIL - a timed-out command's child process survived"; kill "$(cat "$CHILD_PID")" 2>/dev/null; failures=$((failures + 1))
else
  echo "ok   - a timeout takes the command's children with it"
fi

RETRY_BASE_DELAY=1 bash "$RETRY" bash "$WORK/exit-three.sh" >/dev/null 2>&1
check "the command's own exit code survives" 3 $?

if [ "$failures" -ne 0 ]; then
  echo "$failures check(s) failed."
  exit 1
fi
echo "All checks passed."
