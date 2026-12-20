#!/usr/bin/env bash
set -uo pipefail
WWT=/mnt/dev-data/archive/notelikeus-p4qa/candidate-worktree
QA=/tmp/notelikeus-phase4-qa
O="$QA/logs/static-final"; mkdir -p "$O"
cd "$WWT/web"
echo "=== web static gate on candidate $(git -C "$WWT" rev-parse HEAD) $(date -Is) ==="
npm run lint > "$O/lint.log" 2>&1; echo "lint exit=$?"
npm run typecheck > "$O/typecheck.log" 2>&1; echo "typecheck exit=$?"
npm test > "$O/unit.log" 2>&1; echo "unit exit=$?"
npm run test:audit-ui > "$O/audit-ui.log" 2>&1; echo "audit-ui exit=$?"
VITE_SUPABASE_URL=https://placeholder.supabase.co VITE_SUPABASE_ANON_KEY=eyJhbGciOiJIUzI1NiJ9.payload.signature npm run build > "$O/prod-build.log" 2>&1; echo "prod-build exit=$?"
npm run verify:pages > "$O/verify-pages.log" 2>&1; echo "verify-pages exit=$?"
if [ -f scripts/bundleSecrets.test.mjs ]; then node --test scripts/bundleSecrets.test.mjs > "$O/bundle-secrets.log" 2>&1; echo "bundle-secrets exit=$?"; else echo "bundle-secrets missing exit=2"; fi
if [ -f "$WWT/cloudflare/scripts/verify-headers-parity.mjs" ]; then node "$WWT/cloudflare/scripts/verify-headers-parity.mjs" > "$O/headers-parity.log" 2>&1; echo "headers-parity exit=$?"; else echo "headers-parity missing exit=2"; fi
echo "STATIC_DONE $(date -Is)"
