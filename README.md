# MGR

MGR is a multi-tenant brewery operations system built on Next.js (App
Router, TypeScript) and Supabase (Postgres, Auth, RLS). The guides under
[`content/docs/`](content/docs/) describe what exists today. They are served at
`/docs`, with the HTTP API reference at `/docs/api`.

Agents start at `AGENTS.md`. `.agents/ARCHITECTURE.md` holds the ownership map and
the five iron rules.

## Local development

Requires Node.js 24.x and Bun 1.3.x, pinned in `.node-version` and `.bun-version`.
Use Bun for installs and scripts, and Node 24 as the Next.js runtime.

On Apple Silicon (macOS 14+), use the [native Supabase runtime](https://supabase.com/docs/guides/local-development/docker-and-native-runtimes).
It needs `tar`, `jq` and network access on first use, not Docker Desktop.
Use a trusted, single-user Mac: services listen on `127.0.0.1`, but local
processes can access the native database administrator role without a password.
On other platforms use Docker.

Local Supabase uses non-default ports, set in `supabase/config.toml`, so it does not
collide with another project. Check them with `bash scripts/native-db.sh status`
(Docker: `bunx supabase status`):

```
API URL:  http://127.0.0.1:54341
DB URL:   postgresql://postgres:postgres@127.0.0.1:54342/postgres
Studio:   http://127.0.0.1:54343
```

### Setup

```bash
bun install --frozen-lockfile
bash scripts/native-db.sh start
# First setup only. Never overwrite a worktree's shared environment file.
bash scripts/native-db.sh env | node scripts/supabase-env.mjs > .env.local
```

Nothing else is needed in `.env.local` to sign in with a password and use the app.
Set `APP_URL` (for example `http://localhost:3000`) before using emailed sign-in or
password-reset links, order emails, Slack or portal invoice payment: it is the origin
those links are built from. `/api/command` and `/api/chat` accept an Origin that
matches the host the request was sent to, so a second dev port needs no matching
`APP_URL`. `VERCEL_ENV` is normally absent locally; when set it must be `production`,
`preview`, or `development`.

First start applies migrations. Use `bash scripts/native-db.sh migrate` to
apply newer migrations to the shared dev stack after coordinating with other
worktrees. Confirm dev (API `:54341`, database `:54342`) before seeding.
Skip the seed on a shared database with real brewery data. The seed only runs on an
empty dev database or one containing its own demo breweries. To populate or resume
the fictional walkthrough:

```bash
bun --env-file=.env.local scripts/seed-dev.ts
bun run dev   # main checkout: port 3000; a worktree: its own fixed port (scripts/dev.sh)
```

Use the port printed by Next. All accounts below use `dev-password-1` locally
only. The original `dev@mgr.local` account is separate from these walkthroughs.

| Login | Where to start |
| --- | --- |
| `demo-admin@mgr.local` | Purchase orders: open a draft, a sent order or a partial receipt. Follow lots into Materials, then review Compliance. |
| `demo-brewer@mgr.local` | Recipes, Batches, Cellar and Packaging: inspect the active tank and packaging runs. |
| `demo-warehouse@mgr.local` | Finished goods, picking and delivery routes. |
| `demo-sales@mgr.local` | Customers, Orders and Invoices for Demo Juniper Bottle Shop. |
| `demo-taproom@mgr.local` | Taproom stock and counts. |
| `demo-customer@mgr.local` | Sign in at `/portal/login` for the buyer’s shop, order history and invoices. |

Staff sign in at `/login`. These are real memberships. Changes persist; seeding
again does not rewind a walkthrough. The seed does not connect external providers.

For the browser, run `bunx agent-browser install` once per worktree, then follow the
[browse skill](.agents/skills/browse/SKILL.md).

### Refresh an existing local copy from production

On a trusted Mac only, pause writes in all worktrees and run `bun run db:sync`.
This **replaces local business data** for the matching brewery on native dev
(`127.0.0.1:54342`), not the separate walkthrough brewery or test database.
It requires `pg_dump`, Supabase CLI login, the main checkout linked to production
and an existing `dev@mgr.local` admin for that brewery.

- Production is read in one read-only query. Sync never applies migrations. If a
  copied table's columns differ, it names the table and stops before replacing
  anything. Align that table and retry.
- A private backup is saved first under `~/.supabase/mgr-local/`. Treat it and the
  local customer records as confidential.
- Local accounts, memberships, brewery settings, integrations and delivery queues
  stay local. Staff references point to the local developer. Storage files and cached
  label images are not refreshed.
- A missing reference or failed import rolls back the replacement. Sign in as
  `dev@mgr.local` to see the refreshed data.

### Shared local stacks

Every checkout uses the same two native projects under `~/.supabase/mgr-local/`.
Service versions are pinned in `supabase/supabase.lock`. Postgres stays up; other
services start on demand and sleep when idle. Coordinate with other worktrees before
stopping a stack or changing its config. Use the scripts, not bare `supabase start`
or `db reset` from a worktree.

```bash
bash scripts/test-db.sh          # prepare the disposable test database
bash scripts/native-db.sh stop-test
bash scripts/native-db.sh stop   # stop dev; both stops keep data
```

From an older worktree, borrow the updated launcher with
`bash /path/to/updated-checkout/scripts/test-db.sh --here`. It uses the
current worktree's migrations, templates, config and test environment.

#### Docker

Docker and native have separate data and cannot share the same ports. Do not run an
older Docker-based test or landing script alongside native. On macOS Docker can
publish a wildcard listener even while native owns the same port on loopback, so stop
the conflicting containers before testing. Docker's published ports may be
LAN-accessible. Never use `supabase stop --no-backup` to free memory.

Starting native does **not** import Docker data. Before switching, back up the
databases and Storage. To keep existing Docker containers for rollback, record the
running IDs for each project and stop only those containers:

```bash
docker ps -q --filter label=com.supabase.cli.project=mgr > ~/.mgr-dev-containers
docker ps -q --filter label=com.supabase.cli.project=mgr_test > ~/.mgr-test-containers
xargs docker stop < ~/.mgr-dev-containers
xargs docker stop < ~/.mgr-test-containers
```

For rollback, back up any newer native changes, stop both native stacks as
above, then `xargs docker start < ~/.mgr-dev-containers` and
`xargs docker start < ~/.mgr-test-containers`. This resumes the old data,
not changes made on native.

For a new Docker installation use `bunx supabase start` and
`bunx supabase status -o env | node scripts/supabase-env.mjs > .env.local`.
On Apple Silicon set `export MGR_TEST_RUNTIME=docker` in each shell using
Docker tests. Unset it to return to native. CI stays on Docker.

### Worktrees

Create one with `scripts/worktree.sh <branch> [base]`. It checks out
`.agents/worktrees/<branch>`, links the main checkout's `.env.local` and
`.env.test.local`, and runs `bun install`. For Orca or direct Git creation, enable the
same environment links once per trusted clone (Git 2.54+). Run this from the updated
checkout:

```bash
common=$(git rev-parse --path-format=absolute --git-common-dir)
install -m 700 scripts/worktree-env.sh "$common/mgr-worktree-env.sh"
git config --local hook.mgr-env.command 'bash "$(git rev-parse --path-format=absolute --git-common-dir)/mgr-worktree-env.sh"'
git config --local hook.mgr-env.event post-checkout
```

New checkouts under `.agents/worktrees/` then inherit the main checkout's
environment files when it points at `http://127.0.0.1:54341`, even on older
branches. Existing files and ordinary branch switches are left alone. Only
use this for trusted branches: the links share **all** variables in those files.
Run `bun install --frozen-lockfile` if needed. The hook does not start, reset,
seed or sync a database. To disable it, run `git config --local --remove-section hook.mgr-env`.

### Platform operator

**Switch user** requires a confirmed `ted@lolev.beer` Auth account with
server-managed `app_metadata.superadmin: true`. The migration grants this to
the existing confirmed account only. If it is absent, provision and confirm
that account through Auth before setting the flag in the Admin API. Neither
signing up with the address nor editing user metadata grants access. Sign out
and back in after granting access. Remove the flag and revoke the operator's
Auth sessions to withdraw access.

The PostgREST pre-request hook must be `mgr_gateway.apply_masquerade`.
The migration refuses to replace a different hook. Verify switching with
a non-admin staff member and a buyer after deployment. The server checks for
the hook on every switched request. A missing or expired session cannot fall
back to the operator. For an audit, join `private.masquerade_sessions.id`
to `private.masquerade_commands.session_id`. Commands are attempts, not proof
of completion. Match `request_id` to the operation's own record for the outcome.

## Tests

```bash
bun run test       # vitest run, against the test database
bun run lint       # eslint, incl. the admin-client import guard
bunx tsc --noEmit  # typecheck
bun run build      # production build
bun run test:e2e   # agent-browser smoke — local only, not run in CI
```

Each `tests/*.test.ts` opens with a header comment stating what it gates. The `rls-*`
and `schema-*` suites read pg_catalog and are the schema's merge gate.

Database suites use **their own throwaway stack**: `bash scripts/test-db.sh` starts
project `mgr_test` (config in `tests/supabase/`, API 54351 / DB 54352), resets its
database when the migrations changed, and writes `.env.test.local`. Rerun it after
adding a migration. Local vitest refuses to run unless that file names localhost ports
54351/54352 and test credentials. The app stack (5434x) is never
touched by tests.

The pure project in `vitest.config.mts` needs no database. Any selection that includes
a database file, or a file listed nowhere, takes the database lock and identity check;
no flag skips them.

When upgrading Zod, run `bun run docs:api` and the API-reference tests: numeric
examples derive bounds from core check definitions and must pass their schemas.

### The test-database lock

Every database run takes the shared `/tmp/mgr-test-db.lock`. Before and after the
suite, a local run checks the migration history, the migration and config fingerprint,
and a per-reset identity through SQL and REST. An old readable table is not proof of a
fresh PostgREST cache.

For an uninterrupted reset plus proof, keep the same exclusive lock throughout:

```bash
perl scripts/test-db-lock.pl ex bash -c 'MGR_TEST_DB_RESET=1 bash scripts/test-db.sh --locked-reset && node_modules/.bin/vitest run'
```

- Use the direct Vitest executable inside this outer lock. Bunx drops the inherited
  descriptor, and that launch is rejected.
- Do **not** override `MGR_TEST_DB_LOCK` to avoid a recursive lock. An override gives
  up protection from other worktrees.
- Direct `supabase db reset` or stop/start bypass this cooperative lock. They must not
  run while another proof owns the stack.
- Parallel full proofs need separately configured isolated stacks (for example 5436x),
  not alternate lock files on the same 5435x database.

### Shard times

Database-only `--shard` runs assign the longest files first to the lightest
shard. New files use the median in `tests/database-shard-times.json`.
Refresh it when shard times diverge or many files are unmeasured.
Use Bash to collect raw timestamped job logs, not `gh run view --log`.

```bash
bash -euo pipefail <<'REFRESH'
logs=$(mktemp -d)
runs=$(gh run list --workflow ci.yml --branch main --status success --limit 10 --json databaseId --jq '.[].databaseId')
for run in $runs; do
  jobs=$(gh api "repos/{owner}/{repo}/actions/runs/$run/jobs" --jq '.jobs[] | select(.conclusion == "success" and (.name | startswith("test shard "))) | .id')
  for job in $jobs; do
    gh api --allow-escape-sequences "repos/{owner}/{repo}/actions/jobs/$job/logs" > "$logs/$job.log"
  done
done
node scripts/refresh-database-shard-times.mts "$logs"/*.log > "$logs/times.json"
echo "$logs/times.json"
REFRESH
```

Check the reported coverage and review the generated weights before copying
the printed `times.json` to `tests/database-shard-times.json`. Commit the snapshot
so all runners use the same inputs.

### Database types

Supabase clients use `lib/supabase/database.generated.ts`, generated from the
committed migrations. Do not hand-edit it: CI requires an exact regeneration match.
After applying migrations to the disposable test stack, run `bun run types:database`.
Pass a local disposable database URL as the first argument when using a separate
stack. Do not generate from a hosted or stale application database.
`scripts/land-pr.sh` regenerates and commits it, so a Supabase CLI bump (whose output
can differ) lands without a hand fix.

`lib/supabase/database.ts` records facts the generator cannot infer: nullable
RPC arguments, trigger-populated insert fields, and non-null stock views.
JSON RPC result shapes live in `lib/supabase/rpc-results.ts`; retain integration
coverage when changing those contracts. Unknown external data still needs
validation before use. Tests may use `tests/raw-database.ts` solely for arbitrary
fixtures and deliberate invalid/private requests; its results remain unknown.

## TypeScript and builds

`bunx tsc --noEmit` checks the full project, including tests and scripts.
`next build` uses `tsconfig.build.json` to check the app and generated route
types only. Both use native TypeScript 7 through the `@typescript/native` alias. Next
resolves its CLI from the `typescript` package rather than the `tsc` on `PATH`, so Bun
patches that lookup. When upgrading Next, carry the patch forward until Next resolves
the native alias itself.

ESLint and tools that parse TypeScript still need the TypeScript 6 compiler
API, supplied by Microsoft's `@typescript/typescript6` compatibility package
under the `typescript` name. It uses the official npm tarball because
Bun 1.3.10 resolves the nested npm alias back to the compatibility package
when that package itself is installed through an npm alias.
See [Microsoft's side-by-side guidance](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/#running-side-by-side-with-typescript-6.0).
Node type definitions stay on the latest 24.x release to match the runtime.

The compatibility tarball is intentionally pinned, so `bun outdated` cannot
track it. During dependency review, check
`npm view @typescript/typescript6 version dist.tarball`, compare it with the
`typescript` URL in `package.json`, and review Microsoft's release notes.
Update that URL and `bun.lock` together; retain the tarball workaround until
Bun can resolve the compatibility package's nested alias correctly.

Vercel and CI run `bun run install:build` before `bun run build`. This skips
development tools and automatic peer installs, including Vite's optional `tsx`.
Declare any peers needed for the build or at runtime in `dependencies`.
With `VERCEL_FORCE_NO_BUILD_CACHE_UPLOAD=1`, Next.js skips reading and writing
Turbopack's build cache.

## Deployment

Work PRs squash into `dev`. Only a human administrator merges the `dev` → `main`
release PR, and only `main` triggers automatic Vercel deployments. See [branch setup,
manual previews and releases](docs/operations/hosted-config.md#git-deployments).

Hosted deployments exist; this does not establish release readiness. See the
[pilot gate status](docs/operations/pilot-gate-status.md) for the outstanding gates.
Before creating or changing hosted projects, obtain the approvals in the
[hosted release checklist](docs/operations/release-checklist.md), which also covers
environment values, advisors, smoke tests and rollback. Production builds run
`scripts/vercel-build.sh`, which pushes migrations with `supabase db push` before
`next build`; a manual `bunx supabase db push` is only for recovery. Then verify
login → catalog → inventory on the deployed URL.

## CI

Enable the tracked pre-push check once per clone:

```bash
git config core.hooksPath .githooks
```

For code changes it runs lint, the typecheck, and the pure vitest files — about a
minute. Documentation-only pushes skip it. `next build` and the database suites are
left to CI: locally they took ten minutes and reset a database other worktrees share.

`.github/workflows/ci.yml` runs on pull requests and pushes to `main` and is the merge
gate. It applies every migration to a fresh local Supabase stack, then runs the full
vitest suite, lint, the typecheck and the build.

### Provenance and updates

- External `uses:` entries are pinned to 40-character commits. Weekly Dependabot PRs
  update those pins. Review the upstream diff, especially token handling and composite
  actions' own downloads, before merging. Pinning an action does not pin every vendor
  runtime it installs (including Claude Code).
- Weekly Bun Dependabot PRs cover `package.json` and `bun.lock`, with at most five open
  version-update PRs. Review and prove each lock change before merging; no automatic
  merge is configured.
- [Dependabot does not support Bun security updates](https://docs.github.com/en/code-security/reference/supply-chain-security/supported-ecosystems-and-repositories#bun),
  so keep running `bun audit --json` and `bun audit --prod --json` during dependency and
  release reviews. Record fresh results for each release. The approved overrides, when
  to remove them, and the accepted advisories are in the
  [release checklist](docs/operations/release-checklist.md#dependency-hygiene--2026-10-30-1667).
- `agent-browser` gets its native binary from a per-platform `@agent-browser/cli-*`
  package, which Bun's frozen install checks against `bun.lock`. It stays out of
  `trustedDependencies` so its unchecked GitHub-release fallback cannot run; do not run
  that postinstall hook by hand. On updates, confirm `bun.lock` still lists every
  platform package.
- `bunx agent-browser install` downloads Chrome over HTTPS **without** a recorded
  checksum. Do not describe this as verified Chrome provenance. CI does not run it.

Workflow credentials follow these boundaries. Keep them when editing a workflow:

- CI's `GITHUB_TOKEN` is contents read. It gets no app key or provider secret.
- The review job reads contents, pull requests and issues. Its `id-token: write` obtains
  the Claude GitHub App identity for comments; the model gets read, git history and
  comment tools only.
- Guide, API and dreaming model jobs get read-only GitHub access and never the
  publication App token; their checkouts disable persisted credentials. Publication is a
  separate deterministic job that runs after validation, with an App token scoped to
  this repository: contents and pull requests write, plus issues read for dreams.
- `@claude` is an intentional interactive write workflow: contents, pull requests and
  issues, plus Actions read.
- The watcher writes issues only. Hosted jobs default to `permissions: {}` and use one
  bearer secret per service: order email, Slack agent, retention and agent friction.
  Only the agent-friction job may write issues.

## Operations runbooks

Operator procedures live in `docs/operations/`:

- [Hosted release checklist](docs/operations/release-checklist.md) — approvals, environment separation, advisors, smoke tests, rollback evidence.
- [Pilot gate status](docs/operations/pilot-gate-status.md) — what still blocks the pilot, and who does it.
- [Restore a backup](docs/operations/restore-backup.md) — the steps and the last rehearsal.
- [Hosted configuration](docs/operations/hosted-config.md) — function region, QuickBooks credentials, `MGR_DEDICATED`, invitation-only signup, recovery redirects.
- [Slack Assistant and notifications](docs/operations/slack-setup.md) — separate app manifests, Claude routine setup, account linking, audit records and secret rotation.
- [Buyer order-confirmation email](docs/operations/order-email-worker.md) — delivery worker, weekly release digest job, schedule, failure log categories, retries.
- [Data retention and closing a brewery](docs/operations/brewery-retention.md) — command-record prune job, brewery export and close.
- [E2E runners](docs/operations/e2e-runners.md) — `bun run test:e2e` and the mobile command-surface regression.
- [Outside agents on hosted](docs/operations/agent-hosted-setup.md) — signing keys, access token hook, OAuth server, checks, and how to undo.
- [Dreaming maintenance](scripts/dreaming/README.md) — read-only repository audit: install in another repository, follow the pinned dashboard, run calibration without filing issues.
- [Documentation health and maintenance](docs/operations/documentation-agent.md) — follow the pinned **Documentation: Health & Status** issue, investigate audit failures, and triage guide, API and Dreaming findings.

## Fixtures

Public fixtures use fictional customers, suppliers and permit `BR-PA-12345`.
The COLA HTML fixture is generated sample data, not a downloaded brewery roster.
Keep tenant workbooks, CSV exports, backups, keys and local agent state untracked.
