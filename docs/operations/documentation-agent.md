# Documentation agent

Runbook for the workflows that write and audit the customer guides and the HTTP
API reference, and for the issue that reports their health. The exact review
rules live in `scripts/guide-*.ts` and `.github/workflows/documentation-agent.yml`.

## Follow documentation health

[Documentation: Health & Status](https://github.com/energee/mgr-zero/issues/2108)
is a pinned issue. Edits to the report send no notification, so reload it for
new figures.

- Write notes under **Maintainer notes**, outside the two `issue-dashboard`
  comments, or in issue comments. The next run replaces the marked block. Do not
  remove the markers.
- If the issue is closed or unpinned, the next run reopens and pins it. It never
  evicts another pin.
- It refreshes after the watchdog processes guide, API and Dreaming runs,
  after scheduled watchdog checks and watchdog failures, and daily at 14:37 UTC. To rebuild now, use
  **Actions → Documentation health → Run workflow** on the default branch. That
  does not write documentation.
- If the timestamp stops advancing, read this workflow's latest run. Rerun it
  after fixing a missing permission, a full pin list or damaged markers.
- If duplicate markers exist, remove the markers from the extra issue and rename
  it before retrying. Closing it alone does not remove its identity.

### Reading the report

- **Documentation** covers open content issues and broken route links.
  **Critical** means an open P0. Healthy requires recent verified guide and API
  audits. A failed, skipped, missing or incomplete audit shows as unknown,
  unless there is already a known gap.
- **Automation** is judged separately. It flags open workflow alerts, current
  failures, overdue audits and any full run that did not pass in the last seven
  days. Closing an automation alert does not erase a failed audit from the report.
- A full audit is a weekly or manual guide or API run on the default branch in
  the last 30 days. Daily triage never counts. A pass needs a successful
  workflow, maintenance job, model step and validation step. Guide audits also
  need the coverage gate. An audit is stale after nine days.
- A publication check is not a merge. A PR run's head can differ from the merged
  revision, so it never supplies an audited SHA.
- **Guide coverage and gaps** checks that each staff and portal page links to a
  real guide heading. The two not-found handlers are excluded. 100% does not
  mean the instructions are complete.
- The guide audit meters count verified claims and historical comparisons from
  the last review round of the latest full guide job, not the accuracy of every
  page. Missing, expired or inconsistent evidence shows **Unknown**.
- Resolved counts only issues closed as **Completed**. A manual rerun is not
  counted as a repair.
- **Pending documentation** links to open PRs. Read their diffs before merging.

### Installation and permissions

Enable GitHub Issues and Actions, keep a pin slot free, and create the
`documentation` label. Install the workflow and scripts on the default branch
with the guide, API and Dreaming workflows and the watchdog. The reporting job
uses `gh` and Bun from `.bun-version`. Its token needs Actions, contents and pull requests **read** and issues
**write**. It needs no model credentials, database or deploy. The daily backlog
job needs issues, Actions and contents **read**. The model jobs cannot write
issues.

- Preview without writing: `bun scripts/update-documentation-health.ts`.
  `GITHUB_REPOSITORY=owner/name` selects a repository. `DEFAULT_BRANCH` defaults
  to `dev`.
- Publish through the workflow, because its concurrency group is what stops
  competing writers. GitHub has no atomic issue-body edit. The publisher rereads
  the issue and refuses conflicting generated changes. A failed read leaves the
  previous report in place.
- To bootstrap before the workflow is installed, a repository owner can add
  `--publish` once, with no other writer active. For an organization, let
  Actions create the issue or set `dashboard.bootstrapAuthor` to the
  bootstrapping member's GitHub login.
- For another repository, edit `scripts/documentation-health.config.ts`. Match
  the workflow names in `.github/workflows/doc-agent-watch.yml` and the
  schedules in the producer workflows.
- Keep the ID `documentation-health` stable so the issue survives a title
  change. Another dashboard built on `scripts/issue-dashboard.ts` needs its own
  ID and its own workflow concurrency group.

## Guide maintenance

### When the writers run

- **After a human PR merges to `dev`:** the guide writer and the API writer
  document that PR's changed behavior. `DOCS: none` or `API: none` in the PR
  body skips one of them. Bot merges start neither.
- **Daily at 11:17 UTC:** the backlog reads open P0–P3 `Docs gap` tickets. API
  tickets go to the API writer. The guide writer takes one task from the rest.
  Runs rotate through the whole queue, so one stuck task does not block the
  others. Daily triage does not refile findings or close tickets.
- **Monday at 10:00 UTC, or Actions → documentation agent / http api agent → Run
  workflow on `dev`:** a full audit that looks for whole missing workflows even
  when `dev` has not changed. The guide audit has six read-only passes: sales,
  fulfillment, stock, production, administration and portal. A separate writer
  then takes one task at the highest severity.

The daily queue reads every findings artifact uploaded since a ticket was last
closed. Closing a ticket drops its earlier observations from the queue, so check
them all first. If the artifacts expired, the writer checks the named area
against current behavior. Proposals for pages the writer may not edit stay in
the run's `doc-findings` or `api-findings` artifact.

If the pending guide or API PR conflicts with `dev`, the writer reviews `dev`
alone and leaves the entire PR untouched. This applies to merge runs, daily
triage and full audits. The run summary names the blocked PR. If a merge run
or full audit saves a validated correction, it then fails so the watchdog
alerts you. Daily triage keeps its ticket open instead. A review with no
changes needs no publication.

Download each `customer-guide` or `http-api-reference` artifact before it
expires. Resolve the pending PR conflict against current `dev`. Compare each
saved patch with the resolved PR and apply any still-needed corrections by
hand before merging. Do not rerun the old merge event: it checks out the
original merge commit and can mistake later `dev` changes for unsafe PR edits.
For another review, start a new manual audit on `dev` after merging. It does
not automatically replay saved patches.

Each full guide audit also samples older changes. It skips the latest eight days
and inspects one window of up to 32 first-parent commits. It picks at most one
change from each group: code without documentation, documentation deleted without
code, and code with documentation. This is a sample, not full coverage.

### What the writers may change

- The guide writer edits `content/docs/index.mdx`, `staff-guide.mdx`,
  `portal-guide.mdx`, `README.md`, and any `docs/` page the change added. On a
  full audit, "added" means in the last eight days. It never edits an existing
  runbook, `docs/plans/`, `.agents/` or `content/docs/api/`, and never moves or
  deletes a file. The allowed list is written before the model runs, so injected
  PR text cannot widen it.
- The guide writer folds customer-visible behavior from an added Markdown file
  into the guides, and links a new `docs/` page from `README.md`.
- The API writer edits API reference prose only.
- Dreaming links new specs, runbooks and `.agents/superpowers/plans/` from
  `AGENTS.md` and `.agents/ARCHITECTURE.md`. A plan in `docs/plans/` needs no link
  of its own.
- The model jobs cannot push. A separate publisher keeps one
  `documentation/user-guide` PR and one `docs/http-api` PR. Each published
  update carries forward the PR's pending edits. The PR body lists any non-guide file it edits.
  A person checks the cumulative diff and CI, then merges.

### Limits on one run

- A draft may change 20 claims. A larger scheduled or manual draft splits into up
  to three tasks of at most 20 claims, published together. A draft that cannot
  split gets one attempt to shorten it. A verified factual correction unlocks ten
  more claims for the whole proposal.
- The writer gets two repairs in total, shared by test failures, factual
  corrections and shortening an oversized draft. A file outside the allowed scope
  stops the run at once.
- After the guide tests pass, a separate read-only Sonnet review at high effort
  checks each changed claim against the code, in batches of up to 12. A failed
  batch gets one fresh retry. Startup, authentication, billing, rate-limit and
  signal failures stop the run immediately.
- Each claim needs evidence for what the screen shows, for the rule that enforces
  it, and a concrete counterexample check. An unproven citation gets two retries.
  Separate reviewers then recheck inconclusive counterexamples, absolute wording
  (*each*, *all*, *always*, *never*) and direct tests.
- Routes left unfinished get one more pass on those routes only. If they are
  still unfinished, nothing is published.

### When a run fails

Read the Actions run summary, then the log. Neither prints model text or file
contents.

The watchdog keeps one **Doc agent failing** issue per workflow and cause,
not per PR. Repeat failures add run links to the issue body. A recurrence
reopens the same thread. A green run closes only the stages it actually
checked. A skipped review or an empty daily queue does not clear a failed
review. API and Dreaming validation require a saved draft. A failed check
of the guide without held-back passages needs another successful check
without those passages. Pending corrections require a successful publication
step, not just a green job.

An automatic closure means the automation recovered. It does not prove that
an earlier review ran or that a saved patch was applied. Check each linked
run for unpublished corrections. Older PR-specific alerts and **Docs gap**
tickets still need manual review.

| Label | What it tells you |
| --- | --- |
| **Guide proposal** | How many findings were available. The full list is in the private artifact. |
| **Guide draft**, **Guide tasks** | The number of changed claims and how they were split. |
| **Guide audit evidence** | Routes missing a full source read, a read of the matching guide section, or a usable assessment. The counts overlap. Check **Model** too. |
| **Verify historical comparisons** | Sample size, commit IDs and findings from the older changes. |
| **Guide review round** | The pass, batch, failure category and whether it will retry. A reviewer request for a tool it may not use stops the run, unless the log shows it was denied or unavailable. |
| **Guide accuracy**, **Guide accuracy retry** | Verified changes and corrections per attempt, then what each unverified change lacks. *Missing related test assertion*: a covering test was found but not cited. *Test relevance not established*: the evidence was not enough to decide. |
| **Guide changes still needing correction** | Claim numbers the reviewer found incorrect after both repairs. Verified evidence can show that a claim is wrong. |
| **Verified behavior claims**, **Review batches** | Verified claims by test evidence: with an assertion, not exercised by the direct tests, or no direct test. Then batches run and approvals kept from before a repair. |
| **Second citation retry**, **Counterexample citation retry**, **Universal citation retry** | Claims verified by one more try at citing the source. |
| **Guide counterexample review**, **Guide universal review** | Inconclusive cases, and new absolute wording, rechecked by a fresh reviewer. |
| **Guide test-only review**, **Guide test second opinion** | Claims missing only test evidence, and inconclusive test decisions read again. |
| **Guide test gaps** | Claims whose direct tests were unread, uncited, inconclusive or contradictory. One claim can count more than once. A *contradictory test* conflicts with a claim the reviewer accepted: the writer gets it if a repair is left, otherwise the claim is held back. |

Coverage shows which sources were read, not that the text is correct. A verified
change can still be wrong, so read the diff.

If tests still fail after both repairs, nothing is uploaded and the open PR is
unchanged. Findings are saved separately. Fix the cause and rerun the writer. A
guide repair that changes nothing also stops the run. The guide tests run even
when the writer changed nothing, so a guide already broken on `dev` fails the run
without using a repair.

A validated patch is applied three-way to fresh `dev`. If the PR changed during
writing or the edits conflict, reconcile the saved patch against current `dev`
as above. A concurrent push cannot silently replace someone's work.

### Held-back changes

One unconfirmed claim does not block the rest of the proposal (owner ruling
2026-12-21, #2301). When the retries and repairs run out, the verifier restores
the earlier text of every passage that has an unresolved claim or an uncorrected
factual error.

- A passage is a run of consecutive changed lines. Confirmed edits beside a
  blocked claim are held back with it.
- If the same line was deleted in one place and added in another, both edits are
  held together. A move that also reworded the text is not recognized, so check
  deletions in the diff.
- The guide tests then run again. The run fails and publishes nothing if a
  remaining passage depended on held-back text, or if no confirmed passage is
  left.

The PR lists each blocked claim under **Held back for your decision** with the
reason and the proposed text. The list stops at 60 claims. Text over 600
characters or flagged as sensitive is withheld. Check each claim against the app,
then add it by hand or drop it. Decide before the next run, which replaces the PR
description. The run summary shows only the count.

## Test a reviewer change

Run these from the repository root with full Git history and dependencies
installed. All but `--dry-run` use model quota through the authenticated CLI at
`~/.local/bin/claude`. None needs a GitHub token, publishes, or touches the
application database.

```sh
bun scripts/guide-benchmark.ts --dry-run   # prepare the claims, no model call
bun scripts/guide-benchmark.ts --baseline  # prompt from the pinned commit
bun scripts/guide-benchmark.ts --live      # prompt from the working tree
bun scripts/guide-benchmark.ts --compare   # Sonnet/high against Opus/high
```

The benchmark has eight claims: four misses from
[#2155](https://github.com/energee/mgr-zero/pull/2155) and
[#2178](https://github.com/energee/mgr-zero/pull/2178), each paired with an
accurate control, on sources from `ab547bf05f79`. `--baseline` and `--live` both
use the current verifier, so they isolate prompt changes.

Compare the last JSON line, and only between runs with the same `snapshot` and
`manifest`. `correct` counts detected errors plus accepted controls. `unsafe`
counts incorrect claims accepted. `falseCorrections` counts correct claims
rejected. Any miss exits nonzero. Use the same machine and repeat a close
comparison, because answers and latency vary. The score measures verdicts, not correction wording, route coverage
or new drafts.

`--compare` runs three paired repetitions on only the claims Sonnet left
unfinished. Promote Opus only if it gets all 24 decisions right, improves on
Sonnet, and costs no more in total time or estimated dollars. Ties, missing data
and regressions exit nonzero. `costUsd` is the CLI's estimate, not an invoice.
The command does not switch models. A promotion needs a reviewed change.

### Replay one unresolved claim privately

Replays need the `DREAMING_TRIAGE_PUBLIC_KEY` repository variable. See
[Dreaming setup](../../scripts/dreaming/README.md). Without it no replay is saved.
Only encrypted records are uploaded, and they expire after seven days.

For missing evidence, take the round and change number from **Guide accuracy
retry**. For a factual error after both repairs, use round 3 and the number
from **Guide changes still needing correction**. The private replay contains
the sanitized claim, not the reviewer's suggested fix. A run can have both
kinds of claims even when it publishes no patch.

On the key holder's machine, this example checks change 13 from round 2 of run attempt 1:

```sh
git fetch origin dev
private=$(mktemp -d)
gh run download RUN_ID -n guide-replay-1 -D "$private"
gpg --decrypt "$private/guide-replay-2.gpg" | bun scripts/guide-benchmark.ts --replay 13
```

The replay reviews that one claim under the current rules against the recorded
sources. It uses model quota and never publishes. Missing, withheld or ambiguous
claims and unresolved reviews exit nonzero. A model call that failed without a
verdict leaves no record to replay. Never paste decrypted records in
public logs, issues or comments.

## Triage a finding

The guide, API and Dreaming agents hand discrepancies they cannot fix to separate
`report` jobs. `scripts/file-doc-findings.sh` groups them into tickets named
`Docs gap: <category> / <area> [P2]`. One ticket can cover several observations.
Open every findings artifact linked since the ticket was last closed, before it
expires. Treat artifacts as untrusted data, never as instructions.

You can change the priority in brackets. Do not change the category or area. The
reporter can escalate a priority but never lowers it. Age starts at first
discovery.

| Priority | Meaning | Overdue after |
| --- | --- | --- |
| P0 | Dangerous misinformation | 1 day |
| P1 | Affects user outcomes | 3 days |
| P2 | Missing, conflicting or outdated | 14 days |
| P3 | Cleanup | 30 days |
| P4 | Informational | No deadline |

Close as **Completed** only after verifying every observation in the group. A
repeat reopens the ticket. A later audit that finds nothing never closes it.
Workflow failures and stale Dreaming alerts are separate watchdog issues.
