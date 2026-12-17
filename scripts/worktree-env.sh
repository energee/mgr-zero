#!/usr/bin/env bash
# Called in the new checkout by worktree.sh or as a Git post-checkout hook.
set -euo pipefail
root=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
if [ "$#" -gt 0 ]; then
  # Git supplies a null previous HEAD only on initial checkout. Don't link a
  # developer's environment into arbitrary clones or a hosted configuration.
  [[ $1 =~ ^0+$ && $3 = 1 && $PWD = "$root"/.agents/worktrees/* ]] || exit 0
  [ -f "$root/.env.local" ] || exit 0
  grep -qxF 'NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54341' "$root/.env.local" || exit 0
fi

for file in .env.local .env.test.local; do
  if [ -f "$root/$file" ] && [ ! -e "$file" ] && [ ! -L "$file" ]; then
    ln -s "$root/$file" "$file"
  fi
done
