#!/usr/bin/env bash
# Create a clean detached git worktree of the integrated candidate commit under /mnt/dev-data.
# Every build/check for Phase 3 qualification runs from this committed tree only (no working-tree
# edits from implementers, no stale artifacts).
#
# Usage: prepare-candidate-worktree.sh <sha>
set -euo pipefail
REPO=/home/shareef01/Development/Projects/Active/Notelikeus
BULK=/mnt/dev-data/archive/notelikeus-p4qa
QA=/tmp/notelikeus-phase4-qa
WT="$BULK/candidate-worktree"
RAW="${1:?usage: prepare-candidate-worktree.sh <sha>}"
SHA="$(git -C "$REPO" rev-parse --verify "${RAW}^{commit}")"
TREE="$(git -C "$REPO" rev-parse "${SHA}^{tree}")"
mkdir -p "$QA/logs" "$BULK/apk"

# Drop any old candidate worktree; never touch the main working tree.
git -C "$REPO" worktree remove --force "$WT" >/dev/null 2>&1 || true
rm -rf "$WT"
git -C "$REPO" worktree prune >/dev/null 2>&1 || true
git -C "$REPO" worktree add --detach "$WT" "$SHA" > "$QA/logs/candidate-worktree-add.log" 2>&1
git -C "$REPO" worktree list > "$QA/logs/candidate-worktree-list.log" 2>&1

# Share installed dependencies (not product source) from the main checkout.
ln -sfn "$REPO/web/node_modules" "$WT/web/node_modules"
ln -sfn "$REPO/workers/attachments/node_modules" "$WT/workers/attachments/node_modules"

ACTUAL="$(git -C "$WT" rev-parse HEAD)"
ACTUAL_TREE="$(git -C "$WT" rev-parse 'HEAD^{tree}')"
DIRTY="$(git -C "$WT" status --porcelain | grep -v '^?? workers/attachments/node_modules$' || true)"
[ "$ACTUAL" = "$SHA" ] || { echo "worktree HEAD mismatch: $ACTUAL != $SHA"; exit 1; }
[ "$ACTUAL_TREE" = "$TREE" ] || { echo "worktree tree mismatch: $ACTUAL_TREE != $TREE"; exit 1; }
if [ -n "$DIRTY" ]; then echo "worktree not clean after setup:"; echo "$DIRTY"; exit 1; fi
# Only the dependency symlink is untracked (gitignored directory pattern does not match a symlink).
UNTRACKED="$(git -C "$WT" status --porcelain | grep '^??' | grep -v '^?? workers/attachments/node_modules$' || true)"
[ -z "$UNTRACKED" ] || { echo "unexpected untracked files:"; echo "$UNTRACKED"; exit 1; }

{
  echo "candidate_sha=$SHA"
  echo "candidate_tree=$TREE"
  echo "worktree=$WT"
  echo "prepared_at=$(date -Is)"
  echo "worktree_status=clean (source; node_modules symlink excluded)"
  echo "branch_main_head=$(git -C "$REPO" rev-parse HEAD)"
  echo "branch_main_status=$(git -C "$REPO" status --porcelain | tr '\n' ';')"
} | tee "$QA/evidence/candidate-identity.txt"
