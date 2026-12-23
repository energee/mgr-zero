# Documentation agent

## Follow documentation health

Open [Documentation: Health & Status](https://github.com/energee/mgr-zero/issues/2108) in the pinned row. Bookmark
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

- **Documentation** tracks open content issues and broken route links.
  **Critical** means an open P0. Other actionable gaps need attention.
  Healthy requires recent verified guide and API audits. A failed, skipped,
  missing or incomplete audit leaves documentation health unknown unless
  there is already a known gap.
- **Automation** separately flags open workflow alerts, current failures,
  overdue audits and any full run that did not pass in the last seven days.
  A successful audit does not erase earlier failures or close an alert.
  The pipeline shows the latest check results. The linked history reads
  left to right, oldest first. A publication check is not a merge.
- The full audits are the weekly and manual guide and API runs on the
  default branch in the last 30 days. Daily triage never counts as a full
  audit. A pass requires a successful workflow, maintenance job, model step
  and validation step. Guide audits also require a successful coverage gate.
  Earlier runs without that evidence count as incomplete, not clean.
  A PR run's head can differ from the merged
  revision, so it appears in workflow status but never supplies an audited SHA.
  Both full audits are scheduled Mondays at 10:00 UTC. GitHub can start late.
  After nine days the audit is stale.
- **Guide coverage and gaps** checks whether each staff and portal page
  links to a real guide heading. A detail page can inherit a parent link.
  The two not-found handlers are not tasks. A missing link needs attention.
  Even 100% cannot tell you whether the instructions are complete.
  The guide audit meters count historical comparisons and changed claims
  with verified evidence, not the accuracy of every page. They use numeric
  verifier summaries from the latest full guide job. Only the last review
  round counts. A retry adds only its outstanding items. Missing, expired
  or inconsistent evidence displays **Unknown**.
- Historical coverage counts streams with at least one verified audit.
  Reliability is verified full runs divided by finished full runs. Queued
  and running audits show as pending and do not affect rates. The rolling
  windows use UTC. New counts issue creation; resolved counts explicit
  **Completed** events, not **Not planned** or disappearance. Reopens measure
  recurrence. Missing event history is unknown. Totals cover tracked tickets
  at their current severity, including documentation watchdog incidents (P2).
  Severity bars show shares of all open tickets. New and resolved counts
  share a scale across both windows. Recovery meters count full runs that
  passed after a targeted retry or writer repair, divided by runs that
  attempted that action. A run can use both. Multiple rounds count once.
  Each GitHub run uses its latest attempt; manual reruns are not repairs.
- **Pending documentation** links to drafts and open PRs. Review the
  affected documents and their diffs before merging. **Recent maintenance**
  shows merged guide, API and Dreaming PRs for at least seven days. **New**
  marks merges since the preceding report. Line changes show what was edited,
  not whether an issue was fixed. The dashboard never copies model prose.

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
selects a repository; `DEFAULT_BRANCH` defaults to `dev`. Publish through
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

- **After a feature merge:** the guide writer traces changed behavior and
  writes missing staff and portal tasks, including access, steps, results
  and recovery. The API writer documents caller workflows. Human PRs into
  `dev` trigger both unless the body contains `DOCS: none` or `API: none`
  respectively. Bot merges do not start another writing cycle.
- **Daily at 11:17 UTC:** the backlog reads open P0–P3 `Docs gap` tickets
  in priority order. The API writer handles API issues. The guide writer
  takes one task from the remaining queue. Empty queues skip the writer.
  The read-only backlog job needs Issues, Actions and Contents read access.
  It passes only ticket identifiers, categories, areas, severity and matching
  observations from every linked findings artifact uploaded since the ticket
  was last closed. If they all expired, the writer checks the named area
  against current behavior. Closing a ticket drops its earlier observations
  from the queue, so check them all first.
  For pages outside its authority, look for proposals in the daily run's
  `doc-findings` or `api-findings` artifact. Daily triage does not refile
  findings or close tickets.
  If the pending guide or API PR conflicts with `dev`, daily triage checks
  the ticket against `dev` alone. The run summary names the blocked PR.
  Look for validated corrections in the `customer-guide` or `http-api-reference`
  artifact. The PR stays untouched. Resolve the conflict before the next
  daily pass so the writer can include the pending edits again.
- **Monday at 10:00 UTC:** both writers check for whole missing workflows,
  even on unchanged `dev`. The read-only guide audit splits the inventory
  into six passes. Sales checks customers, pricing and orders. Fulfillment
  checks picking, deliveries and invoices in a separate pass. Stock,
  production, administration and the portal follow. Each area reports
  findings without editing the guides. A separate writer handles one task
  and checks the chooser and newly added documents.
  Run either full pass now with **Actions → documentation agent** or
  **http api agent → Run workflow**, on `dev`. Rebuilding the dashboard
  alone does not write documentation.

**Guide proposal** in the run summary shows how many actionable observations
were available. A full audit picks one task at the highest active severity.
Ties rotate by workflow run number. Daily runs rotate across the entire
severity-ordered queue so one unresolved task doesn't block lower-priority
work. The complete findings stay in the
private artifact for issue reporting and daily triage, even if the draft
fails. No issue closes automatically.

**Guide draft** reports the number of changed claims. When a manual or
scheduled draft exceeds 20, **Guide tasks** shows how it split into up to
three review tasks of at most 20 claims each. A split keeps whole paragraphs,
list steps and table rows together on both sides of a replacement. Reviewers
check each task separately. All tasks publish together in one patch,
after every review finishes, without any [held-back changes](#held-back-changes).

A validation fix cannot expand the draft budget. Only a verified factual
correction unlocks ten more claims across the entire proposal, not per task.
A corrected task can contain up to 30 claims. Factual repair feedback gives
the current count, remaining space and affected guide line when available.

If the draft cannot split safely, the writer gets one attempt to shorten it
to 20 claims, even when it starts above 30. The writer receives the exact
overage and the changed line ranges, largest increases first. It must keep
required conditions and unrelated work intact. This uses one of the two
existing repairs. If the first repair introduces an overage instead, the
writer can use the last repair to shorten it. A second overage or an
over-budget final attempt stops before review. Nothing is published.

Merge-triggered drafts stay scoped to their originating PR.
The rolling guide PR keeps previous verified edits.

Each manual or weekly guide audit also checks older changes. The sample
rotates on Monday UTC. It skips the most recent eight days as of Monday,
then inspects file changes in one window of up to 32 first-parent commits.
It selects at most one change in each group: code without documentation,
documentation deletions without code, and code with documentation. This is
a sample, not a claim that all earlier changes were covered.

The historical reviewer cannot edit files. It compares each lead against
current code and documentation, including pending guide corrections.
Check **Verify historical comparisons** for the sample size, commit IDs
and finding count. No eligible changes means no historical model call.
When a change touched only one side of the comparison, the reviewer gets
a suggested current guide or matching API command file when available.
Suggestions are not evidence. The reviewer must read the relevant source
and document and cite a surviving changed path when one exists.

For each unfinished comparison, the summary distinguishes an invalid
citation from a missing successful read beside the short commit ID.
A line range or section on a citation still has to match a file read in
this checkout. One fresh pass reviews only unfinished changes.
It must read both the current source and documentation again. A failed
review or unfinished retry blocks publication, not the route checks.
Verified gaps use the existing findings and daily triage process, even if
a later check fails.

The guide writer may edit `content/docs/index.mdx`, `staff-guide.mdx`,
`portal-guide.mdx`, and the Markdown described below. The API writer may
edit API reference prose only. A separate publisher maintains one reviewable
`documentation/user-guide` PR and one `docs/http-api` PR. The model jobs
cannot push. Neither writer merges: a person checks the cumulative diff
and CI before approving and merging.

A successful model run that leaves routes unfinished gets one more pass
on those routes only. It must read their pages and matching guide sections
again and supply usable assessments. The retry counts in the summary refer
only to that subset. Completed routes and earlier findings carry forward.
A failed model run, duplicate or unexpected routes, or an incomplete retry
blocks publication. This is separate from repairing validation failures.

For a full guide audit, open the Actions run summary or search the verification
step log for **Guide audit evidence**. Each area counts routes missing:

- **Source:** a full read of every assigned page, including parallel slots.
  Partial and denied reads do not qualify.
- **Guide:** a read covering the matching section, not just a search or heading.
- **Assessment:** a usable task review for the route. Incomplete verdicts,
  blank tasks and unreported unmapped routes do not qualify.

These counts overlap. One route can lack all three. Check **Model** too:
even full coverage cannot pass without a successful model result. Read counts are tool
results, not unique routes. Compare them with the checklist reads, permission
denials and assessment counts. An absent or invalid response supplies no
usable rows. Duplicate or unexpected rows invalidate the batch. No execution
file means coverage is unknown. Missing evidence stops publication.
Diagnostics omit paths, tool inputs, file contents and model prose. Coverage
shows which sources were inspected, not that the instructions are correct.

Except for daily triage with a conflicting PR, each pass carries forward
the open PR's pending edits. Only new edits trigger publication.
The guide writer checks MDX safety, guide content and help
links even without edits. A broken baseline fails without spending repair
calls on an empty proposal. The API writer tests the regenerated reference against the
command registry and checks links and examples. PR CI repeats these checks
on the proposed merge.

After those tests pass, a separate read-only Sonnet review at high effort
checks only new guide changes against current implementation. The writer
stays at medium effort. No changes means no extra review call. Each batch
of up to 12 claims starts a separate conversation using the Claude Code
CLI installed by the writer action. Each batch must pass its own evidence
checks. If a call times out, fails or returns a malformed review, the
verifier discards that response and tries the same batch once more in a
fresh session. Completed batches do not repeat. This also applies during
a citation retry or after a repair. A second failure blocks publication.
Startup, authentication, billing, rate-limit and signal failures stop immediately.

A request for a tool outside the reviewer's permissions is not evidence
that the tool ran. The reviewer ignores the request only when a matching
error confirms the CLI denied it or the tool was unavailable. A successful
call, missing result or ambiguous rejection blocks publication immediately.
The summary names common built-in tools and groups other names as MCP or
unknown. Only successful reads can supply source evidence.

Check the run summary or the verification log for **Guide review round**.
It identifies the pass, batch, call, failure category and whether the batch
will retry. It never includes model text, raw errors or file contents.

The reviewer must cover changes and deletions. Staff and portal guide sentences and
separable clauses get their own review IDs, even in one paragraph, list step
or table row. Each guide verdict needs rendering evidence. Explicit arrow
paths trigger a navigation check. Conditions, absolute wording and retry
instructions trigger behavior checks. The reviewer adds checks for other
claims. Navigation needs distinct quotes for
the starting screen and control. Behavior needs the enforcing logic as well
as the screen. A retry keeps those requirements. The verifier checks source
types and matches quotes to successful reads. A missing or unsupported
review holds the claim back. The reviewer still judges which checks apply and
whether the evidence proves the claim, so read the proposed diff before merging.

Every behavior claim needs a concrete counterexample check: what could
make the statement false, and what happens in that case? The checklist
flags missing data, permission differences and configuration combinations.
A contradictory result requires a correction. **Guide counterexample review**
sends an inconclusive case to a fresh reviewer, one claim at a time.
The reviewer must check the original scenario and risk, read and cite the
enforcing logic again, and report the observed result. Substituting a
different case, relying on an earlier citation alone or remaining unsure
cannot approve the claim.
If a scenario is sensitive, blank or too long to replay safely, only that
claim stays unresolved. Other claims in the batch keep their results.

**Guide universal review** challenges proposed approvals for new staff or
portal statements using words such as *each*, *all*, *always* or *never*.
A separate reviewer looks for a reachable exception without seeing the
first reviewer's answer. It must read and cite the enforcing rule again.
It reassesses the direct tests, including those previously marked unrelated.
An exception requires a correction. An inconclusive check holds the claim back.
Removing an absolute statement alone does not trigger this check.

**Counterexample citation retry** and **Universal citation retry** each
give a reviewer one chance to fix a source citation after reaching a
conclusion. Only affected claims go back. The next reviewer gets the same
scenarios and outstanding tests, not the prior answer. It must read and
cite the enforcing rule again. A changed verdict or scenario outcome,
a substituted example or another failed citation blocks approval.
Each review total counts the claim only once.

A test that imports a screen or rule may exercise a different behavior.
The reviewer compares the scenario, action and assertion to each claim.
It distinguishes an assertion about a control from one about help text
that mentions the same label. A test can exercise one branch without
proving the whole claim.
A matching test needs an explanation and an actual assertion from that
file. **Missing related test assertion** means the reviewer identified a
covering test but did not cite its assertion. **Test relevance not
established** means the evidence is insufficient to decide.

The summary distinguishes verified behavior with test assertions, behavior
not exercised by the reviewed direct tests, and behavior with no direct
test match. The second category requires a full read of every candidate
matching its staged contents and a reason for each mismatch. Within one
review call, consecutive or overlapping reads can cover a large test file.
Each range must match its requested position. Gaps, denied reads and stale
lines do not count. The retry checklist gives the file length and identifies
missing assessments, incomplete reads and missing assertions. A missing
direct test does not rule out indirect coverage. All three categories still need
rendering, implementation and counterexample evidence.

The checklist links a guide section to its pages and the components they
import. It can find a control by a shared field name even when the label
comes from a different file. The reviewer cites the rendering separately
from the enforcing rule. Navigation requires both the origin and the control.

For each claim the initial review suggests up to four implementation lines,
two rendering lines and two assertions. Each suggested screen or rule lists
its direct tests. If an assertion is generic, the case title can help locate
it. The reviewer reads from the start of the case to check what the assertion
actually proves. Neither a title nor a suggested path counts as evidence.
Retries also follow fields in previously cited code back to the mapped views.

When the page calls a command by name, the checklist suggests up to three
matching handler ranges. It also points to literal RPC definitions and test
calls when available. If a public function delegates to private routines,
the checklist suggests up to three of their definitions. Dynamic names may
have no match. When implementation evidence is missing, retries also look
for guards and return statements in helpers imported by the handler.
Check the actual branch and the latest applicable definition. A location
or function signature alone does not prove behavior.
Test reviewers get likely case and assertion line numbers. These do not
replace a required full-file read or an exact assertion.

Check **Guide accuracy** in the run summary for verified changes and
corrections per attempt. A verified change can still be incorrect. Publication
requires every change to be verified and no corrections outstanding across
the pass and its retries. An incomplete verdict or unsupported citation
gets up to two ordinary citation retries per proposal. The separate
counterexample and test passes above have their own limits. Only unresolved claims
repeat. Each retry requires a separate structured decision and a reason for
every assigned claim and test file. An inconclusive decision blocks approval.
The second retry isolates each claim still missing an implementation or test
assertion citation. The reviewer traces the enforcing rule or reads the case
through the asserted outcome. Other claims run in groups of up to three.
The private read plan lists each outstanding test file once, with 300-line
read offsets and the claim IDs that need it. A file read can serve several
claims in the same call. Each claim needs its own decision and reason.

On an unchanged proposal the verifier keeps confirmed screen and rule
citations across retries. It also keeps a test decision when the reviewer
read the complete staged file and cited the assertion for a covering test.
Partial reads from different calls never combine. A changed proposal cannot
reuse this evidence.

Each newly verified screen or rule can introduce more direct tests.
When only test evidence is missing, **Guide test-only review** sends just
the changed claim, its section anchor when available and outstanding
files to a separate read-only reviewer. Test hints prioritize assertions
matching a complete bold label, even when a word is common in code.
It cannot change the factual verdict or propose new sources. A covering
decision must cite an exact assertion line from that file.

**Guide test second opinion** gives only inconclusive decisions backed by
complete reads one independent reassessment. The new reviewer must read
the full test again. Prior reasons and decisions are not supplied.
A missed read, unmatched assertion or second inconclusive decision blocks
verification. Resolving one test cannot clear a different gap.

Both test reviewers judge the draft, not a proposed correction. For a
claim about a button, a test that checks only help text does not exercise
the button. One in-scope case asserting that the button is absent can
disprove a claim that every row has it.

If the factual reviewer already rejected the draft, a fully read test
with an exact assertion against the draft supports that rejection.
The writer receives the correction and the assertion locations together.
This does not approve the proposed fix. The revised text must pass review.

If the factual reviewer accepted the draft, a **contradictory test**
blocks approval. It can use a remaining writer repair only when the
reviewer read the entire staged test and cited an exact assertion in it.
The writer gets the guide location, implementation paths and matching test
line numbers privately. It checks the scenario against the implementation
before editing. A conflict is not a verified correction and does not expand
the claim budget. The revised draft must pass validation and accuracy review
again. If the conflict remains after two repairs, the claim is
[held back](#held-back-changes) and the confirmed passages publish.
The combined retry total counts each change once.

**Second citation retry** reports newly verified changes separately.
**Guide accuracy retry** reports
the combined result. Neither retry spends a writer repair. Retrying a
failed reviewer call is separate from both budgets.
The summary identifies each gap by number and lists the missing evidence,
not the source or reviewer text. **Guide test gaps** counts affected claims
once per reason, even if several tests lack the same evidence. Counts can
overlap. Missing or duplicate assessments and blank reasons need a fresh
test decision. Unread, partial or mismatched reads do not establish coverage
of the staged file. An unavailable staged file cannot establish absence.
A missing assertion means the reviewer identified a covering test but did
not cite its assertion. Test paths stay in the private review inputs.

The private retry checklist adds excerpts
around matching citations, up to ten lines per claim. When a behavior claim has only screen evidence, the
retry follows matching fields from the screen through up to three TypeScript
import steps, including view models and helpers. Only staged files supply
leads. The reviewer must still cite the rule that
enforces the behavior as well as the screen. The reviewer selects a supplied
line by its claim-specific reference or reads the source directly.
For example, `C7-ui1`, `C7-rule1` and `C7-test1` identify the first screen,
implementation and test excerpts for claim 7 in the current checklist.
The verifier checks the returned checklist against its private copy and
looks up the original path and quote for that change. A reference from
another change is invalid. For other evidence the accuracy reviewer can
locate files by name with Glob and read them with Read. It cannot use
Grep because search snippets do not establish a verified file read.
Sensitive lines are omitted. Unverified reviewer quotes are never proof.
Unresolved evidence after the retries and test check holds the claim back. If the review also confirmed a
factual error, the writer can still correct it within the existing repair
limit. The writer never receives tentative corrections for unresolved
passages. Without a confirmed error, the confirmed passages publish.

A factual discrepancy sends the writer private
feedback with the affected document, source paths and correction. The writer
checks that advice against the code. A guide repair that changes nothing
stops the run. After a repair, tests run again. The reviewer checks changed,
new and previously unresolved claims. Within the same run, a verified
approval can carry over if the claim, its heading and surrounding block,
and the application and test sources are unchanged. A renumbered claim
does not inherit another claim's approval. Deletions and ambiguous matches
get a fresh review. The summary counts retained approvals separately.

#### Held-back changes

One unconfirmed claim does not block the rest of the proposal. When the
retries and repairs run out, the verifier restores the earlier text of every
passage with an unresolved claim or an uncorrected factual error. A passage
is a run of consecutive changed lines, so confirmed edits beside a blocked
claim are held back with it. If the same line was deleted in one place and
added in another, both edits are held together. A move that also reworded the
text is not recognized, so check deletions in the diff. The guide tests then run again. If a remaining
passage depended on held-back text, such as a link to a new section, the run
fails and publishes nothing. It also fails when no confirmed passage is left.

The documentation PR lists each blocked claim under **Held back for your
decision** with the reason and the proposed text. The list stops at 60 claims. Text over 600 characters or
rejected by the private replay's sensitivity filter is withheld. Check each claim against the app,
then add it by hand or drop it. The next run replaces the PR description, so
decide before then. The run summary shows only the count.

Test failures and factual discrepancies share a limit of two repairs to
the proposed documents. For failed tests the writer sees the failing check, selected test names
and locations, and the proposed filenames, not the full test log. The writer
cannot run commands or edit tests or application code. Each repair must pass
the same checks from the beginning, including regeneration for the API.
A passing first draft needs no repair run. A file outside the allowed scope
stops the run immediately. On merged PRs, the Claude action can restore its
configuration from a newer `dev` during drafting or repair. When it matches
the fetched `dev` copy exactly, the writers put the merged revision's files
back before validation. Other configuration edits still stop the run.

If the documentation tests still fail after both repairs, the workflow fails without uploading a patch or
changing the open PR. Findings are saved separately. Follow the failed run
link on **Documentation: Health & Status**, inspect the failing check in
Actions, and rerun the writer once the cause is fixed.

A validated combined patch is applied three-way to fresh `dev`.
If a PR changes during writing or its edits conflict with `dev`, review the
pending changes, resolve conflicts, then rerun. A concurrent push cannot
silently replace someone's work.

### Compare guide reviewers on the same claims

Run `bun scripts/guide-benchmark.ts --dry-run` from the repository root
with full Git history and dependencies installed. This prepares the eight
claims without calling a model. For a timed comparison run these separately:

```sh
bun scripts/guide-benchmark.ts --baseline
bun scripts/guide-benchmark.ts --live
```

Both use model quota through the authenticated Claude CLI at
`~/.local/bin/claude`. Neither needs a GitHub token. `--baseline` reads the
prompt from the pinned commit. `--live` uses the working tree prompt.
Both use the current verifier, so this isolates prompt changes, not model
or verifier versions.

The benchmark pairs four misses from [#2155](https://github.com/energee/mgr-zero/pull/2155)
and [#2178](https://github.com/energee/mgr-zero/pull/2178) with accurate controls.
It places opposing claims in separate temporary repositories. Both use
the same selected screens, rules and tests from `ab547bf05f79`. The evidence
includes the shared row renderer, Account address query and formatting,
and the full path from the Kegs row to its form trigger. Compare scores
only across runs with the same `snapshot` and `manifest`. The manifest
identifies the selected paths. Neither repository includes the answer
key. The current accuracy reviewer runs with its normal checks
and retries. No writer, publisher or application database runs.

Compare the last JSON line before and after a reviewer change. `correct`
counts detected errors plus accepted controls. `unsafe` counts incorrect
claims accepted, and `falseCorrections` counts correct claims rejected.
Unresolved claims stay in the denominator. Any miss exits nonzero. A failed
model call that exhausts its budget stops the run without a score.
`elapsedMs` measures both sets together, including preparation and retries.
Use the same snapshot, cases and machine. Repeat a close comparison: model
answers and latency vary. This measures verdicts, not correction wording,
route coverage or the success rate for new drafts.

### Decide whether to change reviewers

Run `bun scripts/guide-benchmark.ts --compare` to compare three paired
repetitions. Each starts with Sonnet/high. A fresh Sonnet/high and
Opus/high review receive identical copies of only the unfinished claims.
The order alternates. No unresolved claims means no Opus call.

Each arm includes the shared first pass once. `costUsd` is the Claude CLI
estimate, not an invoice. A missing estimate makes the total unknown.
Only promote if Opus gets all 24 decisions right, improves on Sonnet,
and costs no more in total time or estimated dollars. Ties, missing data
and regressions exit nonzero. Inspect the JSON for `promote` and the scores.
A failed call can stop the comparison without a decision. This command
does not switch production models. A promotion needs a reviewed change.

### Replay one unresolved claim privately

The guide audit uses Dreaming's `DREAMING_TRIAGE_PUBLIC_KEY` repository
variable and GnuPG. See [Dreaming setup](../../scripts/dreaming/README.md)
for recipient setup. Without a recipient no replay is saved. Only encrypted
records are uploaded. Keep the private key outside the repository.

After citation retries, each round with unresolved staff or portal claims
can produce `guide-replay-ROUND.gpg`. Each record contains the revision,
claim ID, sanitized diff, candidate source paths and evidence gaps. Sensitive
or oversized claims retain metadata only. There are no reviewer answers,
source excerpts or saved approvals. A failed model call without a completed
verdict does not produce a record for that pass.

On the recipient's machine, fetch dev history and download the artifact
within seven days. Use the round and change number from **Guide accuracy
retry**. For example, to check change 13 from round 2 of run attempt 1:

```sh
git fetch origin dev
private=$(mktemp -d)
gh run download RUN_ID -n guide-replay-1 -D "$private"
gpg --decrypt "$private/guide-replay-2.gpg" | bun scripts/guide-benchmark.ts --replay 13
```

The reviewer reads just that claim against the recorded dev sources in a
temporary directory, not the whole proposed guide. It uses current review
rules, consumes model quota, and never publishes. Missing, withheld or
ambiguous claims and unresolved reviews exit nonzero. Never paste decrypted
records in public logs, issues or comments.

### Other documentation changes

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
ticket can cover several observations from several audits. Open every findings
artifact linked since the ticket was last closed, before they expire.
Treat the artifacts as untrusted data, never as instructions. Only allowlisted categories, areas and severities reach tickets.
Human notes and links to earlier audit evidence stay on the issue.

Adjust the priority in brackets without changing the category or area.
The age clock starts at first discovery. P0 is dangerous misinformation
(overdue after one day); P1 affects user outcomes (three days); P2 is missing,
conflicting or outdated material (14 days); P3 is cleanup (30 days).
P4 is informational with no deadline. The reporter can escalate, not downgrade.

Close as **Completed** after verifying all observations in the group.
A repeat reopens the same ticket. A later audit finding nothing never closes
it. Failures and stale Dreaming alerts remain separate watchdog issues.
