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

Never run its postinstall or `bun pm trust agent-browser`: the fallback
downloads an unchecked binary. Bun verifies the locked tarball, which already
holds the CLI. `install` only fetches Chrome for Testing (see README's CI
provenance notes).

Read its version-matched guide, then follow it:

```bash
bunx agent-browser skills get core --full
```

Repo rules on top:

1. **Always pass `--session`, with `/` turned into `-`** (a slash stops the
   daemon): `S=$(git branch --show-current | tr / -)`, then
   `bunx agent-browser --session "$S" …`. Without one, parallel worktrees share a
   browser and log each other out.
2. **Use the port `next dev` printed.** The main checkout gets 3000, a worktree
   `3200 + cksum(<name>) % 800`, `bun run test:e2e` uses 3100, and on a clash
   Next takes the next free port. The wrong port shows another worktree's code,
   so your change looks unapplied. `lsof -a -p "$(lsof -ti tcp:3000 | head -1)"
   -d cwd` shows whose checkout owns a port. Dev logins are in `README.md`.
3. **Clean up:** `bunx agent-browser --session "$S" close`, and stop only your
   own server: `lsof -ti tcp:<port> | xargs kill`. Never `pkill -f "next dev"`.
4. **Prefer `snapshot` → `@ref` clicks** to guessed selectors, and
   `get text <selector>` or `eval` to screenshots when you need a value.
   `get text body` reads the page; the URL is `get url` (`url` alone is not a
   command). A failure exits 1
   with `✗ …` or a usage line on stderr; a blank page prints an empty line and
   exits 0. Read the exit code and never add `2>/dev/null`: errors would look
   like a blank page.
5. Stay on Chrome; Lightpanda is unsupported (`tests-e2e/portal-smoke.ts`).
