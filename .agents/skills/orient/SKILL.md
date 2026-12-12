---
name: orient
description: Session orientation. Run first, before any other action in a session — before reading code, asking questions, or planning. Reports the worktree, branch, tree state, distance from main, and PR state, then continues unless a red flag says the work would land on the wrong checkout.
allowed-tools: Bash(pwd), Bash(git worktree list), Bash(git branch:*), Bash(git status:*), Bash(git fetch -q origin), Bash(git rev-list:*), Bash(gh pr view:*)
---

# orient

Before doing anything else, run:

```sh
pwd
git worktree list
git branch --show-current
git status --short
git fetch -q origin
git rev-list --left-right --count origin/main...HEAD
gh pr view --json number,state,mergedAt,baseRefName,headRefName 2>/dev/null
```

Report all of it verbatim. The `rev-list` line prints two numbers: commits
behind `origin/main`, then commits ahead. No PR yet is normal, not a red flag.

Then continue with the task, unless a red flag is present. On a red flag, stop,
name it, and ask the user:

- The tree is dirty: those changes belong to someone, maybe another session.
- The current branch is `main`: work never lands on `main` directly.
- The task will edit files and `pwd` is the repository root, not a worktree
  under `.agents/worktrees/<branch>`: the root is shared by every session.
- The branch's PR is merged or closed (`state` is not `OPEN`, or `mergedAt` is
  set): a push to its branch reaches no one.
- The PR base is not `main`: PRs here are never stacked (AGENTS.md Negative 16).
- The branch or worktree name plainly does not match the task: it is someone
  else's work.

Do not skip this because the task looks small; wrong-checkout starts have cost
multi-hour tangents here (see `.agents/MEMORY.md`).
