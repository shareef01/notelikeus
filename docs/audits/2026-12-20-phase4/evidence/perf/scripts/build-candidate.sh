#!/usr/bin/env bash
# Build the Phase 4 final web candidate from a committed SHA via git archive.
# Usage: build-candidate.sh <sha>
set -euo pipefail
REPO=/home/shareef01/Development/Projects/Active/Notelikeus
BULK=/mnt/dev-data/archive/notelikeus-p4perf
PERF=/tmp/notelikeus-phase4-perf
SHA="$(git -C "$REPO" rev-parse --verify "${1:?usage: build-candidate.sh <sha>}^{commit}")"
TREE="$(git -C "$REPO" rev-parse "${SHA}^{tree}")"
SHORT="${SHA:0:8}"
ANON='eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0'
rm -rf "$BULK/final-src"; mkdir -p "$BULK/final-src"
git -C "$REPO" archive "$SHA" web | tar -x -C "$BULK/final-src"
echo "candidate_sha=$SHA candidate_tree=$TREE extracted_at=$(date -Is)"
# Dependencies: reuse the fresh baseline `npm ci` node_modules only if package.json/lock are unchanged.
if git -C "$REPO" diff --quiet 0ad1445e "$SHA" -- web/package.json web/package-lock.json; then
  echo "package.json/package-lock.json unchanged vs 0ad1445e -> copying fresh baseline node_modules"
  cp -a "$BULK/baseline-src/web/node_modules" "$BULK/final-src/web/node_modules"
else
  echo "dependencies changed -> npm ci"
  (cd "$BULK/final-src/web" && npm ci --prefer-offline --no-audit --no-fund) > "$PERF/logs/final-npm-ci.log" 2>&1
fi
cd "$BULK/final-src/web"
{
  echo "=== candidate e2e build $SHA ($(date -Is)) ==="
  echo "config: VITE_E2E=1 VITE_SUPABASE_URL=http://127.0.0.1:56326 VITE_SUPABASE_ANON_KEY=<local-demo-anon> VITE_ATTACHMENTS_WORKER_URL=http://127.0.0.1:8788"
  env VITE_E2E=1 VITE_SUPABASE_URL=http://127.0.0.1:56326 VITE_SUPABASE_ANON_KEY="$ANON" VITE_ATTACHMENTS_WORKER_URL=http://127.0.0.1:8788 npx vite build --mode e2e --outDir "$BULK/final-dist" --emptyOutDir
  echo "e2e_build_exit=$?"
} > "$PERF/logs/final-build-e2e.log" 2>&1
{
  echo "=== candidate prod build $SHA ($(date -Is)) ==="
  echo "config: VITE_SUPABASE_URL=http://127.0.0.1:56326 VITE_SUPABASE_ANON_KEY=<local-demo-anon> VITE_ATTACHMENTS_WORKER_URL=http://127.0.0.1:8788"
  env VITE_SUPABASE_URL=http://127.0.0.1:56326 VITE_SUPABASE_ANON_KEY="$ANON" VITE_ATTACHMENTS_WORKER_URL=http://127.0.0.1:8788 npx vite build --outDir "$BULK/final-dist-prod" --emptyOutDir
  echo "prod_build_exit=$?"
} > "$PERF/logs/final-build-prod.log" 2>&1
sha256sum "$BULK/final-dist/index.html" "$BULK/final-dist/sw.js" "$BULK/final-dist-prod/index.html" "$BULK/final-dist-prod/sw.js" | tee "$PERF/logs/final-hashes.txt"
for d in final-dist final-dist-prod; do
  for n in 56326 8788 54326 8787; do echo "$d occurrences($n)=$(grep -roh "$n" "$BULK/$d" 2>/dev/null | wc -l)"; done
  echo "$d prod_host=$(grep -roh 'ddxmubeaeeomureolvbu' "$BULK/$d" 2>/dev/null | wc -l) pages_dev=$(grep -roh 'notelikeus-dev.pages.dev' "$BULK/$d" 2>/dev/null | wc -l)"
done | tee "$PERF/logs/final-targets.txt"
