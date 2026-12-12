---
name: land
description: Land an MGR pull request with scripts/land-pr.sh — sync it with main, prove it, push, wait for CI, and optionally merge. Use when asked to land, merge, or sync a PR, or to read a land-pr exit code. Merging deploys production, so it is ask-first for migrations and live behavior.
---

# land

`scripts/land-pr.sh <pr> [--merge|--sync-only]` lands one PR from its worktree.
Without a flag it stops after CI is green; `--merge` also merges. One session
lands at a time, because every landing shares one test-database lock. For a
queue, chain calls in migration-timestamp order and stop at the first failure:
`for n in 562 570; do scripts/land-pr.sh $n --merge || break; done`.

Merging to `main` is a Vercel Production deploy, and its build runs
`supabase db push` against hosted (`scripts/vercel-build.sh`). So ask the owner
before `--merge` on a PR that adds a migration or changes live behavior.

Never merge `main` into a PR by hand or with GitHub's "Update branch": two
appends to `supabase/migrations.lock.json` can merge cleanly into invalid JSON.
The script merges `origin/main` and regenerates the lock itself.

| Exit | Meaning | Next |
| --- | --- | --- |
| 0 | Synced (`--sync-only`), CI green (no flag), or merged (`--merge`) | Report it |
| 1 | No such PR, wrong branch, dirty tree, or a `gh` call failed | Fix the checkout, rerun |
| 2 | Conflict with `origin/main` or the PR's own remote branch; merge left in progress | Resolve by intent, commit, rerun |
| 3 | Local proof failed: lock or API-doc regeneration, migration order, tsc, lint, tests, or the test-DB lock wait | Read the printed log path, fix, rerun |
| 4 | CI failed for a real reason (infra failures were already rerun twice) | Read the failed run, fix, push |
| 5 | Push did not land | Rerun; it merges the moved remote branch first |
| 6 | Main gained `supabase/` changes since the sync | Rerun to resync |
| 7 | The Claude Code Review run did not pass | Read that run, fix, rerun |
| 8 | No CI run appeared for the pushed commit | Push again |

A merge that `gh pr merge` refuses exits with `gh`'s own code.

Known pitfalls:

- The review gate runs before the sync. A PR that conflicts with `main` gets
  no review run, so it exits 7, not 2. Run `--sync-only`, resolve, commit, prove,
  push, then remove and re-add the `review` label.
- Exit 3 with "still held after 10 minutes" means another session holds the
  test-database lock. Land after its suites finish.
- A migration timestamp older than main's newest fails exit 3. Parallel PRs can
  also pick the same timestamp. Rename on the unmerged branch, then
  `bun run migrations:lock`.
- A bot that rebases its branch after each merge (dependabot) makes the next
  push in a chain fail with exit 5. Rerun that PR.
