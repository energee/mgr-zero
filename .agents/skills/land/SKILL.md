---
name: land
description: Land an MGR pull request with scripts/land-pr.sh — sync it with main, prove it, push, wait for CI, and optionally merge. Use when asked to land, merge, or sync a PR, or to read a land-pr exit code. Merging deploys production, so it is ask-first for migrations and live behavior.
---

# land

`scripts/land-pr.sh <pr> [--merge|--sync-only]` lands one PR from its worktree.
No flag stops after CI is green; `--merge` also merges. Landings share one
test-database lock, so land one at a time. For a queue, go in
migration-timestamp order and stop at the first failure:
`for n in 562 570; do scripts/land-pr.sh $n --merge || break; done`.

A merge is a Production deploy whose build runs `supabase db push` against
hosted (`scripts/vercel-build.sh`). Ask the owner before `--merge` on a PR with
a migration or a live behavior change.

Never merge `main` into a PR by hand or with "Update branch": two appends to
`supabase/migrations.lock.json` merge cleanly, with no conflict, into invalid JSON. The script
regenerates the lock.

| Exit | Meaning | Next |
| --- | --- | --- |
| 0 | Synced, CI green, or merged (by flag) | Report it |
| 1 | No such PR, wrong branch, dirty tree, or a `gh` call failed | Fix, rerun; after "CI green", check `gh pr view <n> --json state`: it may have merged |
| 2 | Conflict with `origin/main` or the PR's own remote branch; merge left in progress | Resolve by intent, commit, rerun |
| 3 | Local proof failed (lock, API docs, migration order, tsc, lint, tests, DB lock wait) | Read the printed log, fix, rerun |
| 4 | CI failed for a real reason (infra failures were rerun twice) | Read the run, fix, push, rerun land-pr.sh; do not rerun the failed CI job |
| 5 | Push did not land | Rerun |
| 6 | Main gained `supabase/` changes since the sync | Rerun |
| 7 | The Claude Code Review run did not pass | Read it, fix, rerun |
| 8 | No CI run for the pushed commit | Push again |

A merge `gh pr merge` refuses exits with `gh`'s own code.

Pitfalls:

- The review gate runs before the sync, so a conflicting PR (no review run)
  exits 7, not 2. Run `--sync-only`, resolve, commit, prove, push, then remove and
  re-add the `review` label (only a fresh add triggers a run).
- Exit 3 "still held after 10 minutes": another session holds the test-database
  lock. Wait for it.
- A migration timestamp older than main's newest exits 3; parallel PRs can also
  pick the same one. Rename it on the unmerged branch, then
  `bun run migrations:lock`.
- Dependabot rebases after each merge, so the next push in a chain exits 5.
  Rerun that PR.
