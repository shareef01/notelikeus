#!/usr/bin/env bash
# Reusable Phase 4 user-space browser runner (WebKit/mobile-Safari + Edge/mobile-edge + standard).
#
# Usage (from anywhere):
#   P4_BASE_URL=http://127.0.0.1:4197 bash run-p4-browser-matrix.sh accessibility.spec.ts \
#     --project=webkit --project=mobile-safari --project=edge --project=mobile-edge
#
# QA: set P4_BASE_URL to your own preview (e.g. http://127.0.0.1:4173) and P4_REPO_DIR if you run
# against a separate worktree that contains this evidence directory.
set -euo pipefail
REPO="${P4_REPO_DIR:-/home/shareef01/Development/Projects/Active/Notelikeus}"
export PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-/mnt/dev-data/archive/notelikeus-p4-web/browsers}"
export PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS="${PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS:-1}"
export P4_EDGE_BIN="${P4_EDGE_BIN:-/mnt/dev-data/archive/notelikeus-p4-web/edge/edge-root/opt/microsoft/msedge/msedge}"
export P4_REPO_DIR="$REPO"
cd "$REPO/web"
exec npx playwright test \
  --config "$REPO/docs/audits/2026-12-20-phase4/evidence/web/scripts/pw-p4-browsers.config.cjs" \
  "$@"
