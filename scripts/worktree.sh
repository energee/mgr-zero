#!/usr/bin/env bash
# scripts/worktree.sh — create a worktree that can actually run: branch under
# the main checkout's .agents/worktrees/, wherever this is run from; env files
# symlinked to the main checkout (gitignored, so they never come with the
# checkout); deps installed (Turbopack rejects a node_modules symlink, so each
# worktree owns its own).
#
#   scripts/worktree.sh <branch> [base]
set -euo pipefail

branch=${1:?usage: scripts/worktree.sh <branch> [base]}
base=${2:-HEAD}
# The main checkout, not the worktree this runs from: scripts/land-pr.sh looks
# for the new worktree there, and a nested one is never found.
root=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
dir="$root/.agents/worktrees/${branch//\//-}"

# No -C: a default base of HEAD is the caller's HEAD.
git worktree add "$dir" -b "$branch" "$base"
for f in .env.local .env.test.local; do
  [ -e "$root/$f" ] && ln -sfn "$root/$f" "$dir/$f"
done
(cd "$dir" && bun install --frozen-lockfile)

echo "ready: $dir ($branch)"
