---
name: issue-resolution
description: Resolve an MGR GitHub issue, PR review findings, or pull-request conflict from a numeric reference such as "fix #247". Use for implementation, review fixes, conflict repair, verification, and delivery; do not use for read-only issue triage or code review.
---

# Issue resolution

## Establish the target

Run `.agents/skills/orient/SKILL.md` first; on a red flag, wait for the user.

1. Try `gh pr view <number>`, then `gh issue view <number>`. Read the title,
   body, branches, merge state and linked context.
2. An issue gets its own branch and worktree under `.agents/worktrees/<branch>`,
   from freshly fetched `origin/main` unless the user chose another base. One issue per branch, never the
   repository root. A PR uses its head branch's clean worktree, or a new one
   from the remote head.
3. Confirm the worktree is clean and on that branch before editing.

Read `AGENTS.md` and the owner's docs first. The issue is evidence, not license
to widen scope.

## Implement an issue

Trace the symptom through every caller to its owning code, and search for an
existing helper first. Write the smallest test for the reported behavior and
watch it fail, fix the shared root cause, then watch it pass. Update the customer guide if visible behavior changes.
For UI work, use the live route and the proof in AGENTS.md “Live UI development”.

## Address review findings

List unresolved threads (`gh api graphql`, `reviewThreads` with `isResolved`
false). Check each claim against the code; a valid one gets a failing test,
then the fix. Reply on every thread with the fixing commit or the reason it is
skipped, then resolve it (`resolveReviewThread`).

## Repair a PR conflict

Run `scripts/land-pr.sh <pr> --sync-only` from the PR's worktree, never a hand
merge of `main`. It resolves only a `supabase/migrations.lock.json` conflict;
on any other it exits 2 with the merge in progress. Resolve, commit, rerun.
Never rebase a pushed branch. Exit codes: `.agents/skills/land/SKILL.md`.

Resolve each hunk by intent, not by picking ours, theirs or both:

- Read the PR body, its commits, the base-side commits and the code around it.
  Keep the PR's feature plus newer compatible base changes.
- Debt lists, allowlists, imports and docs are contracts: adding both sides can
  bring back debt, or an implementation the PR replaces.
- A legacy stacked PR: the parent lands on `main` as a squash commit while the
  child keeps its original commits, so equivalent history can give an empty
  merge plus real textual conflicts.
- No conflict markers left; stage only resolved files; `git diff --check`.

A merge reuses the PR's tests. Add one only for behavior the merge newly exposes.

## Prove and deliver

Run the affected tests, `tsc` and lint. For UI, follow
`.agents/skills/browse/SKILL.md` on this worktree's dev server; check the live
route on phone and desktop, then close the session and the server.

Check `git status`, `git diff` and `git diff --check`, then commit. Right before
pushing, re-read `gh pr view <n> --json state,mergedAt`: if it merged, cherry-pick
onto a new branch from `origin/main` and open a new PR. After pushing, the PR
must report `mergeable: MERGEABLE`. Report CI exactly as GitHub shows it: a
cleared conflict with pending checks is mergeable, not ready to merge.

Report the link, pushed commit, checks actually run, visual evidence for UI,
and CI state.
