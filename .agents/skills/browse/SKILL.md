---
name: browse
description: Drive a browser against the running app — view a page, click through a flow, screenshot, read console errors, or verify a UI change actually renders. Use for the AGENTS.md step-4 eyeball check, for reproducing a UI bug, or whenever you need to see what a customer would see. Wraps `agent-browser`, the repo's only browser tool; never use `mcp__claude-in-chrome__*`.
allowed-tools: Bash(bunx agent-browser:*), Bash(agent-browser:*), Read
---

# browse

`agent-browser` is a devDependency and the only browser tool here. In each
worktree, first run:

```bash
bun install --frozen-lockfile
bunx agent-browser install
```

`install` only fetches Chrome. Never run the package's postinstall or
`bun pm trust agent-browser`: it can download an unchecked binary.

Read its version-matched guide, then follow it. Skip `--full`, which is too long
to read. For a flag the guide does not cover, run
`bunx agent-browser <command> --help`.

```bash
bunx agent-browser skills get core
```

Repo rules on top:

1. **Type `--session <name>` in every command.** `<name>` is the branch with
   each `/` or `.` turned into `-`. A shell variable is gone by the next Bash
   call, and without a session parallel worktrees share a browser and log each
   other out.
2. **Start the app with `bun run dev` and use the port it prints.** Each
   worktree has its own fixed port (`scripts/dev.sh`). Another port shows
   another worktree's code, so your change looks unapplied. If the port is
   taken, the server exits with `EADDRINUSE`; see whose it is, then start with
   `PORT=<free port> bun run dev`:
   `lsof -a -p "$(lsof -ti tcp:<port> -sTCP:LISTEN)" -d cwd`.
   Dev logins are in `README.md`.
3. **Clean up:** `bunx agent-browser --session <name> close`, then stop only
   your own server: `lsof -ti tcp:<port> -sTCP:LISTEN | xargs kill`. Without
   `-sTCP:LISTEN` that also kills the user's browsers connected to the port.
   Never `pkill -f "next dev"`.
4. **For a UI change, take screenshots at both sizes and look at them**, even
   though the guide prefers snapshots: `set viewport 390 844`, then
   `set viewport 1440 900`. Give no path, so the file stays outside the repo.
5. **Read the exit code and never add `2>/dev/null`.** A failure exits 1 with
   the reason on stderr. A blank page prints an empty line and exits 0.
