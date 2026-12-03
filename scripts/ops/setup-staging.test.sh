#!/usr/bin/env bash
# Regression cover for setup-staging.sh (NLK-01).
#
# The script used to default to the production Worker name and the production R2 bucket, and accepted
# the production project ref, so a "staging" bootstrap deployed the working tree to production. Each
# refusal below must happen before any network call: npx and curl are replaced with stubs that log.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/setup-staging.sh"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

mkdir -p "$WORK/bin"
for tool in npx curl; do
  printf '#!/usr/bin/env bash\necho "%s $*" >> "%s/calls"\nexit 0\n' "$tool" "$WORK" > "$WORK/bin/$tool"
  chmod +x "$WORK/bin/$tool"
done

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

# Runs the script with a clean, fake environment plus the given overrides. Sets $status and $out.
run_case() {
  rm -f "$WORK/calls"
  out="$(env -i PATH="$WORK/bin:$PATH" HOME="$WORK" \
    SUPABASE_ACCESS_TOKEN=fake CLOUDFLARE_ACCOUNT_ID=fake CLOUDFLARE_API_TOKEN=fake \
    SUPABASE_ANON_KEY=sb_publishable_fake DRY_RUN=1 "$@" bash "$SCRIPT" 2>&1)"
  status=$?
}

calls() { [ -f "$WORK/calls" ] && wc -l < "$WORK/calls" | tr -d ' ' || echo 0; }

run_case SUPABASE_PROJECT_REF=ddxmubeaeeomureolvbu
check "production project ref is refused" 1 "$status"
check "production project ref: no network call" 0 "$(calls)"

run_case SUPABASE_PROJECT_REF=stagingref SUPABASE_URL=https://ddxmubeaeeomureolvbu.supabase.co
check "production URL is refused" 1 "$status"

run_case SUPABASE_PROJECT_REF=stagingref WORKER_NAME=notelikeus-attachments
check "production Worker name is refused" 1 "$status"
check "production Worker name: no network call" 0 "$(calls)"

run_case SUPABASE_PROJECT_REF=stagingref R2_BUCKET=notelikeus-attachments-dev
check "production bucket is refused" 1 "$status"

run_case SUPABASE_PROJECT_REF=stagingref SKIP_CLOUDFLARE=1 R2_BUCKET=notelikeus-attachments-dev
check "bucket is not checked when Cloudflare is skipped" 0 "$status"

run_case SUPABASE_PROJECT_REF=stagingref
check "a separate project with the defaults passes (dry run)" 0 "$status"
case "$out" in
  *notelikeus-attachments-staging*) check "defaults name the staging Worker and bucket" yes yes ;;
  *) check "defaults name the staging Worker and bucket" yes no ;;
esac

if [ "$failures" -ne 0 ]; then
  echo "$failures failure(s)"
  exit 1
fi
