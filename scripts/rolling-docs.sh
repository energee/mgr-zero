#!/usr/bin/env bash
# Both writers start on main, never on a branch containing unreviewed code.
set -euo pipefail
operation=$1 branch=$2
case "$branch" in
  documentation/user-guide) allowed='^(content/docs/(index|staff-guide|portal-guide)\.mdx|README\.md|docs/.+\.md)$' ;;
  docs/http-api) allowed='^content/docs/api/[a-z-]+\.mdx$' ;;
  *) exit 1 ;;
esac

open=$(gh pr list --base main --head "$branch" --state open --json number,headRefOid,isCrossRepository \
  --jq '.[] | select(.isCrossRepository == false) | "\(.number):\(.headRefOid)"')
if [ "$operation" = prepare ]; then
  # fetch-depth: 0 supplies the branch as well as the three-way pre-images.
  sha=$(git rev-parse -q --verify "refs/remotes/origin/$branch" || true)
  if [ -n "$open" ]; then
    [ "${open#*:}" = "$sha" ] || { echo 'Pending documentation changed during checkout.' >&2; exit 1; }
    git diff --no-renames --name-only -z "HEAD...$sha" > "$RUNNER_TEMP/pending-paths"
    while IFS= read -r -d '' path; do
      [[ $path =~ $allowed ]] && [ "$(git ls-tree --format='%(objectmode)' "$sha" -- "$path")" = 100644 ] || {
        echo 'Pending PR contains a deletion, non-document or unsafe file type. Review it before updating.' >&2
        exit 1
      }
    done < "$RUNNER_TEMP/pending-paths"
    git diff --no-renames --binary "HEAD...$sha" | git apply --3way --index --allow-empty
  fi
  # Validate the model's delta against the staged tree; publish the combined diff against main.
  tree=$(git write-tree)
  printf 'open=%s\nsha=%s\ntree=%s\n' "$open" "$sha" "$tree" >> "$GITHUB_OUTPUT"
elif [ "$operation" = push ]; then
  [ "$open" = "$EXPECTED_PR" ] || { echo 'The documentation PR changed during maintenance.' >&2; exit 1; }
  # Retry transient ref-lock errors (#864), always with the original lease.
  for attempt in 1 2 3; do
    git push --force-with-lease="refs/heads/$branch:$EXPECTED_SHA" origin "$branch" && exit 0
    [ "$attempt" = 3 ] && exit 1
    sleep 10
  done
else
  exit 1
fi
