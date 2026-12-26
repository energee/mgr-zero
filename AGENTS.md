<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# MGR — agent guide

Multi-tenant brewery operations SaaS: Next.js App Router + Supabase (Postgres,
Auth, RLS). Production holds the brewery's real business data (owner,
2026-12-21, #311), so treat it as live. The release is still not signed off
(`docs/operations/pilot-gate-status.md`). Any deploy or hosted-infra change is
ask-first (Authority below). Read this file, then follow the routes below just
in time — don't preload everything.

## Negatives (ranked; an earlier one wins a conflict)

Each one has cost a revert or a rework here before.

1. **Don't over-engineer.** No abstraction with one caller, no option or
   config nobody asked for, no modeling of cases the request did not name.
   Ship the simple version and ask about the rest. (An over-modeled
   price-group design and a label plan had to be cut back.)
2. **Don't reinvent.** Before writing a helper, component, query, table,
   trigger, or validator, search for one that exists (`lib/mgr`,
   `components/mgr/e.tsx`, `supabase/migrations`) and say what you found.
   A second copy is a defect.
3. **Don't write code Haiku can't explain.** After one read, a smaller model
   should be able to say what a function or doc paragraph does and why. If
   it can't, split or rename it. For prose: one idea per sentence, one
   concept per table row. The check, run in step 5 beside `/simplify`: give all
   changed functions to one Haiku subagent and ask for two sentences each on
   what and why. A wrong or hedged answer is a finding.
4. **Don't trust one search or truncated output.** Try a second pattern
   before calling code unused or missing. Read status from the exit code,
   `git status -sb`, or `gh pr checks <n>`, never from `| tail` or `| grep`.
   Read hashes, trailers, and merge state from `git` or `gh`, never from
   memory. (A truncated grep removed shadcn; `| tail` hid a failed push;
   `| grep` hid a red test run; a cited hash and a trailer claim were wrong.)
5. **Don't swallow errors or add silent fallbacks.** Let the failure reach
   the caller, or write why the fallback is safe.
6. **Don't expand scope.** No drive-by refactors; moves and renames follow
   Authority below.
7. **Don't edit YAML, JSON, SQL, or TSX with `sed`.** Use an editor tool or
   a script, and parse-check YAML before committing. (A `sed` edit dropped a
   workflow key; a column-0 line made YAML invalid.)
8. **Don't act on an assumed target.** Orient first (Operating loop step 0),
   and name the diff range (`origin/dev..HEAD` for work PRs) before a review.
9. **Don't file an issue unsearched.** Run
   `gh issue list --state all --search "<keywords>"` first and report
   duplicates.
10. **Don't merge until checks are green.** (A view without
    `security_invoker` merged red and broke main.)
11. **Don't leave review findings open.** Fix every one, or give a reason for
    each you skip.
12. **Don't filter in the page.** Put the predicate in the query; see the
    pre-implementation gates in `.agents/ARCHITECTURE.md`.
13. **Don't relay a subagent's claim unchecked.** Confirm its commits with
    `git log` and its files with `git status` before reporting. Reviews use
    read-only agents. (A subagent claimed commits that did not exist; a
    "read-only" reviewer left test files behind.)
14. **Don't use a bare `git stash`.** Every worktree shares the stash;
    make a WIP commit instead. (Parallel agents swapped changes through it.)
15. **Don't guess between two readings.** If a request reads two ways,
    restate it in one line first. A request to explain gets an explanation,
    not a code change.
16. **Work PRs target `dev`. Only humans merge releases.** Start work branches
    from `origin/dev`. On explicit user request, a local agent may open a
    release PR (`gh pr create --base main --head dev`) and must stop there.
    Bots and GitHub Actions, including the `@claude` workflow, target `dev`
    only. Agents and automation must never push to `main`, merge into `main`,
    or enable auto-merge on a PR targeting `main`, even with administrator
    credentials. Only a human administrator may manually merge the release PR.
    That merge deploys production.
17. **Don't chain a check with a commit or push.** Never put a test, lint, or
    grep in one command with `git commit` or `git push`; run checks as
    separate steps and gate on their exit codes. (Failing tests were pushed
    twice because a later grep in the chain succeeded.)
18. **Don't act on a PR's remembered state.** Before acting on or pushing to
    a PR, read it live: `gh pr view <n> --json state,mergedAt,headRefName`,
    and push fixes to that PR's own head branch.
19. **Don't merge the PR base by hand.** Never GitHub's "Update branch"
    or a plain merge of the base; `scripts/land-pr.sh` does that merge and
    regenerates `supabase/migrations.lock.json`. ("Update branch" corrupted
    the lock.)
20. **Don't touch an unnamed database.** Before a backup, import, or reset,
    name the target (dev `:54342`, test `:54352`, or hosted) and confirm it
    with `bash scripts/native-db.sh status`, `docker ps` or the URL. (A
    test-stack database was backed up instead of dev.)

## Live UI development

The live application is the UI source of truth. Start at the route or trigger,
follow its authorized queries and commands, and change the existing form or
view. Keep product rules in their current owners. Never invent missing data or
permissions. Record unresolved product or schema decisions in the relevant plan.
Before writing markup, pick controls from `.agents/ARCHITECTURE.md` "Choosing a
screen control"; lint rejects native selects and number inputs in product screens.
Preserve responsive layout, accessibility, validation, request IDs, busy states and
error recovery.

For a UI-only change (no schema, RPC or command change), run affected tests,
`bunx tsc --noEmit && bun run lint`, inspect the real page on phone and desktop
(step 4), and run `bunx vitest run tests/mgr-screens.test.ts tests/theme-contrast.test.ts tests/docs.test.ts tests/api-docs.test.ts tests/guide-anchors.test.ts tests/purchasing-view.test.ts`.
Use the local seeded accounts in README only on a demo database. Never run
`scripts/seed-dev.ts` on shared dev containing a production copy, even from an
older branch. Test roles at the actual authorization boundary, not by simulating
what a user is allowed to see.

## Where to look

| Task | Read first |
| --- | --- |
| Any code change | `.agents/ARCHITECTURE.md` — ownership map and the five iron rules |
| Finding where something lives | `.agents/codemaps/architecture.md` (request flow, HTTP routes, services, page pattern) and `.agents/codemaps/data.md` (tables, relationships, views) |
| Setup, ports, dev login, env vars | `README.md`; operator runbooks (Slack, order email, hosted config and region, backup and restore, retention, page and save latency) in `docs/operations/` |
| Any customer-visible screen, action, field, option, permission, result, error, or correction flow | `content/docs/index.mdx` (served at `/docs`), which links `staff-guide.mdx` and `portal-guide.mdx`; update the applicable guide with the behavior |
| Schema / migration work | `.agents/ARCHITECTURE.md` conventions, then `.agents/superpowers/specs/2026-08-31-mgr-schema-design.md` (tables) and `2026-08-31-mgr-schema-decisions.md` (why) |
| Brewing/TTB domain rules (units, loss, removals) | `.agents/superpowers/specs/brewing-domain.md` |
| Why v1 (`~/Repos/mgr`) was left behind | `.agents/superpowers/specs/2026-08-31-mgr-v1-review.md` |
| Product intent, what a slice is | `.agents/superpowers/specs/2026-08-30-mgr-slice1-core-orders-design.md`; order decisions by number: `2026-08-31-mgr-slice1b-orders-design.md` beside it |
| Outside agents (MCP, proposals, session log, evals, readiness scorecard) | `docs/plans/agent-access.md`; turning them on for hosted: `docs/operations/agent-hosted-setup.md`; public explainer: `content/docs/how-mgr-works.mdx` |
| Plan for a shipped or in-flight feature | `docs/plans/<feature>.md`, one file per feature; the PR body names its plan |
| Older design detail (brew record, packaging, delivery, receiving, pricing, compliance) | `.agents/superpowers/specs/` and `plans/`, one dated file per topic |
| UI layout, navigation, input model (chat + forms) | The live route in `app/`, its form and `components/mgr/views/`; `lib/mgr/nav.ts` owns navigation; why the layout is this way: `.agents/superpowers/specs/2026-08-31-mgr-ui-layout-plan.md`; cutover decisions: `docs/plans/screen-inventory-retirement.md` |
| Chat notifications (Slack today, provider-neutral design) | `.agents/superpowers/specs/2026-09-01-mgr-chat-notifications-design.md` |
| Dreaming audit kit, calibration, dashboard | `scripts/dreaming/README.md`; the dream that writes these logs: `.agents/superpowers/specs/2026-08-31-dreaming-design.md` |
| What's done | `.agents/PROGRESS.md` (dated log) |
| What's next | `TODO.md`; in flight is the open PR list |
| Past decisions and lessons | `.agents/MEMORY.md` |
| Simplifying recently modified code without behavior changes | `/simplify` in Claude Code, which does not run the Haiku check (Negative 3); Pi's `.pi/prompts/simplify.md` does |
| HTTP API / command-docs sync | `.agents/agents/http-api.md`; the reference is `content/docs/api/`, served at `/docs/api`, its operations generated by `bun run docs:api` |
| Next.js APIs | `node_modules/next/dist/docs/` |
| Driving a browser (view the running app, reproduce a UI bug, E2E) | `.agents/skills/browse/SKILL.md` — wraps `agent-browser`, the only browser tool here (never `mcp__claude-in-chrome__*`) |

## Operating loop

0. Orient first: follow `.agents/skills/orient/SKILL.md` (`/orient` in Claude
   Code), then continue unless it names a red flag.
1. On Apple Silicon use `bash scripts/native-db.sh start` for dev and
   `bash scripts/test-db.sh` for database suites. Native projects are shared
   across worktrees. Never start Docker on their ports. On other platforms
   use `bunx supabase start` for dev. A UI-only change needs only the pure
   files (see above).
2. Find the owner of the concept in `.agents/ARCHITECTURE.md` and change it there.
   Then design the diff `/simplify` would leave alone. Step 5 is a backstop,
   not the plan. Before the first edit, settle each of these:
   - **Reuse:** name the helper, component, query, or pattern you build on
     (Negative 2).
   - **Derive, don't store:** compute a value from state you already have
     instead of adding a field, prop, or flag.
   - **Trust the guard:** skip a check that an upstream type, guard, or
     constraint already made.
   - **Stable dependencies:** key effects and memos on values, not on arrays
     or objects rebuilt each render. (A new roles array re-flushed the
     offline outbox on every refresh.)
   - **Leave nothing behind:** no unused export or re-export, dead branch, or
     comment that narrates the session. A test asserts behavior, not its own
     write or another test's assertion.
   If `/simplify` still finds something on your PR that this list should
   have caught, name it in the PR description, so dreaming can add it here.
3. TDD: new behavior starts with a failing vitest — write it, watch it fail,
   then implement; the commit contains the test. Applies to every harness
   (Claude Code, pi, Codex, or other). Exception: UI rendering — TDD the
   logic below the component boundary; step 4 covers the eyeball check.
4. Prove it: `bun run test && bunx tsc --noEmit && bun run lint` (UI-only:
   see above; CI runs the full suite). For UI, look at the rendered page with
   the `browse` skill; tests don't cover rendering.
   A test failing on a missing column or relation usually means a stale
   test schema: run `MGR_TEST_DB_RESET=1 bash scripts/test-db.sh` before changing
   code (without the variable it resets only when the migrations changed).
   Any edit after the proof, review fixes included, voids it; re-run before
   pushing.
5. Run `/simplify` on every code change before committing, then re-run step 4's
   checks. Then give only the simplify diff to one read-only agent and ask what
   behavior it changed (identity, caching, loops, dropped data); fix any
   answer that is not "none". (Simplify passes introduced an infinite loop, a
   cache miss, and dropped offline data.) When the PR's code diff is under about
   20 lines and touches no SQL, auth or money, do this check and the Haiku
   check (Negative 3) yourself instead of starting agents. Then `git diff`: a
   stray NUL byte once made a file binary.
6. Do not edit `.agents/PROGRESS.md`, `.agents/MEMORY.md`, or `.agents/DRIFT.md`
   in a feature PR: every PR inserting at the top of the same log conflicts.
   Put the one-line progress note (and any durable decision) in the PR
   description; the dreaming workflow reads merged PRs and writes the logs on
   its own `dreaming/main` PR. Scripts read three lines of the description
   (`scripts/pr-directives.ts`, prompted by `.github/pull_request_template.md`):
   `TODO: <text>` names the open `TODO.md` item this PR finishes, and CI rejects
   one that does not match exactly one item; the literal `DOCS: none` skips the
   documentation agent, and `API: none` skips the HTTP API agent. Add
   `Closes #<n>` so a finished issue closes on merge.

CI (`.github/workflows/ci.yml`) runs the same checks plus `next build` on every
PR and every push to `main`; it is the merge gate.

## Authority

Do freely: edit code, reseed a demo database, create worktrees under
`.agents/worktrees/<branch>`. Ask before resetting the dev database: every
worktree shares it, and it can hold a copy of production.

Never edit a committed migration. `supabase db push` applies a version once and
never reads that file again, so an edit reaches CI — which builds a database
from scratch — and never reaches hosted. That is what broke `/settings`, `/menu`
and Ask MGR on live (#329, #330). A schema change is a new migration file.

- After adding one, fetch `main` with its history and run
  `bun run migrations:lock`. It pins every file's hash in
  `supabase/migrations.lock.json` for `tests/migrations-applied.test.ts`,
  keeping the pins already in `origin/main` history.
- Its timestamp must be later than every migration on the PR base:
  `supabase db push` refuses an older one.
- `scripts/check-migration-order.ts` enforces both against a trusted base ref in
  CI and `scripts/land-pr.sh`. It rejects an edit, rename or deletion of a file
  on the base, and a changed or missing lock entry. Only a migration still on
  your unmerged branch may be renamed or revised.

Ask first: provisioning hosted Supabase or Vercel, any deploy, adding a
dependency, anything that would `DELETE` production data.

Do not move, rename, or delete files outside the explicit scope of the
request. If a restructure seems necessary, list the proposed moves and wait for
approval before touching anything.

## Working files

- `scripts/worktree.sh <branch> [base]` creates `.agents/worktrees/<branch>/`, the only place for worktrees; plain `git worktree add` cannot run `vitest` or `next dev`. Pass `origin/dev`: the base defaults to the current `HEAD`.
- `scripts/land-pr.sh <pr> [--merge]` lands work PRs into `dev` only: it syncs, regenerates, proves, pushes and waits for the review and CI. One session merges at a time. Follow `.agents/skills/land/SKILL.md`.
- `.claude/settings.json` is the shared allowlist: exact proof commands and plain `git fetch` only. Never add interpreters, shells, `bun run *`, pushes, other writes, or a trailing `*` on a command whose flags can run code (`git fetch --upload-pack`). `bunx vitest run tests/*` is the one accepted exception, although `--config` still matches it (#553).
- `.agents/MEMORY.md`, `.agents/PROGRESS.md`, `.agents/DRIFT.md` are written by the dreaming PR (operating loop step 6). The other agent files are in `.agents/ARCHITECTURE.md` "Working files".

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
