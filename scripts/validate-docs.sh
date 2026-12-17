#!/usr/bin/env bash
# Run from the trusted checkout, never from a model-edited copy. The writer
# has already checked its staged paths against the event's allowlist.
set -euo pipefail
writer=$1 attempt=$2
feedback=.docs-validation.txt
paths=$RUNNER_TEMP/proposed-docs
log=$RUNNER_TEMP/docs-validation.log
baseline=$BASELINE
# The API tests create independent Git repositories with their own baselines.
unset BASELINE
case "$writer" in
  api) patch=api-reference.patch; tests=(tests/api-docs.test.ts) ;;
  guides) patch=customer-guide.patch; tests=(tests/docs.test.ts tests/guide-anchors.test.ts) ;;
  *) exit 1 ;;
esac

if [ "$attempt" = 0 ]; then
  git diff --cached --no-renames --name-only "$baseline" > "$paths"
else
  # Compare the repair to the staged candidate, not just to main: pending
  # edits from another author are not an invitation to edit their files.
  rm -f "$feedback"
  before=$(git write-tree)
  git add -A
  git diff --cached --no-renames --name-only "$before" > "$RUNNER_TEMP/repair-paths"
  while IFS= read -r path; do
    if ! grep -Fxq -- "$path" "$paths"; then
      echo 'Repair changed a file outside the original proposal.' >&2
      exit 1
    fi
  done < "$RUNNER_TEMP/repair-paths"
  if git diff --cached --quiet "$baseline"; then
    echo 'Repair removed the entire proposal.' >&2
    exit 1
  fi
fi
while IFS= read -r path; do
  if [ ! -f "$path" ] || [ -L "$path" ] || [ -x "$path" ]; then
    echo 'Expected regular, non-executable documentation files. Docs symlinks are not allowed.' >&2
    exit 1
  fi
done < "$paths"

# Keep assertion values, document bodies and runner output out of the prompt
# and the Actions log. Test names and locations point to the trusted rules.
check() {
  local stage=$1
  shift
  if NO_COLOR=1 "$@" > "$log" 2>&1; then return; fi
  echo "Documentation validation failed: $stage (attempt $((attempt + 1)) of 3)." >&2
  {
    echo "Failed check: $stage"
    echo 'Only edit these proposed files:'
    head -c 2048 "$paths"
    echo
    awk '
      /^[[:space:]]*FAIL[[:space:]]/ { print substr($0,1,240); n++ }
      match($0, /tests\/[a-z-]+\.test\.ts:[0-9]+:[0-9]+/) { print substr($0,RSTART,RLENGTH); n++ }
      /^[^:]+\.(md|mdx):[0-9]+: / { print substr($0,1,240); n++ }
      n >= 12 { exit }
    ' "$log"
  } > "$feedback"
  if [ "$attempt" = 2 ]; then
    echo '::error::Documentation still failed validation after two repairs. No patch published.'
    exit 1
  fi
  echo 'repair=true' >> "$GITHUB_OUTPUT"
  exit 0
}

if [ "$writer" = api ]; then
  check 'API generation: check the ops markers in the proposed pages' bun run docs:api
  git add -- content/docs/api/
fi
check 'MDX safety' bunx vitest run --config vitest.mdx.config.mts tests/mdx-safety.test.ts
check 'Whitespace' git diff --cached --check
check 'Documentation tests' bunx vitest run --project pure "${tests[@]}"
git diff --cached --binary > "$patch"
