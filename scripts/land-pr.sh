#!/usr/bin/env bash
# scripts/land-pr.sh — land one PR: sync it with its base in its worktree,
# prove it locally, push, wait for CI (rerunning infra-only failures), and with
# --merge squash it into dev. One PR per call; chain calls to land a queue in order:
#   for n in 562 570 560; do scripts/land-pr.sh $n --merge || break; done
# --sync-only repairs branch conflicts without review, proof, push, or PR merge.
# Run local proof and push the repaired branch before requesting review again.
#
# Local proof: tsc, lint, the PR's own test files, every test file that names a
# SQL function the PR's migrations define (CI runs the whole suite, so an old
# test pinned to the old behavior fails there otherwise), and the docs checks.
# The database tests run against the shared test database as scripts/test-db.sh
# builds it (reset when the migrations changed), under one exclusive lock held
# from the reset through the vitest run, so the identity guard in
# tests/test-db-lock.setup.ts sees this PR's migrations and no reset intervenes.
# Inside that lock it regenerates lib/supabase/database.generated.ts from the
# database test-db.sh just reset (its DATABASE_URL), then type-checks and commits
# any change, so a Supabase CLI bump lands without a hand fix.
#
# Exit codes: 2 merge conflict (resolve by hand, commit, rerun), 3 local proof
# failed (including an added migration that sorts before the base's newest, which
# `supabase db push` refuses: rename it later, rerun), 4 CI failed for a real
# reason, 5 push did not land, 6 base changed or gained a migration since sync (rerun
# to resync), 7 no claude-code-review.yml run passed its claude-review job
# (read that run; the `review` label reruns it), 8 no CI run
# appeared for the pushed commit (GitHub missed the push; push again).
# Env: CLAUDE_SESSION_URL
# (added as a Claude-Session trailer to both regeneration commits when set).
set -uo pipefail
n=${1:?usage: scripts/land-pr.sh <pr> [--merge|--sync-only]}; do_merge=${2:-}
[[ "$n" =~ ^[0-9]+$ ]] || { echo "expected a PR number"; exit 1; }
# Only work on a local-repository topic branch. In particular, never sync or push main.
dev_head() {
  gh pr view "$n" --json state,isCrossRepository,headRefName,baseRefName \
    --jq 'select(.state == "OPEN" and .isCrossRepository == false and .baseRefName == "dev" and .headRefName != "main") | .headRefName'
}
b=$(dev_head) || exit 1
[ -n "$b" ] || { echo "Only open, same-repository work PRs into dev can land"; exit 1; }
target=origin/dev
ROOT=$(cd "$(dirname "$0")/.." && git rev-parse --path-format=absolute --git-common-dir | xargs dirname)
wt=$(git -C "$ROOT" worktree list --porcelain | awk -v b="refs/heads/$b" '/^worktree/{w=$2} $0=="branch "b{print w}')
if [ -z "$wt" ]; then
  "$ROOT/scripts/worktree.sh" "$b" "origin/$b" >/dev/null 2>&1 || exit 1
  wt=$ROOT/.agents/worktrees/${b//\//-}
fi
cd "$wt" || exit 1
echo "== #$n $b -> $target @ $wt"
[ "$(git branch --show-current)" = "$b" ] || { echo "wrong branch"; exit 1; }
[ -z "$(git status --porcelain)" ] || { echo "dirty tree"; exit 1; }

# Every human PR merges after one claude-code-review.yml run whose
# `claude-review` job succeeded. That job fails unless the review posted its
# `## Code review` summary for the PR's head, so job success is the signal.
# That workflow skips drafts, so mark the PR ready, or relabel it when no run
# passed, then wait for the run before syncing. A PR not yet synced with dev
# still runs its old workflow, which had a second job beside claude-review;
# that run counts too, or such a PR could never reach the sync below.
reviewed() {
  local id
  for id in $(gh run list --workflow claude-code-review.yml --branch "$b" --limit 10 --json databaseId --jq '.[].databaseId'); do
    [ "$(gh run view "$id" --json jobs --jq '[.jobs[]|select(.name=="claude-review" and .conclusion=="success")]|length')" -gt 0 ] && return 0
  done
  return 1
}
running() { [ -n "$(gh run list --workflow claude-code-review.yml --branch "$b" --json status --jq '.[]|select(.status!="completed")|.status')" ]; }
# Exempt, as the workflow skips them: bot PRs, and PRs editing the workflow
# itself (claude-code-action refuses a workflow file that differs from dev's).
gated=$(gh pr view "$n" --json author --jq '.author.is_bot|not') || exit 1
edits_review=false
gh pr diff "$n" --name-only | grep -qx .github/workflows/claude-code-review.yml && gated=false edits_review=true
if [ "$do_merge" != --sync-only ] && [ "$gated" = true ] && ! reviewed; then
  if [ "$(gh pr view "$n" --json isDraft --jq .isDraft)" = true ]; then
    gh pr ready "$n" || exit 1
  else
    # Only a fresh add fires `labeled`, so drop the label first; that fails
    # harmlessly when the PR lacks it, and the add is the step that must work.
    gh pr edit "$n" --remove-label review >/dev/null 2>&1
    gh pr edit "$n" --add-label review >/dev/null || exit 1
  fi
  sleep 30
  for _ in $(seq 40); do running || break; sleep 30; done
  reviewed || { echo "#$n has no Claude Code Review run where claude-review succeeded; read that run"; exit 7; }
fi

git fetch -q origin
# The remote may have moved (another session, GitHub's Update branch): merge it, never reset.
# rerere is off for both merges: every worktree shares its records, so it can replay another
# branch's one-sided resolution, already staged and with no conflict markers.
git -c rerere.enabled=false merge --no-edit -q "origin/$b" >/dev/null 2>&1 || { echo "CONFLICT with origin/$b"; exit 2; }
if ! git -c rerere.enabled=false merge --no-edit -q "$target" >/dev/null 2>&1; then
  if [ "$(git diff --name-only --diff-filter=U)" = "supabase/migrations.lock.json" ]; then
    git checkout --theirs supabase/migrations.lock.json && bun run migrations:lock >/dev/null \
      && git add supabase/migrations.lock.json && git commit -q --no-edit || exit 3
  else
    echo "CONFLICT:"; git diff --name-only --diff-filter=U; exit 2
  fi
fi
bun run migrations:lock || exit 3
bun run docs:api || exit 3
if [ -n "$(git status --porcelain)" ]; then
  git add -A supabase/migrations.lock.json content/docs || exit 3
  git commit -q -m "chore: regenerate migration lock and API reference after syncing dev${CLAUDE_SESSION_URL:+

Claude-Session: $CLAUDE_SESSION_URL}" || exit 3
fi

bun scripts/check-migration-order.ts "$target" || exit 3
if [ "$do_merge" = --sync-only ]; then
  echo "synced #$n; local proof, push, and review still required"
  exit 0
fi
migs=$(git diff --name-only "$target...HEAD" -- 'supabase/migrations/*.sql')
tests=$(git diff --name-only --diff-filter=d "$target...HEAD" -- 'tests/*.test.ts' 'tests/*.test.tsx')
for fn in $(cat $migs /dev/null | grep -oiE "create (or replace )?function [a-z_.]+" | awk '{print $NF}' | sed 's/.*\.//' | sort -u); do
  tests="$tests $(git grep -l -w "$fn" -- 'tests/*.test.ts' 'tests/*.test.tsx')"
done
tests=$(echo $tests | tr ' ' '\n' | sort -u | tr '\n' ' ')
log=$(mktemp)
# bunx drops the inherited lock descriptor; the direct vitest binary keeps it.
bunx tsc --noEmit && bun run lint >/dev/null 2>&1 \
  && perl scripts/test-db-lock.pl ex bash -c 'bash scripts/test-db.sh --locked-reset && SUPABASE_INTERNAL_IMAGE_REGISTRY=docker.io bun run types:database "$(sed -n "s/^DATABASE_URL=//p" .env.test.local)?sslmode=disable" && node_modules/.bin/vitest run "$@"' \
    land-pr $tests tests/migrations-applied.test.ts tests/docs.test.ts tests/api-docs.test.ts >"$log" 2>&1
status=$?
grep -E "Test Files|Tests |FAIL|×" "$log"
[ $status = 0 ] || { echo "local proof failed (full log: $log)"; exit 3; }
# Types regenerated on the reset test database: a Supabase CLI bump or a synced migration changes them.
# Check, then commit, as separate steps (AGENTS.md Negative 17).
if ! git diff --quiet -- lib/supabase/database.generated.ts; then
  bunx tsc --noEmit || { echo "regenerated database types fail tsc"; exit 3; }
  git add lib/supabase/database.generated.ts || exit 3
  git commit -q -m "chore: regenerate database types${CLAUDE_SESSION_URL:+

Claude-Session: $CLAUDE_SESSION_URL}" || { echo "could not commit regenerated database types"; exit 3; }
fi

git fetch -q origin
if [ "$(git rev-parse HEAD)" != "$(git rev-parse "origin/$b")" ]; then
  # The pre-push hook runs tests and can time out under load: retry once.
  git push -q origin HEAD >/dev/null 2>&1 || git push -q origin HEAD >/dev/null 2>&1
  git fetch -q origin
fi
[ "$(git rev-parse HEAD)" = "$(git rev-parse "origin/$b")" ] || { echo "push did not land"; exit 5; }
head=$(git rev-parse HEAD); echo "pushed $head"

# A run may be registered before any checks appear on the PR.
for attempt in {1..40}; do
  run=$(gh run list --workflow ci.yml --event pull_request --branch "$b" --commit "$head" \
    --limit 1 --json databaseId --jq '.[0].databaseId // empty') || exit 1
  [ -z "$run" ] || break
  [ "$attempt" = 40 ] || sleep 15
done
[ -n "$run" ] || { echo "no CI run for $head"; exit 8; }

for attempt in 1 2 3; do
  if gh run watch "$run" --exit-status --interval 30 >/dev/null; then
    passed=$(gh run view "$run" --json headSha,conclusion,jobs \
      --jq ".headSha == \"$head\" and .conclusion == \"success\" and any(.jobs[]; .name == \"test\" and .conclusion == \"success\")") || exit 1
    [ "$passed" = true ] || { echo "CI run $run did not pass test for $head"; exit 4; }
    break
  fi
  # Rerun only when the failure is infra (Docker Hub rate limit, port clash, container start).
  failed=$(gh run view "$run" --log-failed) || exit 4
  if [ "$attempt" -lt 3 ] && grep -qE "toomanyrequests|port is already allocated|failed to start container" <<< "$failed" \
     && ! grep -qE "AssertionError| FAIL " <<< "$failed"; then
    echo "infra failure, rerunning $run"
    gh run rerun "$run" --failed || exit 4
    sleep 60
    continue
  fi
  echo "CI failed: gh run view $run"; exit 4
done
# Preserve the other PR checks without requiring a manual Vercel preview.
bad=$(gh pr view "$n" --json statusCheckRollup --jq '
  .statusCheckRollup[] | select((.name // .context) != "Vercel")
  | (.conclusion // .state) as $status
  | select($status != "SUCCESS" and $status != "SKIPPED" and $status != "NEUTRAL")
  | .name // .context') || exit 1
# That refused review leaves a red claude-review no rerun can clear; every other check still counts.
[ "$edits_review" = false ] || bad=$(grep -vx claude-review <<< "$bad")
[ -z "$bad" ] || { echo "PR checks not green: $bad"; exit 4; }
echo "CI green"

if [ "$do_merge" = --merge ]; then
  git fetch -q origin || exit 6
  # db push applies migrations in timestamp order: a migration landing on the base after
  # this sync must be merged in (and this PR's timestamp checked) before merging.
  git diff --quiet "HEAD...$target" -- supabase || { echo "dev gained supabase changes since sync; rerun"; exit 6; }
  [ "$(dev_head)" = "$b" ] || { echo "PR no longer eligible to land into dev"; exit 6; }
  gh pr merge "$n" --squash --match-head-commit "$head" && gh pr view "$n" --json state --jq .state
fi
