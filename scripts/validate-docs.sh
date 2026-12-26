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
  api) tests=(tests/api-docs.test.ts) ;;
  guides) tests=(tests/docs.test.ts tests/guide-anchors.test.ts) ;;
  *) exit 1 ;;
esac

stage_proposal() {
  git add -A
  # On PR events claude-code-action refreshes these paths from origin/dev,
  # which can advance after checkout or between the draft and a repair.
  local config=(.claude .mcp.json .claude.json .gitmodules .ripgreprc CLAUDE.md CLAUDE.local.md AGENTS.md .husky)
  if [ "${GITHUB_EVENT_NAME:-}" != pull_request ]; then return; fi
  local restored=$RUNNER_TEMP/restored-config
  git diff --cached --no-renames --name-only -z HEAD -- "${config[@]}" > "$restored"
  if [ ! -s "$restored" ]; then return; fi
  git diff --cached --quiet refs/remotes/origin/dev -- "${config[@]}" || {
    echo 'Agent configuration differs from the trusted dev restoration.' >&2
    exit 1
  }
  # Validation reads both the index and disk. Newer instructions may link to
  # files that don't exist at the merged revision under review.
  git --literal-pathspecs restore --source=HEAD --staged --worktree --pathspec-from-file="$restored" --pathspec-file-nul
}

if [ "$attempt" = stage ]; then
  stage_proposal
  exit 0
fi

if [ "$attempt" = 0 ]; then
  git diff --cached --no-renames --name-only "$baseline" > "$paths"
else
  # Compare the repair to the staged candidate, not just to dev: pending
  # edits from another author are not an invitation to edit their files.
  rm -f "$feedback"
  before=$(git write-tree)
  stage_proposal
  git diff --cached --no-renames --name-only "$before" > "$RUNNER_TEMP/repair-paths"
  if [ "$writer" = guides ] && [ ! -s "$RUNNER_TEMP/repair-paths" ]; then
    echo 'Guide repair made no changes. No patch published.' >&2
    exit 1
  fi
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
failed() {
  local stage=$1
  if [ ! -s "$paths" ]; then
    echo "::error::Unchanged documentation failed validation: $stage. No proposal to repair." >&2
    exit 1
  fi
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
  if [ "$writer" = guides ]; then
    bun scripts/guide-accuracy.ts budget "$baseline" "$attempt" "${before:-$baseline}"
  fi
  if [ "$attempt" = 2 ]; then
    echo '::error::Documentation still failed validation after two repairs. No patch published.'
    exit 1
  fi
  echo 'repair=true' >> "$GITHUB_OUTPUT"
  exit 0
}

export NO_COLOR=1
if [ "$writer" = api ]; then
  if ! bun run docs:api > "$log" 2>&1; then
    # Generation writes one page at a time. Discard partial rewrites, not
    # the staged proposal, before measuring the next repair's edits.
    git restore --worktree -- content/docs/api/
    failed 'API generation: check the ops markers in the proposed pages'
  fi
  git add -- content/docs/api/
fi
bunx vitest run --config vitest.mdx.config.mts tests/mdx-safety.test.ts > "$log" 2>&1 || failed 'MDX safety'
git diff --cached --check > "$log" 2>&1 || failed 'Whitespace'
bunx vitest run --project pure "${tests[@]}" > "$log" 2>&1 || failed 'Documentation tests'
# A clean writer pass must still validate the baseline, not republish a pending PR.
if [ -s "$paths" ]; then
  if [ "$writer" = guides ]; then
    # Only a verified accuracy review can generate the guide patch.
    bun scripts/guide-accuracy.ts prepare "$baseline" "$attempt" "${before:-$baseline}"
  else
    git diff --cached --binary > api-reference.patch
  fi
fi
