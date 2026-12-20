#!/usr/bin/env bash
# Verify the integrated candidate SHA independently: reachability, worktree cleanliness,
# code-vs-docs separation, and record identity evidence.
set -uo pipefail
REPO=/home/shareef01/Development/Projects/Active/Notelikeus
QA=/tmp/notelikeus-phase4-qa
SHA="${1:?usage: verify-candidate.sh <code-sha> [docs-sha]}"
DOCS_SHA="${2:-}"
mkdir -p "$QA/evidence"
OUT="$QA/evidence/candidate-identity-verified.txt"
{
  echo "verified_at=$(date -Is)"
  echo "repo=$REPO"
  echo "branch=$(git -C "$REPO" branch --show-current)"
  echo "code_sha=$(git -C "$REPO" rev-parse --verify "${SHA}^{commit}")"
  echo "code_tree=$(git -C "$REPO" rev-parse "${SHA}^{tree}")"
  echo "main_head=$(git -C "$REPO" rev-parse HEAD)"
  [ -n "$DOCS_SHA" ] && echo "docs_sha=$(git -C "$REPO" rev-parse --verify "${DOCS_SHA}^{commit}")"
  echo "--- git log (baseline .. code) ---"
  git -C "$REPO" log --oneline 6ea1073e.."$SHA"
  echo "--- changed files baseline..code ---"
  git -C "$REPO" diff --stat 6ea1073e "$SHA" | tail -40
  echo "--- docs vs code separation ---"
  echo "non_docs_files ($(git -C "$REPO" diff --name-only 6ea1073e "$SHA" | grep -v '^docs/' | wc -l)):"
  git -C "$REPO" diff --name-only 6ea1073e "$SHA" | grep -v '^docs/'
  echo "docs_in_code_commit ($(git -C "$REPO" diff --name-only 6ea1073e "$SHA" | grep '^docs/' | wc -l)):"
  git -C "$REPO" diff --name-only 6ea1073e "$SHA" | grep '^docs/' || true
  echo "web_tree_at_code=$(git -C "$REPO" rev-parse "${SHA}:web")"
  echo "web_diff_cd94c160_to_code=$(git -C "$REPO" diff cd94c160 "$SHA" -- web/src web/e2e | wc -l) lines"
  echo "--- main worktree status ---"
  git -C "$REPO" status --porcelain
} > "$OUT"
head -30 "$OUT"
