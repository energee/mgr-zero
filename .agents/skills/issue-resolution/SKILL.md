---
name: issue-resolution
description: 'Resolve an MGR GitHub issue, PR review findings, or pull-request conflict from a numeric reference such as "fix #247". Use for implementation, review fixes, conflict repair, verification, and delivery; do not use for read-only issue triage or code review.'
---

# Issue resolution

## Establish the target

Run `.agents/skills/orient/SKILL.md` first. Ignore its flags about the checkout
you start in (name, uncommitted changes): step 2 moves you to the right worktree.
On any other red flag, wait for the user.

1. Try `gh pr view <number>`, then `gh issue view <number>`. Read the title,
   body, branches, merge state and linked context.
2. After `git fetch -q origin`, give an issue its own worktree:
   `scripts/worktree.sh <branch> origin/dev`, one issue per branch. A PR uses its
   head branch's clean worktree, or `scripts/worktree.sh <head> origin/<head>`.
   Always pass the base, because it defaults to the current `HEAD`.
3. Confirm the worktree is clean and on that branch before editing.

Read `AGENTS.md` and the owner's docs first. The issue is evidence, not license
to widen scope.

## Implement an issue

Follow AGENTS.md operating loop steps 2 and 3. When behavior changes, grep
`content/docs/`, `docs/`, `.agents/` and the command descriptions for the old rule
and the control's name. Fix every sentence that states it, not just the nearest;
this is the most repeated review finding. Leave the dated logs alone (step 6).

## Address review findings

List unresolved threads (`gh api graphql`, `reviewThreads` with `isResolved`
false). Check each claim against the code; a valid one gets a failing test,
then the fix. Reply on every thread with the fixing commit or the reason it is
skipped, then resolve it (`resolveReviewThread`).

## Repair a PR conflict

Run `scripts/land-pr.sh <pr> --sync-only`, never a hand merge of `dev`. It
resolves only a `supabase/migrations.lock.json` conflict; on any other it exits 2
with the merge in progress. Resolve, commit, rerun. Never rebase a pushed
branch. Exit codes: `.agents/skills/land/SKILL.md`.

Resolve each hunk by intent, not by picking ours, theirs or both:

- Read the PR body, its commits, the base-side commits and the code around it.
  Keep the PR's feature plus newer compatible base changes.
- Debt lists, allowlists, imports and docs are contracts: adding both sides can
  bring back debt, or an implementation the PR replaces.
- A legacy stacked PR: the parent lands on `dev` as a squash commit while the
  child keeps its original commits, so equivalent history can give an empty
  merge plus real textual conflicts.

A merge reuses the PR's tests. Add one only for behavior the merge newly exposes.

## Prove and deliver

Follow AGENTS.md operating loop steps 4 to 6: proof, `/simplify`, proof again,
PR description.

- **Issue:** `git push -u origin HEAD`, then `gh pr create --base dev` with a body
  that follows `.github/pull_request_template.md`, including `Closes #<n>`.
- **Existing PR:** right before pushing, re-read
  `gh pr view <n> --json state,mergedAt`. If it merged, cherry-pick onto a new
  branch from `origin/dev` and open a new PR.

After pushing, the PR must report `mergeable: MERGEABLE`. Report CI exactly as
GitHub shows it: a cleared conflict with pending checks is mergeable, not ready
to merge.

Report the link, pushed commit, checks actually run, visual evidence for UI,
and CI state.
