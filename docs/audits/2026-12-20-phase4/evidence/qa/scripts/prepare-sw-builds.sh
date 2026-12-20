#!/usr/bin/env bash
# Build two real e2e bundles of the same commit for the service-worker update test.
# Build A: index.html has <meta name="qa2-build" content="a">.
# Build B: identical source, same meta with content="b". Nothing else differs, so the only
# behavioural difference is the build identity / precache hashes / sw.js.
#
# Usage: prepare-sw-builds.sh <ref>
# Env:   QA_ANON_KEY (required; read from /tmp/notelikeus-phase4-qa/qa-supabase.env if unset)
set -euo pipefail
QA=/tmp/notelikeus-phase4-qa
REPO=/home/shareef01/Development/Projects/Active/Notelikeus
OUT=/mnt/dev-data/archive/notelikeus-p4qa/sw-builds
REF="${1:?usage: prepare-sw-builds.sh <ref>}"
if [ -z "${QA_ANON_KEY:-}" ]; then
  QA_ANON_KEY="$(grep -E '^ANON_KEY=' "$QA/qa-supabase.env" | head -1 | cut -d= -f2- | tr -d '"')"
fi
rm -rf "$OUT"
mkdir -p "$OUT" "$QA/logs"

for b in a b; do
  mkdir -p "$OUT/web-$b"
  # Clean committed tree at REF (never the in-progress working tree).
  git -C "$REPO" archive "$REF" web | tar -x -C "$OUT/web-$b" --strip-components=1
  ln -s "$REPO/web/node_modules" "$OUT/web-$b/node_modules"
  if [ ! -f "$OUT/web-$b/.env.e2e" ]; then cp "$REPO/web/.env.e2e" "$OUT/web-$b/.env.e2e"; fi
  python3 - "$OUT/web-$b/index.html" "$b" <<'PY'
import sys
path, build = sys.argv[1], sys.argv[2]
s = open(path).read()
assert '</head>' in s
s = s.replace('</head>', f'    <meta name="qa2-build" content="{build}" />\n  </head>', 1)
open(path, 'w').write(s)
PY
  echo "building $b from $REF ($(git -C "$REPO" rev-parse "$REF"))"
  (cd "$OUT/web-$b" && VITE_E2E=1 VITE_SUPABASE_URL=http://127.0.0.1:62326 VITE_SUPABASE_ANON_KEY="$QA_ANON_KEY" VITE_ATTACHMENTS_WORKER_URL=http://127.0.0.1:8796 npx vite build --mode e2e --outDir "$OUT/dist-$b" --emptyOutDir) > "$QA/logs/sw-build-$b.log" 2>&1
  grep -q 'qa2-build' "$OUT/dist-$b/index.html" || { echo "marker missing in $b build"; exit 1; }
done
ln -sfn dist-a "$OUT/current"
echo "built A and B at $REF; current -> $(readlink "$OUT/current")"
sha256sum "$OUT/dist-a/sw.js" "$OUT/dist-b/sw.js" "$OUT/dist-a/index.html" "$OUT/dist-b/index.html"
