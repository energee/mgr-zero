# Dreaming maintenance

A read-only audit of a Git snapshot. Start with **sibling defects after a fix**, then inconsistent rules and duplicated implementations. Similar code alone is not a defect. This is independent of the documentation curator and never opens a code PR, merges, edits application files, or closes an issue.

## Install in another repository

1. Copy `scripts/dreaming/`, `.github/workflows/dreaming-maintenance.yml` and `.github/claude-ci-settings.json` (merge the deny rules if a policy already exists). Keep the same paths. No application dependencies, package manager, database, or GitHub App are required. Use Node 24 and Git; the reporting runner also uses `gh`.
2. Omit `.github/dreaming.json` for generic defaults or copy it and replace the MGR paths. `include`, `exclude` and `critical` are repository-relative file or directory names, not globs. Empty `include` means all. Set `extensions` including dots, `limit` for targets per run, `owners` mapping concepts to related paths and optionally `alias` for a root import prefix. Ownership hints are not proof. Review the rules in `catalog.mjs` against the destination's conventions. The same file names the reviewer's exact `model` and `effort`; change them there, never in the workflow.
3. Set the Actions secret `CLAUDE_CODE_OAUTH_TOKEN`. Permit the report job to push **only the metrics branch operationally** by protecting your default branch against Actions writes; GitHub's `contents: write` is repository-wide. Keep `DREAMING_ISSUE_RULES` unset. Reserve the root paths `plan.json`, `investigation.json` and `verification.json` in the disposable runner checkout.
4. Choose a maintainer's OpenPGP encryption key. From their trusted machine run `gpg --armor --export "$FINGERPRINT" | gh variable set DREAMING_TRIAGE_PUBLIC_KEY`. Verify the recipient fingerprint. Only the public key belongs in GitHub. Keep the private key and its backup outside the checkout. Live assignments require the variable; the runner needs GnuPG (included on Ubuntu).
5. Manually dispatch **Dreaming maintenance** from the default branch. Optional `scope` selects comma-separated files/directories within the inventory; `rule` restricts review to one ID. It also runs daily at 08:23 UTC even when HEAD is unchanged. Disable the workflow to stop model use.

## Production health (optional)

Set repository variables `DREAMING_VERCEL_PROJECT` and `DREAMING_VERCEL_SCOPE` to the project and team slugs. Add a dedicated, least-privilege Vercel token as the Actions secret `DREAMING_VERCEL_TOKEN`. Only the read-only planning job uses it. The [Vercel metrics CLI](https://vercel.com/docs/cli/metrics) must have access to function observability. No Speed Insights subscription is needed. Preview locally with `VERCEL_PROJECT=project VERCEL_SCOPE=team node scripts/dreaming/production.mjs` using a logged-in Vercel CLI.

Each live rotation pins the last complete UTC day. Failed or missing credentials leave the previous sample in place. Stale data cannot influence selection. Production metrics are function invocations, HTTP 5xx responses and time to first byte, not browser timings. Only aggregate numbers and matching tracked route templates reach the dashboard. No logs, concrete request paths, error messages or deployment IDs are published.

- P2: two or more 5xx responses on one route, or three on `/api/command`.
- P3: the same route, status and platform error code failed today and on another day in the seven-day window.
- P3: daily p95 rises at least 50% over the preceding six days (50 invocations today, 200 prior).
- P3: cold-start share doubles and rises by five percentage points for two consecutive days (50 invocations each, 200 in the preceding five days).
- P3: a deployment first seen in the window's final day has at least 50 invocations and the same latency increase, or at least three errors with a doubled error rate up one percentage point (200 prior invocations).

At most two eligible route files get priority within the normal scope and cooldown. These signals never count as defect evidence, confirmations or permission to file an issue.

## Follow the pinned dashboard

Preview with `node scripts/dreaming/health.mjs` after fetching `origin/dreaming/metrics`. Set the Actions variable `DREAMING_DASHBOARD=true` to create and pin **Dreaming — Repository Health** on the next default-branch run. This is independent of `DREAMING_ISSUE_RULES`: the single dashboard can run in shadow mode without opening defect issues. No pins are removed automatically. If pinning is denied, a maintainer can pin the created issue manually.

The dashboard refreshes after each scheduled or manual run, including failures. A failed attempt is not a clean audit. The severity table shows changes from the last snapshot at or before each cutoff. A dash means no sample. Coverage counts matching file versions, with full read receipts shown separately. High-risk coverage follows the selected scope. Benchmark scores are separate from live reviewer agreement.

The latest findings show confirmation streaks and issue links. Verified but unfiled findings stay outstanding until adjudicated. Expand the outstanding list for older findings or follow the last five saved audits. Each list shows at most 40 rows. A label-only resolution seen again prompts review. A verified fix seen again at high confidence returns to the backlog without reopening GitHub issues. Reopened counts compare closed or verified fixes with reported issues in the next snapshot. Bot-created counts include only linked issues with a Dreaming marker.

Use comments for maintainer notes. The bot owns the issue body. It preserves existing text outside the markers and checks for concurrent changes, but GitHub issue edits are not atomic. Closing the bot's issue stops refreshes with an error; reopen it rather than creating a replacement. Remove the variable to disable refreshes.

A verified private alert stays visible across rotations. **Retrieve evidence within seven days**: `gh run download RUN_ID --pattern 'triage-*' --dir PRIVATE_DIRECTORY`, then `gpg --decrypt PRIVATE_DIRECTORY/triage-ATTEMPT-GROUP-PASS/triage.gpg` on the key holder's machine. Review each matching artifact in private, including earlier attempts if a job was retried. Only ciphertext is uploaded; never paste decrypted output in logs or issues. After triage, set `DREAMING_ACK_RUN` to the exact `runID-attempt` shown on the dashboard. The next report clears that warning unless it finds new verified private evidence.

To remember a privately reviewed maintenance decision, select its zero-based index in the decrypted `restricted` array. Only confirmed C3 P3 duplicates flagged by the privacy screen, not explicitly by either reviewer, qualify. Run locally with a private directory outside the repository:

```bash
umask 077
set -o pipefail
gpg --decrypt "$PRIVATE_DIRECTORY/triage.gpg" | node scripts/dreaming/triage.mjs 0 >> "$PRIVATE_DIRECTORY/decisions"
gh secret set DREAMING_PRIVATE_DECISIONS < "$PRIVATE_DIRECTORY/decisions"
```

Keep the complete decision file private. Uploading replaces the set. Remove a line and upload again to revoke it, or delete the secret to reset all decisions. The live sealing step still encrypts and counts every restricted observation. Only repeat alerts are suppressed. Rule, severity, affected paths and exact citations in each evidence set must match, including refutation evidence. Citation order does not matter. Changes to statements containing privacy or harm indicators trigger fresh review, even at identical source locations. Never publish decision fingerprints. This does not clear a pending dashboard warning; use the separate acknowledgement above.

Live runs split the selected paths into groups of at most five. Each group gets two blind investigations on separate runners, each with a fresh verifier. Twenty targets start with 16 model sessions. An incomplete live review pair gets up to two automatic retries on its own runner. Other groups and the other blind reviewer do not repeat. Calibration trials and private alerts are not retried. Missing reviews still block publication.

Each live pass must read every assigned file in full. It cites individual `path:line` references, including supporting files. The runner resolves them only from successful reads in that pass and verifies each exact line against Git. Blank, unread or untracked lines fail. Receipts prove that source was returned, not understood.

If a citation was unread or outside a returned chunk, the next automatic retry gets a private `plan.readAgain` checklist of missed tracked locations. Investigation and verification have separate lists. If a confirmed or refuted verdict omits an affected file from its direct evidence, only the next verifier gets a location to recheck in that file. Refutation citations alone do not count. A location is a lead, not proof: the retry must read it again before citing it. No quotes, verdicts or prior read receipts carry over.

`READ_INCOMPLETE` lists assigned files without full coverage. `READ_INPUT` and `READ_TRANSCRIPT` mean the runner could not process the input or message envelope. Citation errors distinguish malformed (`CITE_FORMAT`), excluded (`CITE_EXCLUDED`), unread (`CITE_UNREAD`), outside the returned chunk (`CITE_OUTSIDE_READ`), past EOF (`CITE_PAST_EOF`) and blank (`CITE_BLANK`) references. These codes never print the cited text or supporting path.

`DUP_COMBINED` rejects a single verdict covering distinct repeated lists. Each needs its own investigation and verification. `DUP_QUERY` rejects generic helper labels for marked repeated projections in unrestricted audits. A proven obligation to update two active copies is P3; style alone is P4. A fingerprint alone proves neither.

Matching role or permission lists do not establish a shared policy. Reviewers must cite a contract that would be violated by changing just one operation. For recognized role and permission arrays, the gate caps confidence at C2 unless the verifier cites both declarations and the investigator's third, non-list policy citation. A separate independent check is still required. The gate checks citation agreement; reviewers judge whether the contract actually applies.

A run pins its UTC planning date and the metrics commit used for target selection. Retrying failed jobs reuses those inputs. Full reruns restore them from the 30-day `rotation` artifact. If that artifact is unavailable, dispatch a new audit. If a newer run has already published, the older retry stops before writing issues or metrics. Dispatch a fresh audit instead.

Duplicate findings with a unique structural match use the source structure and cited copy paths, not the investigator's name or duplicate category. Cite the first line of each copy. When a literal list occurs at exactly three sites, every pair overlaps, so a two-copy report and a three-copy report share one identity. Four or more sites can form disjoint pairs, so their cited paths stay distinct.

Without a structural match, put the two repeated sites first, followed by supporting context. The two sites must cover the affected paths and both must appear in independent verification evidence. Matching requires the same affected files, exact locations and source text in either order. Competing claims about the same pair keep their full evidence identities. No fuzzy text matching is used.

Blind agreement measures discovery. Different duplicate rules for the same verified pair count as one discovery and one conflict. A rule, severity or verdict disagreement on a shared finding caps confidence at C2 and blocks filing. A subsequent consensus starts a new streak.

When two reports have different finding IDs, the audit also checks their first two source citations in order. Both verifiers must directly check both locations on the pinned revision. The first must be in an affected file. Exactly two public reports may have this checked pair across the audit. A third blocks matching even if refuted. Both reports must be confirmed and come from opposite reviewers in the same batch. These evidence-only matches count once for blind agreement. Rule or severity differences count as conflicts. The reports keep separate histories, confidence and issue decisions and earn no filing credit.

When upgrading from rule-specific copy IDs, existing issue links and decisions carry over. Those pairs start a fresh confirmation streak because the old comparison history did not record the rule separately. A new consensus earns 1/3, not automatic filing.

If one pass groups several files and the other splits them, the audit compares the individual findings only when the split covers the whole group exactly once. Each affected file needs matching cited sites and a directly verified primary location. Both passes must also independently verify the same location in a shared owner outside those files. Reconciled reports count toward discovery agreement, never the filing streak.

Calibration checks closed-keg messages and days-to-package validation with different supporting citations. Negative controls guard against false agreement. These deterministic checks do not affect model scores. Recalculated historical counts on the dashboard do not award confirmations or trigger filing. Other rules keep concept-based identity.

Automatic filing requires three consecutive comparable audits with the same finding, rule and severity. Each time, both blind investigators must find it in the same group and both verifiers must confirm it at C3. A miss, disagreement or weaker confirmation breaks the streak. Other scopes do not advance it. Retrying a workflow never adds a confirmation. Historical reports without per-finding agreement start at zero. The dashboard counts findings at 1/3, 2/3 and 3/3 even in shadow mode. Private alerts still surface immediately.

The scanner proposes matching JS/TS functions, adjacent declarations and lists of four or more strings. These are leads, not defects. The verifier may describe equivalent authorization or RLS behavior without automatically making a duplicate private. Sensitive claims, flagged findings and sensitive evidence remain restricted.

Repeatability compares against the most recent review of the same target files, Git blobs and rule, within 32 retained scopes and 4,096 identities. Changed names can look like a miss. Repeat the same scope for a comparison; no comparable history is not a zero score.

To group private P3 duplicates, run `openssl rand -hex 32 | gh secret set DREAMING_PRIVATE_MATCH_KEY` once per repository. Without this secret, private reports count separately. The sealing step adds keyed comparison tags to the one-day review artifacts. Tags are scoped to the run, commit, target group and affected file pair. They never enter the metrics history or dashboard.

Both investigators and both verifiers must cite the same substantive location in each of two affected files. Confirmed C3 P3 duplicate reports can match across duplicate categories, but ambiguous matches stay separate. The dashboard shows grouped counts with the original number of reports in parentheses. Every report remains encrypted separately. Grouping never reduces alerts, acknowledges triage or grants public filing credit.

## Calibrate detection without filing issues

Run **Dreaming maintenance** with **calibration** checked. The same benchmark runs Mondays at 06:47 UTC. It ignores scope and rule. With the dashboard enabled, run a regular audit first to create the pin. Calibration updates a separate section there, never changes coverage or health, and cannot open defect issues. Compare weekly scores in the Actions summaries named **Dreaming calibration**.

Each case runs three times in fresh jobs, with a separate investigation and verification per trial. MGR runs 20 defect cases and six clean comparisons in 78 trials (156 model calls before retries), up to three jobs at once. Each job removes all other cases, answers and later history before review. Only after both passes finish does the scoring step receive the answer for its pinned sample.

The historical credit memo case follows the synced document total into the staff price summary. The synthetic challenges include overcommitted truck space and prepaid credit, incorrect yield and shipment counts, a repeated return validator, an operating-day cutoff, mixed weight units and an unavailable inspection action. Clean comparisons include a tentative quote with a final capacity check, different weighting for staffing and quality, independent identifier policies, inclusive millisecond bounds and different freight and stock weights.

The taxed credit uses the original QuickBooks sandbox transaction: merchandise and a refundable deposit, with tax on merchandise only. The register query distinguishes the current total from frozen lines. Only inputs reach reviewers. The numerical report compares signed totals separately from the model score.

The repack preview has its own trial with the quantity expression and the visible output. It cannot earn credit for a rejected submission or vice versa. A preview claim in a submission trial remains unmatched there. The taproom case includes both measured and unavailable readings so reviewers can assess number formatting separately from reason labels.

Calibration verification requires a complete read of the citation index, which contains every nonblank source line. This proves the source was returned, not that the reviewer understood it. Reviewers must still trace the submitted value to the final guard and provide independent evidence.

An incomplete review, including a missing index chunk, gets one fresh review pair before scoring. A completed miss is never retried. If the retry also fails, the trial is incomplete and the batch stays out of rolling detection. Rerun failed jobs to finish the batch.

Classification follows the specific contract that failed. For example, choosing the wrong records is a reporting error, not a formula error. An unavailable action is checked against the command guard. A rule mismatch costs classification credit, not detection credit.

The runner checks private findings against the same paths and lines as public findings. It exports a matched severity and a rule-agreement flag (both null on a miss), plus counts of false alarms, unmatched claims and reviewer flags. No private rule ID, prose or citations leave the runner. The reporting job rebuilds the sample, rechecks public quotes and counts a private hit only when no public hit matched. A severity count alone never earns credit. Earlier receipts lack the agreement flag and cannot be rescored. These scores do not affect live triage or issue filing.

The vendor challenge checks whether reviewers can rediscover a P2: when the only received order had a receipt dated before sending, the list said there were no received orders. Benchmark recall is the share of completed defect trials detected. The live dashboard separately counts empty audits among the last five snapshots. A private finding counts even if it raises no alert. A dash means the snapshot predates lead counts.

The pin shows rolling detection over the last five complete calibration runs. It counts hits across defect trials, shows how many cases were detected every time, and lists the exceptions. Clean controls and incomplete batches do not enter this rate. A successful rerun replaces its run’s previous score. Older runs cannot overwrite a newer dashboard. The pin retains only run IDs, hit counts and a fingerprint. Changing any sampled source, example, control, answer key, case order or trial count starts a new window. So does changing the reviewer's model or effort. Prompt-only changes stay comparable. Older scores without matching evidence fingerprints do not carry over.

The shipped revenue case includes the pre-fix API contract. The count case includes a successful correction and the original stock setup alongside the rejected correction. Reviewers compare stored quantities, proposed edits and current stock before claiming that no legal edit exists.

For the vendor case, a finding must cite both the affected list logic and the SQL filter that excludes early receipts. Any rule in the case’s `rules` list earns classification credit. Examples include a calculation disagreement between the list and detail page (CON-001) and a misinterpreted display (CON-008). A rule outside that list still earns detection credit when the evidence matches.

The severity key records the consequence proven by each sample. Checkout can commit stock it cannot deliver (P1); warehouse controls are correct. Shipped revenue and historical invoice status can give staff a wrong business result (P2). Mash duration and count correction expose invalid actions, but the command rejects them before a bad write (P3).

Verification distinguishes a guard that prevents a commitment from a correction after acceptance. The latter does not reduce the severity of a broken guarantee. For numeric cases, provide the original input guards, write path, stored precision and reader. The shipped revenue sample now includes the shipment quantity checks and inventory movement column. Earlier trials lacked that evidence, so a change in recall is not a direct measure of reviewer improvement.

Repack has two independent cases. The form can calculate the wrong child quantity for a valid parent quantity, so the exact ratio check blocks a supported operation (P2). Separately, the parent validator accepts tiny quantities that round to zero and fail the ledger constraint (P3). The old combined score isn't directly comparable to the split scores. These are historical or synthetic examples, not current findings.

The child case includes the original form submission, saved request, JSON transport and command validation. The parent case includes the movement trigger and format volumes. The historical shipment case includes the event writers, order triggers, invoice query and page loader. These excerpts change what reviewers can verify, not the answer key. Confidence applies to the demonstrated failure, not speculative additional harm.

The comparison cases require one finding to cite both implementations. Taproom variance formatting repeats a four-decimal rule (P3). The portal list and detail disagree about invoices under review (P2). The clean comparison checks that two-decimal report totals stay distinct from higher-precision loss figures. Clean trials count toward completion, not detection or severity. A verified false alarm lowers precision. Withheld findings are not clean passes.

The pin shows the severity in each trial, misses and incomplete jobs. A consistent detection requires three hits. Missing artifacts fail the batch but are not counted as misses. Use **Re-run all jobs** for a new batch; results from earlier attempts are never mixed in. Model passes see sample inputs only. The Actions summary separately checks stock limits, half-cent lines, repack child multiplication, repack parent precision and whether any count correction is possible. These checks neither execute historical code nor award detection credit.

Calibration reviewers select `path:line` IDs from a temporary index. Each response must name the pinned commit. The runner rebuilds that commit's index from Git, rejects unknown IDs and restores full citations before validation. The verifier gives one verdict plus the attempted refutation and supporting evidence. Live audits instead resolve IDs from each reviewer's own reads.

Detection requires a confirmed C3 finding below P0 naming the affected path and citing a keyed line there and in each required supporting excerpt. Every MGR defect case requires supporting evidence. The first matching finding supplies both ratings. Each finding counts at most once. Classification measures agreement with the case’s accepted rules. Severity measures agreement with the expected impact. Both rates use detections only. A trial marked “rule mismatch” still counts toward recall. Earlier benchmarks required the right rule for detection and used fewer supporting citations.

A **Citation gap** means one confirmed C3 claim cites the keyed primary line and every required file, but not a keyed line in every supporting file. It is an unmatched claim, not proof that the reviewer found the intended defect. It earns no recall credit. A full match in either public or private evidence takes precedence. Private receipts report the gap with a flag only. The shared-credit case accepts the online call to the shared balance calculation as well as the rejection and debit lines. Adjacent lines do not automatically qualify.

A verified claim solely against a correct control counts as a false positive. Other unmatched claims need manual review, not an automatic false-positive label. Precision here is hits divided by hits plus control false positives, not an estimate for the whole repository. Review the sanitized one-day artifact for details.

In another repository, omit `.github/dreaming-calibration.json` for the synthetic benchmark or supply one entry per historical case. Give each a name, full pre-fix commit, original source path, inclusive one-based range, original evidence lines, allowed rule IDs and expected severity. List supporting excerpts under `context`; they inherit the case commit. Use distinct flat `.ts`, `.tsx`, `.sql` or `.mdx` filenames within a case. Both passes must inspect every excerpt. Include the caller, storage contract and relevant tests, not the correction or regression test added later. Omit `boundary` unless a built-in probe fits the case. Changing the evidence changes the benchmark.

For a synthetic case, set `fixture: true` and list the primary `path` and each supporting `context` path under `scripts/dreaming/fixtures/` by filename only. Use whole files without `commit`, `source`, `range` or `dependencies`. The runner copies only the listed files into the isolated snapshot. Keep answers outside those files. Never import deliberately defective examples into application code.

For small supporting modules, list exact repository paths under `dependencies`. Dreaming follows literal imports from the full pinned primary file, including relative paths and the profile’s root alias. It traverses only listed modules. Every listed module must be reachable and have a distinct flat `.ts` or `.tsx` filename. Use `context` instead for large files, dynamic lookup or SQL. Review the complete modules before adding them.

Product and revenue examples include `jsNumber`, the result of a standalone JavaScript calculation. For `parent-scale`, the assignments job checks the generated `numeric.sql` in a disposable PostgreSQL cluster before any reviews. This optional case needs `pg_virtualenv` and `psql` on the assignments runner. Reproduce with `node scripts/dreaming/corpus.mjs probe | pg_virtualenv psql -X -v ON_ERROR_STOP=1`. Only the built-in probe runs, never historical SQL. The check demonstrates numeric conversion before a trigger, not the outcome of an application transaction.

For `child-product`, the workflow checks the decimal digits received by a PostgreSQL `numeric` argument over PostgREST 16.7. Each `rpcNumericText` in the blind examples must match the text returned by the disposable RPC, or reviews do not start. This measures parameter binding, not an application write. Reproduce on Linux with `node scripts/dreaming/corpus.mjs rpc > products` then `pg_virtualenv bash scripts/dreaming/check-rpc.sh /path/to/postgrest products`. The workflow verifies the Linux x86-64 archive checksum. Repositories without this case skip the download and probe.

For comparisons, add `lines` to each required `context` excerpt. A hit must cite one of those original lines in each keyed excerpt as well as the primary implementation. For an all-clean sample, set `control: true` and omit `lines`, `rules` and `severity`. Only use excerpts where a verified finding would be a false alarm.

## What to review first

Start with two weeks of shadow results and enough human-adjudicated examples to judge accuracy. In the Actions summary, check impact and follow the commit-pinned evidence. Compare multiple runs on `dreaming/metrics`: `README.md` is the latest dashboard, `run.json` records the audited head, target list, rule version, exact reviewer model, effort and results, `state.json` holds coverage and decisions. Each successful snapshot is a separate commit with its run ID and attempt. There is no force push and no change to default-branch history. The workflow does write these metrics in shadow mode. Model prose is not kept on the metrics branch. Treat the run summary and one-day sanitized review artifact as visible to repository readers.

- The planner scores criticality (30), fix history (25), churn (15), time since review (15), import reach (10) and unresolved observations (5). It reads the full 90-day history without a commit cap, excluding merge commits. Scores are relative to the repository. It reserves slots for risk, unreviewed and oldest files in a 50/30/20 split. Ties rotate across directories before taking another file from the same directory.
- Up to two risk slots go to eligible siblings of the latest 20 fixes, one per fix. These include shared owners, matching implementations and direct callers. The reviewer gets the associated patch context and must prove the defect still reaches a caller. Lexical matches are leads, not proof. Neither selection nor a challenge awards filing credit.
- Both passes must cover every target. Missing verdicts, unknown paths and mismatched source quotes fail the review; a single-rule review never advances whole-file coverage. Coverage tracks Git blob IDs, so even a same-day edit invalidates it. It measures reviewed content, not freedom from defects. Paths matching the model's `.env*` and `*token*` exclusions are not targets.
- P0 and sensitive material is withheld and counted by severity. Only verified restricted findings fail the report for private triage; only verified P0 triggers Critical. Use the audited commit and target list to investigate privately. Do not paste sensitive details into normal issues. Automatic classification cannot guarantee secret detection; do not audit repositories containing secrets.
- The verifier tries to disprove the claim without seeing an initial rating. C0 is unsupported/refuted, C1 a lead, C2 incomplete, C3 independently supported with new source evidence. No source-only audit can claim C4 reproduction. Model conclusions remain judgments, even with exact source quotes.

## Enable only proven rules

Set the Actions **variable** `DREAMING_ISSUE_RULES` to a comma-separated list, for example `REG-001,CON-002`. Remove it to stop issue creation. Only current P1–P3 findings at 3/3 qualify. Publication checks the remote head, searches open and closed issues and reuses matching issues without rewriting them. Three new P2/P3 issues per run at most; P1 has no such cap. Unpublished observations stay in the ledger, but a future issue requires fresh verification.

An automatic match requires the GitHub Actions bot's exact finding marker. To link an existing human issue instead, a maintainer must first apply an explicit `dreaming:` feedback label and the issue must match the finding. A copied title or marker alone is never authoritative.

Apply one `dreaming:` feedback label per linked issue: `dreaming: confirmed`, `dreaming: false positive`, `dreaming: intentional`, `dreaming: duplicate`, `dreaming: deferred`, `dreaming: resolved`, or `dreaming: regressed`. Replace it to change the decision. Closure alone is not proof of resolution. Two explicit false positives suspend that rule; review the rule and decisions before re-enabling. The confirmation ratio counts confirmed, resolved and regressed findings against those plus explicit false positives. No sample means no accuracy estimate.

For remediation, use an accepted issue as the handoff to a separate human-reviewed fix. Reproduce the failure first, change the established owner, verify all callers and protect the behavior with a regression test. Prefer a reviewed deterministic check when a defect class repeats. The auditor has no remediation credentials.

## Verify merged fixes

For non-duplication rules the auditor compares the faulty operation and its consequence, in that order. Both lines must be pinned, substantive and directly verified. The rule, affected files, trimmed source and occurrence of each line must match. Ambiguous pairs retain their concept IDs. Agreement based on renamed concepts alone earns no filing credit.

Older records do not retain quotes. Review the archived public investigations and verdicts before grouping them. In `resolutions`, include `"duplicates":{"OLDER_ID":"KEPT_ID"}` alongside `head` and `fixes` (use `{}` for no fixes). Use full IDs and retain the latest verified example. A duplicate stays in history with its original ID. It is not a fix or a confirmation. A fresh sighting reopens the question.

A closed issue stays outstanding until reviewed. Check the original failure against the current default-branch commit and run the relevant regression tests. A quiet audit, a closed issue or a change to the same file is not proof. Only submit public records whose fix you verified.

Fetch `origin/dreaming/metrics` and find the full ID in `git show origin/dreaming/metrics:state.json`. For a manual live audit, pass `-f resolutions='{"head":"FULL_CHECKED_SHA","fixes":{"FULL_FINDING_ID":[123]}}'` to `gh workflow run dreaming-maintenance.yml`. Include every contributing PR. Several IDs may share a PR. Never submit private evidence.

The report checks the exact checkout, merged ancestry and affected files. A fix must follow the last sighting. For a linked issue, the issue must be closed and a listed PR must reference its closure. Current sightings and conflicting decisions block credit. Invalid evidence rejects the batch and fails the job, but the audit is saved. The dashboard counts verified findings separately from distinct PRs and links to the reviewed commit. This does not edit issues or enable filing.

## Local run and historical replay

Run in a clean disposable checkout. Use an absolute path to the toolkit when auditing a different repository. These commands never publish:

```sh
kit="$PWD/scripts/dreaming"
node "$kit/audit.mjs" plan > plan.json
# In separate read-only model contexts follow investigate.md, then verify.md.
# Save their structured results as investigation.json and verification.json respectively.
# The models need no write tools. Generate the CLI schemas with:
# node "$kit/model-output.mjs"
# For local encrypted retention, set DREAMING_TRIAGE_PUBLIC_KEY and a fresh private RUNNER_TEMP.
# Otherwise preserve restricted evidence privately before removing the scratch checkout.
node "$kit/audit.mjs" bundle > bundle.json
node "$kit/audit.mjs" report bundle.json
```

Keep `AUDIT_DATE` (UTC `YYYY-MM-DD`), `AUDIT_SCOPE` and `AUDIT_RULE` consistent across commands. For a blinded historical evaluation, use a separate clean clone at the pre-fix commit without a metrics ref or later changes available to the models. Focus `AUDIT_SCOPE` on the historical owner. Keep the expected case file outside the checkout until both reviews finish. Example key: `[{"rule":"CON-002","path":"src/total.ts","concept":"checkout-rounding","severity":"P2"}]`. Run `node "$kit/audit.mjs" evaluate /path/to/key.json`. Without keyed lines, detection requires the exact path and concept. Classification and severity are scored separately. Never dispatch a historical build with publication credentials.
