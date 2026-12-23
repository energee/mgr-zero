---
name: orient
description: Session orientation. Run first, before any other action in a session — before reading code, asking questions, or planning. Reports the worktree, branch, tree state, distance from dev, and PR state, then continues unless a red flag says the work would land on the wrong checkout.
allowed-tools: Bash(pwd), Bash(git worktree list), Bash(git branch:*), Bash(git status:*), Bash(git fetch -q origin), Bash(git rev-list:*), Bash(gh pr view:*)
---

# orient

Run first, even for a small task; wrong-checkout starts have cost hours here.

```sh
pwd
git worktree list
git branch --show-current
git status --short
git fetch -q origin
git rev-list --left-right --count origin/dev...HEAD
gh pr view --json number,state,mergedAt,baseRefName,headRefName 2>/dev/null
```

Report it verbatim. `rev-list` prints commits behind `origin/dev`, then ahead.
No PR yet is normal.

Then continue, unless a red flag is present. On one, stop, name it, and ask:

- The tree is dirty: the changes may be another session's.
- The branch is `main` or `dev`.
- The task edits files and `pwd` is the repository root, not a worktree under
  `.agents/worktrees/<branch>`.
- The PR is merged or closed: a push reaches no one.
- The work PR base is not `dev`. On explicit user request, a local agent may
  open a `dev` → `main` release PR and must stop there. Only a human
  administrator may merge it.
- The branch or worktree name plainly does not match the task.
