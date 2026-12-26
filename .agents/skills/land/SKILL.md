---
name: land
description: Land an MGR work PR into dev with scripts/land-pr.sh. Use when asked to land, merge, or sync a PR, or to read a land-pr exit code. Never automate a release to main.
---

# land

`scripts/land-pr.sh <pr> [--merge|--sync-only]` lands one PR, in its own worktree.
No flag stops after CI is green; `--merge` also squashes into `dev`. Run it in the
background: it often takes over 10 minutes, the limit for a foreground command.

**Before `--merge`, read the review.** A green `claude-review` means only that a
summary was posted, perhaps for an older commit. Read `gh pr view <n> --comments`
and `gh api repos/{owner}/{repo}/pulls/<n>/comments`, then fix or answer every
finding (AGENTS.md Negative 11). If no review has run yet, land without
`--merge` first.

Landings share one test-database lock, so land one at a time. For a queue whose
reviews are all answered, go in migration-timestamp order and stop at the first
failure: `for n in 562 570; do scripts/land-pr.sh $n --merge || break; done`.

Merging into `dev` runs no automatic deployment. Merging into `main` deploys
Production and runs `supabase db push` against hosted (`scripts/vercel-build.sh`).
Never automate a release. A human administrator merges the `dev` → `main` PR manually.

Never merge the base into a PR by hand or with "Update branch": two appends to
`supabase/migrations.lock.json` merge cleanly, with no conflict, into invalid JSON. The script
regenerates the lock.

| Exit | Meaning | Next |
| --- | --- | --- |
| 0 | Synced, CI green, or merged (by flag) | Report it |
| 1 | No such PR, wrong branch, dirty tree, or a `gh` call failed | Fix, rerun. A dirty tree may be another session's: ask first. After "CI green", check `gh pr view <n> --json state`: it may have merged |
| 2 | Conflict with the base or the PR's own remote branch; merge left in progress | Resolve by intent, commit, rerun |
| 3 | Local proof failed (lock, API docs, migration order, tsc, lint, tests, DB lock wait) | Read the output and the printed log, fix, rerun. An empty log means tsc or lint failed; lint prints nothing, so run `bun run lint` |
| 4 | CI or another PR check failed, or is still running | See "Exit 4" below |
| 5 | Push did not land; the script hides why | Run `git push origin HEAD` in the worktree. If the pre-push hook failed, fix and commit. Then rerun |
| 6 | The PR was retargeted or the base gained `supabase/` changes since sync | Confirm target, rerun |
| 7 | The Claude Code Review run did not pass | Read it, fix, rerun |
| 8 | No CI run for the pushed commit | Rerun, which syncs again and shows any conflict. If nothing changed, push an empty commit |

A merge `gh pr merge` refuses exits with `gh`'s own code.

**Exit 4.** Read the run (infra failures were already rerun twice).

- The PR caused it: fix, push, rerun the script.
- A flake the PR did not cause: `gh run rerun <run> --failed`, then rerun the
  script. Without a new commit the script reads the same run, so rerunning only
  the script fails again.
- "PR checks not green" names another check: wait for it or fix it.

Pitfalls:

- Exit 1 with no message: the branch exists locally without a worktree. From the
  main checkout run `git worktree add .agents/worktrees/<name> <branch>`, then
  `bash scripts/worktree-env.sh` and `bun install --frozen-lockfile` inside it.
- The review gate runs before the sync, so a conflicting PR that was never
  reviewed exits 7, not 2. Run `--sync-only`; on exit 2 resolve, commit and run
  `--sync-only` again. Then prove, push, and rerun without it: the script
  requests the review itself.
- Exit 3 "still held after 10 minutes": another session holds the test-database
  lock. Wait for it.
- A migration timestamp older than the base's newest exits 3; parallel PRs can also
  pick the same one. Rename it on the unmerged branch, then
  `bun run migrations:lock`.
- Dependabot rebases after each merge, so the next push in a chain exits 5.
  Rerun that PR.
