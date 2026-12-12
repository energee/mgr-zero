---
name: browse
description: Drive a browser against the running app — view a page, click through a flow, screenshot, read console errors, or verify a UI change actually renders. Use for the AGENTS.md step-4 eyeball check, for reproducing a UI bug, or whenever you need to see what a customer would see. Wraps `agent-browser`, the repo's only browser tool; never use `mcp__claude-in-chrome__*`.
allowed-tools: Bash(bunx agent-browser:*), Bash(agent-browser:*), Read
---

# browse

`agent-browser` (a devDep, `node_modules/.bin/agent-browser`) is the only browser
tool in this repo. In each worktree, first run:

```bash
bun install --frozen-lockfile
bunx agent-browser install
```

The locked npm tarball (version in `bun.lock`) includes the native CLI binaries; Bun checks its
recorded SHA-512 integrity. Its postinstall is deliberately **not** trusted:
never run it or `bun pm trust agent-browser`, because its fallback downloads a
GitHub release binary without a checksum. `install` above prepares Chrome, not
the CLI binary, and is not a digest verifier. It fetches upstream Chrome for
Testing's Stable metadata and downloads Chrome unless that version is cached.
See README's CI provenance notes for this remaining vendor download limitation.

Its instructions ship with the binary and are version-matched, so read them live:

```bash
bunx agent-browser skills get core --full
```

Then follow that guide. Repo-specific rules on top of it:

1. **Always pass `--session <name>`**, with `/` turned into `-` — agent-browser's
   daemon fails to start on a name containing a slash, and every branch here is
   `type/name`:
   `S=$(git branch --show-current | tr / -)` then `bunx agent-browser --session "$S" …`.
   Sessions isolate cookies/tabs; without one, parallel `.agents/worktrees/<branch>`
   runs share a browser and log each other out.
2. **Target the port `next dev` actually printed, not 3000.** `bun run dev`
   (`scripts/dev.sh`) gives the main checkout 3000 and each
   `.agents/worktrees/<name>` a fixed port, `3200 + cksum(<name>) % 800`;
   `bun run test:e2e` runs its own `next dev` on 3100. On a rare hash clash Next
   silently takes the next free port (`⚠ Port … is in use by process …, using
   available port …`). Browsing the wrong one renders another worktree's tree, so your change
   reads as "not applied" when it applied fine. Read the port off the dev server's
   own output, or `lsof -a -p "$(lsof -ti tcp:3000 | head -1)" -d cwd` to see whose
   checkout owns it. Log in via the dev accounts in `README.md`.
3. **Close your session when done:** `bunx agent-browser --session "$S" close`.
   Stop only your own dev server, by its port: `lsof -ti tcp:<port> | xargs kill`.
   Never `pkill -f "next dev"`; it kills every parallel session's server.
4. **Prefer `snapshot` → `@ref` clicks** over guessing CSS selectors.
   Prefer `get text <selector>` / `eval` over screenshots when you need a
   value, not a look. `get text` needs a selector; `get text body` reads the
   whole page. The page URL is `get url`; plain `url` is not a command.
   A failed command prints `✗ …` or a usage line on stderr and exits 1.
   A blank page prints an empty line and exits 0. So read the exit code, and
   never discard stderr (`2>/dev/null`): that turns every error into silence
   that looks like a blank page.
5. Lightpanda is not a supported engine here (see `tests-e2e/portal-smoke.ts`);
   stay on the default Chrome.
