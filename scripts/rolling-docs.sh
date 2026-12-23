#!/usr/bin/env bash
# Both writers start on dev, never on a branch containing unreviewed code.
set -euo pipefail
operation=$1 branch=$2
case "$branch" in
  documentation/user-guide) allowed='^(content/docs/(index|staff-guide|portal-guide)\.mdx|README\.md|docs/.+\.md)$' ;;
  docs/http-api) allowed='^content/docs/api/[a-z-]+\.mdx$' ;;
  *) exit 1 ;;
esac

pending_pr() {
  local pending
  # Query every base so a retained PR targeting production cannot be mistaken for no PR.
  pending=$(gh pr list --head "$branch" --state open --json number,headRefOid,isCrossRepository,baseRefName \
    --jq '.[] | select(.isCrossRepository == false) | "\(.number):\(.headRefOid):\(.baseRefName)"') || return
  if [ -n "$pending" ]; then
    if [[ "$pending" = *$'\n'* ]] || [ "${pending##*:}" != dev ]; then
      echo 'Pending documentation PR must target dev exclusively. Review it before updating.' >&2
      return 1
    fi
    printf '%s' "${pending%:*}"
  fi
}

if [ "$operation" = prepare ]; then
  open=$(pending_pr)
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
    # Daily triage can still review a ticket against dev and save a validated
    # artifact. Detect conflicts before applying any part of the pending PR.
    if [ "${DAILY:-false}" = true ]; then
      # Match the path-based patch below: a moved page is a delete/edit conflict.
      git merge-tree --write-tree -X no-renames HEAD "$sha" >/dev/null || {
        status=$?
        [ "$status" = 1 ] || exit "$status"
        message="Pending documentation PR #${open%%:*} conflicts with dev. Daily triage will use dev and save any validated correction as an artifact only. Resolve the PR conflict before publishing."
        echo "::warning::$message"
        echo "$message" >> "$GITHUB_STEP_SUMMARY"
        tree=$(git rev-parse 'HEAD^{tree}')
        printf 'publishable=false\ntree=%s\n' "$tree" >> "$GITHUB_OUTPUT"
        exit 0
      }
    fi
    git diff --no-renames --binary "HEAD...$sha" | git apply --3way --index --allow-empty
  fi
  # Validate the model's delta against the staged tree; publish the combined diff against dev.
  tree=$(git write-tree)
  printf 'publishable=true\nopen=%s\nsha=%s\ntree=%s\n' "$open" "$sha" "$tree" >> "$GITHUB_OUTPUT"
elif [ "$operation" = push ]; then
  # Retry transient ref-lock errors (#864), always with the original lease.
  for attempt in 1 2 3; do
    open=$(pending_pr)
    [ "$open" = "$EXPECTED_PR" ] || { echo 'The documentation PR changed during maintenance.' >&2; exit 1; }
    git push --force-with-lease="refs/heads/$branch:$EXPECTED_SHA" origin "$branch" && exit 0
    [ "$attempt" = 3 ] && exit 1
    sleep 10
  done
else
  exit 1
fi
