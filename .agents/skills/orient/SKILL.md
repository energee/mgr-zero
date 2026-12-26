---
name: orient
description: Session orientation. Run first, before any other action in a session — before reading code, asking questions, or planning. Reports the worktree, branch, tree state, distance from dev, and PR state, then continues unless a red flag says the work would land on the wrong checkout.
allowed-tools: Bash(pwd), Bash(git branch --show-current), Bash(git status:*), Bash(git fetch -q origin), Bash(git rev-list:*), Bash(gh pr view:*)
---

# orient

Run first, even for a small task; wrong-checkout starts have cost hours here.

```sh
pwd
git branch --show-current
git status --short
git fetch -q origin
git rev-list --left-right --count origin/dev...HEAD
gh pr view --json number,state,mergedAt,baseRefName,headRefName
```

Report the result in one or two lines. `rev-list` prints commits behind
`origin/dev`, then ahead. `no pull requests found` (exit 1) is normal; any other
`gh` error means the PR state is unknown, so say so.

In the repository root, or on `main` or `dev`, reading is fine. Before editing,
run `scripts/worktree.sh <branch> origin/dev` and work in the worktree it
prints. Leave the first checkout as it is; there is no need to ask.

Then continue, unless a red flag is present. On one, stop, name it, and ask:

- The task edits files and this worktree has changes you did not make: they may
  be another session's.
- The PR is merged or closed: a push reaches no one.
- The PR base is not `dev`, unless it is a release PR the user asked for
  (AGENTS.md Negative 16).
- The branch or worktree name plainly does not match the task.
