# Hosted release checklist

Owner: Ted. Record the date, commit SHA, project names, regions, and evidence
links in the release PR. Never paste keys or tokens into the PR.

The state of each gate is in the [pilot gate status](pilot-gate-status.md).
A successful deployment is not release sign-off.
Ask MGR's hosted composer gate (#329) has its own runbook: [Ask MGR hosted verification](ask-mgr-hosted-verification.md).

## Before the pilot starts

These are not needed for each release (owner, 2026-12-26). Prove them on the release
the pilot starts with:

- Every pilot blocker in the [pilot gate status](pilot-gate-status.md) record is done (#311).
- The ordering walkthrough fixes (#304 and #305, both closed) are retested.
- The in-scope [connected jobs](pilot-gate-status.md#owner-decisions-2026-09-18)
  (J01, J02, J06) are retested.
- The [pilot scorecard](pilot-scorecard.md) Part A is signed off (#729).

## Every release

- `main` CI is green on the release SHA.
- If the release has a migration, a [backup is taken](restore-backup.md#take-a-backup)
  and the schema change is reviewed.
- The deployment to go back to is named (gate B3).
- After the release, the [hosted smoke](#hosted-smoke) result is recorded.
- Ted has approved hosted Supabase provisioning, Vercel provisioning, and the
  deployment. Approval of one does not imply the others.
- Run `bun audit --json` and `bun audit --prod --json` on the final lockfile.
  Record the release SHA, Bun version and both exit statuses in the release PR.
  Use `bun why <package>` to identify the affected versions and their parents.
  Distinguish installed tooling from code used at runtime. For each remaining
  advisory, name the owner, decision and condition for reopening it. Repeat
  after any lockfile change: a result holds only for one lockfile on one date.

## Dependency hygiene — 2026-10-30 (#1667)

Never call a release advisory-free. `bun.lock` with `bun@1.3.10` is the install
authority; `package-lock.json` is ignored.

The owner approved these exact root `overrides`. Keep both.

| Override | Fixes | Reached through |
| --- | --- | --- |
| `katex` 0.19.0 (2026-10-16, #934) | [GHSA-238p-pmpm-9mq7](https://github.com/advisories/GHSA-238p-pmpm-9mq7), affecting ≥0.11.0, <0.18.2 | `@lobehub/icons` → peer `@lobehub/ui` → `remark-math` → `micromark-extension-math`. The pin is above that parent's `^0.16.0` range |
| `follow-redirects` 1.16.2 (2026-11-01) | [GHSA-mrwp-f3q8-3g9p](https://github.com/advisories/GHSA-mrwp-f3q8-3g9p), sensitive headers sent across realms on a redirect | `@chat-adapter/slack` → `@slack/web-api` → `axios` (production) |

- The KaTeX pin is global because Bun 1.3.10 does not support nested overrides.
  Remove it only when every parent requires a fixed range and a fresh audit shows
  the vulnerable copy cannot return.
- Remove the `follow-redirects` pin only when the upstream dependency floor
  excludes the vulnerable versions. When another advisory appears, look for a
  newer patched version instead of dropping the pin.
- `shadcn` is a component CLI and not a dependency: `bunx shadcn` runs it when needed.
  Its one stylesheet is copied to `app/shadcn.css`. The owner approved this on
  2026-12-26. The `fast-uri` and `systeminformation` overrides went with the package.
- After an override changes, run `bun install --force --frozen-lockfile`, then
  `bun why <package>`. An ordinary or frozen install can keep the obsolete nested
  directory, so the lock alone does not prove which module a process loads.

The production advisory repairs update existing transitive packages within their
parents' declared ranges. They add no dependencies or overrides and preserve both pins.

| Locked package | Fixed advisories | Reached through |
| --- | --- | --- |
| `axios` 1.23.0 | [GHSA-6746-99mh-37fc](https://github.com/advisories/GHSA-6746-99mh-37fc), [GHSA-26pv-57r2-4g6r](https://github.com/advisories/GHSA-26pv-57r2-4g6r) | Slack's `@slack/web-api` |
| `es-toolkit` 1.54.0 | [GHSA-mc5p-3gj7-h877](https://github.com/advisories/GHSA-mc5p-3gj7-h877) | LobeHub icons and their UI peer tree |
| `parse5` 8.1.1 | [GHSA-wp8c-jm64-5g84](https://github.com/advisories/GHSA-wp8c-jm64-5g84) | Streamdown and LobeHub, through `hast-util-raw` 9.2.2 and `hast-util-from-html` 2.1.0 |

The HTML utilities adopt parse5 8 upstream, so no major-version override is needed.
Retest malformed assistant HTML as well as ordinary markdown when updating them.
Axios 1.23.0 now requires `follow-redirects` `^1.16.2`, meeting the upstream-floor
condition for removing that pin. This repair preserves it as requested; removal
requires the owner's approval.

Re-review reachability before any of these. If a vulnerable API becomes
reachable, patch or remove that path before enabling it.

- Passing request input to development tooling (ESLint and its glob packages).
  `braces` 3.0.3 ([GHSA-vfj7-8cjw-p6xm](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm))
  had no patched release when reviewed and is still in the lock. `minimatch` 3.1.5
  ([GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249)) is still
  nested under three ESLint plugins; the fix, 11.0.1, is a major-version override the
  owner has not approved. Keep untrusted globs and brace patterns away from
  both.
- Enabling math rendering, accepting KaTeX renderer options, or changing the deep
  SVG imports in `components/mgr/ai-model-icon.tsx` to a `@lobehub/ui` barrel.
- Changing the Slack client's configuration, transport or custom headers. The
  installed client sets `maxRedirects: 0`.

Owner dispositions (#1667):

- **Provider icons:** keep the deep SVG imports. Local SVGs could remove the
  unused `@lobehub/ui` peer tree, but need license preservation and a visual
  check of every provider mark.
- **Icon and primitive overlap:** keep Lucide in shadcn primitives and
  `sort-head.tsx`, Hugeicons in the product wrapper, and both Radix and Base UI
  primitives. The overlap is not a bug. New parts use Base UI.
- **License:** keep AGPL-3.0-only and the current repository visibility. Only a
  future owner request changes that.
- **Frozen hosted install:** done. `vercel.json` has installed with
  `bun install --frozen-lockfile` since #2185 (2026-12-18). The owner had declined
  that change in #1667.

## Provisioning

1. Production is the only Supabase project; the owner decided on 2026-11-12
   not to keep a Preview project (#1616). Record its name, ref, region, and
   owner; colocate Vercel functions with the database region.
2. Configure Supabase Auth site URLs, exact redirect allowlists, SMTP, and rate
   limits for Production.
3. Create/link the Vercel project and restrict Production to `main`.
4. Set environment-scoped values from `.env.example`. At minimum:
   `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`,
   `SUPABASE_SECRET_KEY`, `POSTGRES_URL_NON_POOLING`, and `APP_URL`.
   Integration credentials are added only for the approved environment.
5. Vercel Preview must hold no Production Supabase credentials. Confirm no
   secret is present in logs, browser bundles, screenshots, or PR text.

## Database and deploy

1. If the release has a migration, [take a backup](restore-backup.md#take-a-backup)
   before merging it. Record its time, commit and checksums in the release PR.
2. Review the pending schema diff against the release SHA.
   Before merging a release that includes `20261231015538_guard_legacy_slack_edits.sql`,
   [drain Slack notification workers](slack-setup.md#drain-notification-workers-before-a-migration).
   Record the drain or confirm that notification delivery is inactive in the release PR.
   Resume only previously active schedules after the compatible deployment is live
   and the release operator clears maintenance. Verify the next delivery run.
3. Deploy through the existing `vercel.json` build command. Production builds
   run `scripts/vercel-build.sh`, which pushes migrations before building.
4. Stop on any migration, build, or required-check failure; do not retry with a
   changed schema or environment under the same release record. A deliberate
   pre-push maintenance-gate refusal may be retried after completing a fresh
   operator preflight and recording its evidence; this exception does not permit
   bypassing a migration or build failure.
5. Run hosted Supabase security and performance advisors and attach sanitized
   results. Local `db lint` is not hosted-advisor evidence. Compare them with the
   [accepted findings](#accepted-advisor-findings).

### Required maintenance cutover for the December 31 upgrade

Owner: Ted. This upgrades the old `3b272d22` application to the final reviewed
release, including the coordinated keg and invitation fixes. It is not a
rolling deployment. No agent may execute these hosted steps.

Before merging the release, block Vercel traffic at the edge, including every
old deployment URL and alias, API requests, server actions, invite acceptance,
keg operations, webhooks and automation bypasses. Disable hosted job schedules,
cancel pending runs, pause Square sync/retries, and stop direct PostgREST callers.
Wait for already-started functions, deferred work and database transactions to
finish. Confirm the drain in Vercel runtime logs and `pg_stat_activity`; an idle
HTTP connection is not proof that a job has finished.

In Supabase's Data API integration overview, turn **Enable Data API** off.
Do not pause the database: the migration connection must remain available.
Do not change managed role logins, kill sessions, alter grants or skip migrations.
Keep this external fence in place until the recovery procedure below permits
reopening. Deployment success or failure must not change it.

Production runs `scripts/release-cutover.ts` before `supabase db push`. It reads
the actual target's migration history. Initial incompatible versions are
`20261231185110`, `20261231185120`, `20261231185121` and `20261231185210`.
The gate stays active through
`20270101210301`, `20270101210600`, `20270102040100` and `20270102040200`,
including retries after the portal/Square migrations have committed. It refuses
the cutover if the ending migrations are missing from the checkout. After both
ending guards are applied, routine deployments need no special record.

On the operator's workstation only, set `MGR_RELEASE_CUTOVER` with the owner and
five operational confirmations below. With the production migration URL and
canonical project URL set, run `bun scripts/release-cutover.ts --prepare`.
This read-only preflight needs an operator-side `SUPABASE_ACCESS_TOKEN`; never
put that token in Vercel. It checks the supported Management API configuration
(`GET /v1/projects/{ref}/postgrest`, `db_schema` exactly empty), then prints the
production-build record. Do not publish that output until all confirmations
are true. It contains these fields:

- `digest`: deterministic SHA256 of sorted migration filenames and bytes.
  Preparation and production compute the same value without Git metadata.
  A changed migration manifest requires fresh preparation.
- `dataApiDisabled`: supplied by the operator-side Management API verification.
- `databaseTarget`: hostname, port, database and username from the migration URL,
  without password. The verifier also checks direct-host or pooler-username project
  identity against the public project URL.
- `supabaseUrl`: exact production `NEXT_PUBLIC_SUPABASE_URL`.
- `pending`: sorted array of **all** unapplied migration versions, not just
  the named incompatible versions.
- `expiresAt`: preparation sets a 30-minute validity window.
- `owner`: the operator recording the evidence in the release PR.
- `oldDeploymentsBlocked`, `jobsDrained`, `squarePaused`,
  `directCallersStopped`, `activeTransactionsDrained`: literal `true`,
  only after the operator has established each fact.

Set the record on the production build only. If automatic Git deployment starts
before the record is ready, the build must fail; redeploy the same reviewed tree
after completing the gate. Never invent a record to get a build through.
The digest binds the immutable migration release, not application source;
record the reviewed application SHA separately in the release PR.

Hosted Supabase needs its project CA PEM in `MGR_RELEASE_DATABASE_CA`, in both
the operator and Production build environments. Keep it configured for every
subsequent Production build: history is read before the cutover decision.
It retains certificate and hostname verification and overrides URL SSL options
so they cannot discard the supplied CA. See the ongoing requirements in
[hosted configuration](hosted-config.md#runtime-and-auth-settings).
Never disable certificate verification to get through the gate.

The build also makes a negative reachability probe of the zero-row
`breweries?select=id&limit=0` table endpoint (not the public-key-forbidden
OpenAPI root), using the existing public
key and public profile. Only 404, 406 or 503 passes this secondary check;
successful responses, authentication errors, redirects and timeouts fail.
A negative response does not establish maintenance: the operator-side Management
API verification establishes disablement. No exact platform error wording is
assumed. Neither control has been exercised against Production by this change.

These checks do not establish job drain or edge protection.
Those remain explicit owner confirmations, not automated assurances. Verify that
the migration URL and public project URL identify the same production project.
The script does not provision maintenance or restore traffic.

While fenced, apply every migration and build the compatible application.
The fence covers buyer question-date reads, stale portal draft saves/checkouts,
the Square multi-location retry between the two resume migrations, and old keg
and accept-invite domain calls. Never infer a stale cart baseline or restore
buyer access to private invoice columns to avoid maintenance.

On migration failure, build failure, canceled deployment or failed smoke, leave
Data API disabled, edge traffic blocked and jobs stopped. Inspect which immutable
migrations committed; retry only a reviewed compatible build or forward fix.
Never promote the old `3b272d22` app against the changed database. A rollback
candidate must include the new portal baseline and invoice readers, Square resume
contract, and current keg/invite callers. Backup restoration is a separate,
owner-approved recovery with an accepted data-loss window.

Before reopening, verify every migration applied, the deployed SHA/tree and all
required checks. Permanently retire incompatible deployment URLs and disable
their jobs so they cannot return when the project block is removed. Restore Data
API only with edge access still restricted to the compatible candidate. Run the
hosted smoke, including draft reload/save/place, question dates, a partial Square
retry over more than ten locations, and keg/invite flows. If smoke fails, disable
Data API again and keep public traffic blocked. Only after a pass may Ted reopen
public traffic and resume jobs on that compatible deployment. Record each step,
evidence, rollback candidate and operator in the release PR.

Normal development and preview builds do not run this production gate.
The external fence must not be removed on a failed upgrade, even after the
ending guards commit. A record expiring does not restore any external service.

### Fresh-project bootstrap

A missing migration-history table always refuses automated deployment and
`--prepare`. Its absence does not establish that the database is empty.
Do not fabricate a maintenance record or create an empty history table to
work around this refusal.

For a genuinely new project, Ted must approve and perform bootstrap before
connecting any application, API caller or scheduler. Confirm the exact project
ref and database target, keep Data API disabled, and inspect the database for
existing MGR domain tables, functions and business data. Record the inspection
and approval in the release record. If any MGR objects or data already exist,
stop: recover the trusted migration history or restore the reviewed backup
instead of treating it as a new project.

Only after confirming a new, empty target, Ted may apply the final reviewed
migration manifest directly with
`bunx supabase db push --remote="$POSTGRES_URL_NON_POOLING" --yes`.
This is an explicit owner provisioning operation, not an automatic fallback.
It applies every migration and creates real migration history; no old app or
job may be connected during it. Verify all versions, then use the normal
Production deployment path with the continuing TLS configuration. Both ending
guards will already be applied, so no fictional old-traffic confirmations
are needed. Keep Data API and public traffic off until compatible deployment
and hosted smoke succeed. A failed bootstrap stays offline for owner recovery.

### Accepted advisor findings

Production counts are from 2026-09-18.

| Advisor | Level | Count | Assessment |
| --- | --- | ---: | --- |
| `authenticated_security_definer_function_executable` | WARN | 171 | Accepted by the owner on 2026-09-18. These are the command RPCs; each checks brewery membership itself. No narrowing |
| `rls_enabled_no_policy` | INFO | 21 | Service-role-only tables, such as `integration_tokens`, `chat_*`, `square_*`, `qbo_*` and `notification_*`. Deny-all by design |
| `auth_leaked_password_protection` | WARN | 1 | Deferred: gate A2 in the [pilot gate status](pilot-gate-status.md) |
| `multiple_permissive_policies` | WARN | 129 | Performance only; not a launch blocker |
| `unindexed_foreign_keys` | INFO | 219 | Review after pilot traffic |
| `unused_index` | INFO | 100 | Expected before traffic |

## Hosted smoke

Run against Production. There is no Preview database (#1616):

- Sign in as a real invited staff user; verify session expiry and sign out.
- Complete README's login → catalog → inventory path.
- Create a customer and ship-to, invite a portal user, submit one order, and
  confirm staff can see it without crossing tenant boundaries.
- Execute one unchanged command retry and verify one effect.
- Check narrow-phone and desktop navigation, including sidebar collapse and
  modal Close.
- Connect only approved sandboxes. Verify disconnect/reconnect and a failed
  provider request without exposing credentials.
- Run chat integration-log pruning before traffic and confirm scheduled job
  ownership if chat delivery is enabled.

Record the account role, route, expected result, observed result, timestamp,
and evidence link for every check. Use synthetic brewery/customer data.

Smoke does not measure latency at pilot volumes; see the [pilot latency protocol](pilot-latency-protocol.md) (#728).

### Switch user: designated operator only

On 2026-12-21 the owner closed #2214 after a [local pass](https://github.com/energee/mgr-zero/issues/311#issuecomment-7920326694)
and chose not to run this on Production, because it holds real business data.
Run it only in an approved environment with synthetic memberships.

This check needs separate owner approval for the hosted environment, synthetic
memberships and exact writes. Do not switch into a real customer's account.
If approval or fixtures are missing, record **not run** for each affected step.
A local run, a deployed login page or a successful deployment is not a pass.

1. Confirm the live deployment's full SHA and UTC time. Follow the
   [operator prerequisites](../../README.md#platform-operator). Record the
   operator's starting account privately. Pick a Sales-only staff membership
   and a buyer with one customer account in the approved test data.
2. From **Me → Switch user**, select the staff membership. Check **Today**,
   the selected brewery and the acting-as banner, including its expiry.
   Confirm Sales access without Admin controls. For the buyer, expect the
   selected customer's portal and no access to staff pages or other customers.
   Check the banner and refresh while switched in each case.
3. For both targets, check that password changes, invitations, role changes
   and integration connections are unavailable. **Me** should offer **Exit
   switch user** instead of **Sign out**. Do not try a protected write.
4. For each explicitly approved action, capture the starting state and the
   request ID privately. For example, change only the staff member's personal
   **Gravity unit**, or save a buyer **draft** for one test item without
   placing it. Verify the result in the product and check for unrelated changes.
   Follow the README audit join to verify operator, target, brewery, command
   and request ID. An attempted command alone does not prove the change succeeded.
5. After each target, select **Exit switch user**. Refresh and verify the
   original operator and account, with no acting-as banner. Then sign out as
   the operator. Refresh a protected page and confirm it requires sign-in.
   Sign back in as the operator and confirm no target context returns.

Post separate staff and buyer results on [#311](https://github.com/energee/mgr-zero/issues/311).
Include the environment, SHA, time and pass, fail or not run for scope,
protected settings, action and attribution, exit and sign-out. Keep identities,
request IDs, logs and screenshots private.

## Rollback and recovery

- Application-only failure: promote the previous known-good Vercel deployment
  only after confirming its code is compatible with the current schema.
- Backward-incompatible database failure: stop writes and prefer a reviewed
  forward fix. Restore the identified backup only when the owner accepts the
  data-loss window and the restore has been rehearsed.
- Credential exposure: disconnect the integration, rotate the affected secret,
  invalidate sessions/tokens where supported, and preserve sanitized incident
  evidence.
- Record the decision, operator, timestamps, affected environment, data-loss
  window, verification result, and follow-up owner.

## Release sign-off

- Required CI checks and production build passed on the deployed SHA.
- Hosted advisors have no unowned launch blocker.
- Hosted smoke passed in Production.
- Backup/restore owner, rollback-compatible deployment, integration owners, and
  scheduler owners are recorded.
- Open deferrals name an owner and trigger; none can affect stock, money,
  tenancy, authentication, or recovery truth in the released pilot.
