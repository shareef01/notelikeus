#!/usr/bin/env bash
# Start the local attachments Worker (wrangler dev, local R2) for p4qa on port 8796.
set -uo pipefail
REPO=/home/shareef01/Development/Projects/Active/Notelikeus
QA=/tmp/notelikeus-phase4-qa
BULK=/mnt/dev-data/archive/notelikeus-p4qa
WT="$BULK/candidate-worktree"
WQ="$BULK/worker-qa"
WRANGLER="${WRANGLER:-$HOME/.npm/_npx/1bbd4feae803c2bb/node_modules/.bin/wrangler}"
API="$(grep -E '^API_URL=' "$QA/qa-supabase.env" | head -1 | cut -d= -f2- | tr -d '"')"
ANON="$(grep -E '^ANON_KEY=' "$QA/qa-supabase.env" | head -1 | cut -d= -f2- | tr -d '"')"
SVC="$(grep -E '^SERVICE_ROLE_KEY=' "$QA/qa-supabase.env" | head -1 | cut -d= -f2- | tr -d '"')"
[ -n "$ANON" ] && [ -n "$SVC" ] || { echo "missing keys in qa-supabase.env"; exit 1; }
[ -x "$WRANGLER" ] || { echo "wrangler missing at $WRANGLER"; exit 1; }
rm -rf "$WQ"; mkdir -p "$WQ" "$QA/logs"
git -C "$WT" archive HEAD workers/attachments | tar -x -C "$WQ" --strip-components=2
ln -sfn "$REPO/workers/attachments/node_modules" "$WQ/node_modules"
[ -f "$WQ/wrangler.toml" ] || cp "$WQ/wrangler.toml.example" "$WQ/wrangler.toml"
python3 - "$WQ/wrangler.toml" "$API" <<'PY'
import sys,re
p,api=sys.argv[1],sys.argv[2]
s=open(p).read()
s=re.sub(r'SUPABASE_URL = "[^"]*"', f'SUPABASE_URL = "{api}"', s)
open(p,'w').write(s)
PY
printf 'SUPABASE_ANON_KEY="%s"\nSUPABASE_SERVICE_ROLE_KEY="%s"\n' "$ANON" "$SVC" > "$WQ/.dev.vars"
chmod 600 "$WQ/.dev.vars"
rm -rf "$WQ/.wrangler"
cd "$WQ"
nohup "$WRANGLER" dev --ip 0.0.0.0 --port 8796 --test-scheduled > "$QA/logs/wrangler-dev.log" 2>&1 &
echo $! > "$QA/wrangler-dev.pid"
for i in $(seq 1 50); do
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 1 http://127.0.0.1:8796/v1/account 2>/dev/null || true)"
  [ "$code" = "405" ] && break
  sleep 0.5
done
echo "worker_code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 http://127.0.0.1:8796/v1/account 2>/dev/null || true)"
grep -E 'wrangler 4|Ready on|SUPABASE_URL|ATTACHMENTS_BUCKET' "$QA/logs/wrangler-dev.log" | head -8
