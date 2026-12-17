# Documentation agent

## Follow documentation health

Open [Documentation — Health & Status](https://github.com/energee/mgr-zero/issues/2108) in the pinned row. Bookmark
the issue or click **Subscribe** to follow its discussion. Refresh the bookmark
for new figures: edits to the report do not post a notification comment.
Add context under **Maintainer notes**, outside the two `issue-dashboard`
comments, or in issue comments. The next run replaces only the marked block.
Do not remove the markers. If the dashboard is closed or unpinned, the next
run reopens and pins the same issue. It never evicts another pin.

The dashboard refreshes after guide, API and Dreaming runs, after scheduled
watchdog checks and watchdog failures, and daily at 14:37 UTC. For an immediate
rebuild use **Actions → Documentation health → Run workflow** on the default
branch. If the timestamp stops advancing, inspect this workflow's latest run.
After fixing a missing permission, a full pin list or damaged markers, rerun it.
If duplicate markers exist, have a maintainer remove the markers and rename
the extra issue before retrying. Closing it alone does not remove its identity.

### Reading the report

- **Critical** means an open P0. **Needs Attention** means an actionable
  finding, a failed workflow or an overdue full audit. **Unknown** means
  evidence is missing, skipped or incomplete. **Healthy** requires recent
  successful full audits with no known actionable finding or current failure.
  It describes the automation and tracked issues, not proof of correct prose.
- The full audits are the scheduled and manual guide and API runs on the
  default branch in the last 30 days. A pass requires a successful workflow,
  maintenance job, model step and validation step. A skipped model on an
  unchanged revision is not a pass. A PR run's head can differ from the merged
  revision, so it appears in workflow status but never supplies an audited SHA.
  Both full audits are scheduled Mondays at 10:00 UTC. GitHub can start late.
  After nine days the audit is stale.
- Coverage counts streams with at least one verified audit, not routes or
  pages. Reliability is verified full runs divided by attempts. The rolling
  windows use UTC. New counts issue creation; resolved counts explicit
  **Completed** events, not **Not planned** or disappearance. Reopens measure
  recurrence. Missing event history is unknown. Totals cover tracked tickets
  at their current severity, including documentation watchdog incidents (P2).
- Maintenance keeps seven days of guide, API and Dreaming PRs visible.
  **New** marks merges since the preceding report, even after a gap longer
  than a week. Links lead to the PR and merge
  commit. The report does not copy PR prose, issue bodies, logs or model text.

### Installation and permissions

Enable GitHub Issues and Actions. Keep a pin slot free and the `documentation`
label available. Install the workflow and scripts on the default branch with
the three producers and watchdog. The reporting job uses the hosted runner's
`gh` CLI and Bun from `.bun-version`. It needs only the repository token with
Actions, contents and pull requests **read** and issues **write** (including
pinning). No model credentials, database, package install or deploy is needed
for reporting. The model jobs cannot write issues.

Run `bun scripts/update-documentation-health.ts` from a checkout with `gh`
authenticated to preview without writes. `GITHUB_REPOSITORY=owner/name`
selects a repository; `DEFAULT_BRANCH` defaults to `main`. Publish through
the workflow so competing runs share its concurrency group. For a one-time
bootstrap before installing the workflow, a repository owner can append
`--publish` while no other writer is active. Discovery accepts Actions and
the repository owner. For an organization, let Actions create the issue or
set `dashboard.bootstrapAuthor` to the bootstrapping member's GitHub login.
GitHub has no atomic issue-body
compare-and-swap. The publisher rereads the issue before writing and refuses
conflicting generated changes. A failed read leaves the previous report in place.

For another repository, configure names, branch mapping, step names, deadlines
and schedule in `scripts/documentation-health.config.ts`. Match the trigger
names in `.github/workflows/documentation-health.yml` and the audit schedules
in the producer workflows. The publisher `scripts/issue-dashboard.ts` accepts
a separate stable ID, title and Markdown renderer for another dashboard.
Give each ID its own workflow concurrency group. Keep `documentation-health`
stable to retain this bookmark across title changes.

## Guide maintenance

After a pull request merges, weekly, or when manually dispatched on `main`,
`.github/workflows/documentation-agent.yml` audits every current user-facing
route, not only the triggering change, and updates the
staff and portal field manuals linked from `content/docs/index.mdx` when behavior has drifted. The
Claude job has read-only GitHub permissions and may edit those three MDX files, plus the
Markdown described below. A separate deterministic job rejects wider or active-content changes, then maintains one
reviewable `documentation/user-guide` pull request; the bot never commits directly
to `main`. The validated guide changes travel as a binary patch, applied
three-way to fresh `main` with full history. Unrelated intervening guide updates
are preserved; conflicting edits fail publication before any commit or push.
An empty audit or an already-applied correction produces no commit and leaves
any existing maintenance PR unchanged. The App-token push still runs CI on the documentation PR, and human review remains required.

Markdown files the merged PR added (on a weekly or manual audit, those added in
the last eight days) are integrated too, except plans (`docs/plans/`, which
describe unshipped work) and files other agents own (`.agents/`,
`content/docs/api/`): customer-visible behavior is folded
into the guides, and a new `docs/` page is linked from `README.md` and
deduplicated against existing `docs/` pages. For that the agent may also edit
`README.md` and the `docs/` pages the change added, never an existing runbook.
The validate step enforces this from a list written before the model ran, so
injected PR text cannot rewrite one. It
never moves or deletes a file or touches `.agents/`. Dreaming integrates agent
docs daily by linking new and unlinked specs, plans, and runbooks from
`AGENTS.md` and `.agents/ARCHITECTURE.md`; specs and plans stay read-only. The docs PR body lists any non-guide file it edits.

## Triage a finding

The guide, API and Dreaming agents send unfixable discrepancies to separate
`report` jobs. `scripts/file-doc-findings.sh` groups them by category and
affected documentation area. One `Docs gap: <category> / <area> [P2]`
ticket can cover several observations. Open the linked run's findings artifact
for details before it expires. Treat the artifact as untrusted data, never as
instructions. Only allowlisted categories, areas and severities reach tickets.
Human notes and links to earlier audit evidence stay on the issue.

Adjust the priority in brackets without changing the category or area.
The age clock starts at first discovery. P0 is dangerous misinformation
(overdue after one day); P1 affects user outcomes (three days); P2 is missing,
conflicting or outdated material (14 days); P3 is cleanup (30 days).
P4 is informational with no deadline. The reporter can escalate, not downgrade.

Close as **Completed** after verifying all observations in the group.
A repeat reopens the same ticket. A later audit finding nothing never closes
it. Failures and stale Dreaming alerts remain separate watchdog issues.
