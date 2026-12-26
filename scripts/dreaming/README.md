# Dreaming maintenance

A read-only audit of a Git snapshot. It looks first for **sibling defects after a fix**, then for inconsistent rules and duplicated implementations. Similar code alone is not a defect. It is separate from the documentation curator (`.github/workflows/dreaming.yml`). It never opens a code PR, merges, edits application files or closes an issue.

## Install in another repository

1. Copy `scripts/dreaming/`, `.github/workflows/dreaming-maintenance.yml` and `.github/claude-ci-settings.json` to the same paths. Merge the deny rules if a policy already exists. The workflow needs Node 24, Git, `gh` and GnuPG. It needs no application dependencies, database or GitHub App.
2. Omit `.github/dreaming.json` for generic defaults, or copy it and replace the MGR paths.
   - `include`, `exclude` and `critical` are repository-relative file or directory names, not globs. An empty `include` means all.
   - `extensions` include the dot. `limit` is the number of targets per run. `alias` is an optional root import prefix.
   - `owners` maps a concept to related paths. It is a hint, not proof.
   - Review the rules in `catalog.mjs` against the destination's conventions. That file also names the reviewer's exact `model` and `effort`. Change them there, never in the workflow.
3. Set the Actions secret `CLAUDE_CODE_OAUTH_TOKEN`. GitHub's `contents: write` covers the whole repository, so protect the default branch against Actions writes. The report job should push only the metrics branch. Keep `DREAMING_ISSUE_RULES` unset at first. Do not track root files named `plan.json`, `investigation.json` or `verification.json`; the runner writes them.
4. Choose a maintainer's OpenPGP encryption key. On their machine run `gpg --armor --export "$FINGERPRINT" | gh variable set DREAMING_TRIAGE_PUBLIC_KEY` and verify the fingerprint. Only the public key belongs in GitHub. Keep the private key and its backup outside the checkout. Live audits refuse to start without this variable.
5. Dispatch **Dreaming maintenance** from the default branch. Optional `scope` takes comma-separated files or directories. Optional `rule` limits the review to one ID. It also runs daily at 08:23 UTC, even when HEAD is unchanged. Disable the workflow to stop model use.

Paths matching the model's `.env*` and `*token*` exclusions are never targets. Automatic classification cannot guarantee secret detection, so do not audit a repository that contains secrets.

## Production health (optional)

Set the variables `DREAMING_VERCEL_PROJECT` and `DREAMING_VERCEL_SCOPE` to the project and team slugs. Add a dedicated least-privilege token as the secret `DREAMING_VERCEL_TOKEN`. It must be able to read function observability through the [Vercel metrics CLI](https://vercel.com/docs/cli/metrics). Speed Insights is not needed. Preview with a logged-in Vercel CLI: `VERCEL_PROJECT=project VERCEL_SCOPE=team node scripts/dreaming/production.mjs`.

Each run reads the last complete UTC day. If credentials are missing or fail, the previous sample stays and is marked stale. Stale data cannot influence selection. The figures are function invocations, HTTP 5xx responses and time to first byte, not browser timings. Only aggregates and tracked route templates are published.

| Severity | Signal | Minimum invocations |
| --- | --- | --- |
| P2 | At least two 5xx responses on one route, or three on `/api/command` | |
| P3 | The same route, status and platform error code failed today and on another day of the seven-day window | |
| P3 | Daily p95 is at least 50% above the preceding six days | 50 today, 200 prior |
| P3 | Cold-start share doubles and rises five percentage points, two days running | 50 each day, 200 in the preceding five days |
| P3 | A deployment first seen on the window's last day has the same latency increase, or at least three errors with a doubled error rate that is up one percentage point | 50 on that deployment, 200 prior |

At most two eligible route files get priority in a run. A signal is never defect evidence, a confirmation or permission to file an issue.

## Follow the pinned dashboard

Set the variable `DREAMING_DASHBOARD=true`. The next default-branch run creates and pins the repository health issue ([#2112](https://github.com/energee/mgr-zero/issues/2112) in MGR). It works without `DREAMING_ISSUE_RULES`, so it can run in shadow mode. It never removes another pin. If pinning is denied, pin the issue by hand. Preview with `node scripts/dreaming/health.mjs` after fetching `origin/dreaming/metrics`.

- It refreshes after every scheduled or manual run, including failures. A failed attempt is not a clean audit.
- The bot owns the issue body. Write notes as comments. Closing the issue stops refreshes with an error, so reopen it instead of replacing it. Remove the variable to stop refreshes.
- Verified findings stay outstanding until someone adjudicates them, filed or not. Each list shows at most 40 rows. A verified fix that is seen again at high confidence returns to the backlog without reopening its GitHub issue.
- Coverage counts reviewed file versions, so any edit resets that file. It measures what was reviewed, not freedom from defects.
- Blind agreement measures whether both reviewers found the same thing. **Previous findings seen again** compares only with the last review of the same file versions and rule, so repeat the same scope to get a figure. A dash means no sample.

## Triage private findings

P0 and sensitive findings are withheld and counted by severity. A verified private finding fails the report job on purpose and leaves an alert on the dashboard until you acknowledge it. Never paste sensitive details into normal issues.

**Retrieve the evidence within seven days**, on the key holder's machine:

```bash
gh run download RUN_ID --pattern 'triage-*' --dir PRIVATE_DIRECTORY
gpg --decrypt PRIVATE_DIRECTORY/triage-ATTEMPT-GROUP-PASS/triage.gpg
```

Review every matching artifact, including earlier attempts if a job was retried. Never paste decrypted output in logs or issues. Then set `DREAMING_ACK_RUN` to the exact `runID-attempt` shown on the dashboard. The next report clears the warning unless it finds new verified private evidence.

**To stop repeat alerts for a decision you already made**, use the finding's zero-based index in the decrypted `restricted` array (`0` below). This works only for a confirmed C3 P3 duplicate that the privacy screen flagged and neither reviewer marked sensitive. Use a private directory outside the repository:

```bash
umask 077
set -o pipefail
gpg --decrypt "$PRIVATE_DIRECTORY/triage.gpg" | node scripts/dreaming/triage.mjs 0 >> "$PRIVATE_DIRECTORY/decisions"
gh secret set DREAMING_PRIVATE_DECISIONS < "$PRIVATE_DIRECTORY/decisions"
```

Uploading replaces the whole set, so keep the complete file private and never publish its fingerprints. Remove a line and upload again to revoke a decision, or delete the secret to reset them all. The finding is still encrypted and counted; only the repeat alert is suppressed. Any change to the rule, severity, affected paths or cited lines brings the alert back. So does a change to a statement about privacy or harm. This does not clear a pending warning; use `DREAMING_ACK_RUN` for that.

**To count matching private P3 duplicates once**, run `openssl rand -hex 32 | gh secret set DREAMING_PRIVATE_MATCH_KEY` one time per repository. Each report stays encrypted separately. Grouping never reduces alerts, acknowledges triage or earns filing credit.

## How an audit works

**Selection.** The planner scores criticality (30), fix history (25), churn (15), time since review (15), import reach (10) and unresolved observations (5) over the full 90-day history. Slots split 50/30/20 between risk, unreviewed and oldest files. Up to two risk slots go to siblings of the latest 20 fixes. A file reviewed in the last seven days is not eligible. Being selected is not evidence.

**Review.** Paths split into groups of at most five. Each group gets two blind investigations on separate runners, each with its own fresh verifier. Twenty targets start 16 model sessions. The verifier tries to disprove the claim without seeing an initial rating. An incomplete pair gets up to two automatic retries. A review that is still missing blocks publication.

**Confidence.** C0 is refuted or unsupported, C1 a lead, C2 incomplete, and C3 independently supported by new source evidence. No source-only audit can claim C4 reproduction. If the two reviews disagree on rule, severity or verdict, confidence is capped at C2. Conclusions remain model judgments even with exact quotes.

**Evidence.** Each pass must read every assigned file in full and cite `path:line`. A citation counts only if that pass read the line, and the runner checks the text against Git. This proves the source was returned, not understood.

**Identity.** Two duplicate reports are the same finding when they cite the same copies, whatever the investigator called them. Other findings match on rule, affected files, and the faulty operation and its consequence, cited in that order. There is no fuzzy text matching. Matches made only from shared evidence count toward blind agreement but never toward filing.

**Permission lists.** Matching role or permission lists do not prove a shared policy. The gate caps confidence at C2 unless the verifier cites both lists and a third, non-list policy source.

**Repeated lists.** An obligation to update two active copies is P3. Style alone is P4.

| Error code | Meaning |
| --- | --- |
| `READ_INCOMPLETE` | An assigned file was not fully read |
| `READ_INPUT`, `READ_TRANSCRIPT` | The runner could not process the input or the message envelope |
| `CITE_FORMAT`, `CITE_EXCLUDED`, `CITE_BLANK` | The citation is malformed, points at an excluded path, or names a blank line |
| `CITE_UNREAD`, `CITE_OUTSIDE_READ`, `CITE_PAST_EOF` | The line was not read, was outside the returned chunk, or is past the end of the file |
| `DUP_COMBINED` | One verdict covers several distinct repeated lists; each needs its own |
| `DUP_QUERY` | A repeated projection was reported as `DUP-001` or `DUP-003` instead of `DUP-004` |

**Reruns.** Retrying failed jobs reuses the planning date and metrics commit. A full rerun restores them from the 30-day `rotation` artifact. If that artifact is gone, or a newer run has already published, dispatch a new audit.

**Results.** Each successful snapshot is one commit on `dreaming/metrics`, never force-pushed. `README.md` is the latest dashboard. `run.json` records the audited head, targets, model, effort and results. `state.json` holds coverage and decisions. Model prose is not kept there. Treat the run summary and the one-day sanitized artifact as visible to every repository reader.

## Enable only proven rules

Start with two weeks of shadow results and enough human-adjudicated examples to judge accuracy. Then set the **variable** `DREAMING_ISSUE_RULES` to a comma-separated list, for example `REG-001,CON-002`. Remove it to stop issue creation.

An issue is filed only when all of these hold:

- Three consecutive comparable audits report the same finding, rule and severity. A miss, a disagreement or a weaker confirmation breaks the streak. A different scope does not advance it, and retrying a workflow never adds to it.
- In each audit both blind investigators found it in the same group and both verifiers confirmed it at C3.
- Its severity is P1–P3. P4 never files. A run files at most three new P2/P3 issues. P1 has no cap.
- No matching open or closed issue exists. The bot trusts only its own marker. To link a human issue, apply a `dreaming:` label to it first.

Set one label per linked issue and replace it to change the decision: `dreaming: confirmed`, `dreaming: false positive`, `dreaming: intentional`, `dreaming: duplicate`, `dreaming: deferred`, `dreaming: resolved` or `dreaming: regressed`. Two explicit false positives suspend that rule. Review the rule before re-enabling it.

An accepted issue is the handoff to a separate, human-reviewed fix. Reproduce the failure first, change the established owner, verify all callers, and add a regression test. If a defect class repeats, prefer a deterministic check.

## Verify merged fixes

A finding stays outstanding until its fix is verified. A quiet audit, a closed issue or a change to the same file is not proof. Check the original failure against the current default-branch commit and run the relevant regression tests.

Find the full ID with `git show origin/dreaming/metrics:state.json` after fetching that branch. Then submit public records only, listing every contributing PR:

```sh
gh workflow run dreaming-maintenance.yml -f resolutions='{"head":"FULL_CHECKED_SHA","fixes":{"FULL_FINDING_ID":[123]}}'
```

- Each PR must be merged, touch an affected file and come after the last sighting. For a linked issue, the issue must be closed by a listed PR.
- A current sighting or a conflicting decision blocks credit. Invalid evidence rejects the whole batch and fails the job, but the audit is saved.
- To merge an older duplicate record, add `"duplicates":{"OLDER_ID":"KEPT_ID"}` beside `head` and `fixes` (use `{}` for no fixes). Review the archived investigations first and keep the latest verified example. This is neither a fix nor a confirmation.
- This does not edit issues or enable filing.

## Calibrate detection without filing issues

Dispatch the workflow with **calibration** checked. The same benchmark runs Mondays at 06:47 UTC. It ignores scope and rule, never changes coverage or health, and cannot open defect issues. Run a regular audit first so the dashboard exists. Scores appear on the dashboard and in the Actions summary **Dreaming calibration**.

MGR runs 20 defect cases and six clean comparisons three times each: 78 trials and 156 model calls before retries, at most three jobs at once. Each job sees only its own sample, with answers and later history removed.

**Scoring**

- *Detection:* a confirmed C3 finding below P0 that names the affected path and cites a keyed line there and in each required supporting excerpt. Private findings count too. The rate is over completed defect trials.
- *Classification* and *severity:* agreement with the case's accepted rules and expected severity, over detections only. A wrong rule costs classification, not detection.
- *Precision:* hits divided by hits plus false alarms on clean controls. It is not an estimate for the whole repository. Other unmatched claims need manual review.
- *Citation gap:* the claim cites the primary line and every required file, but misses a keyed line in a supporting file. It earns no detection credit.
- *Consistent detection* needs all three hits. A completed miss is never retried. An incomplete review gets one fresh pair.

Severity records the consequence the sample proves. A broken guarantee is not downgraded because someone can correct it later. A guard that rejects the action before a bad write does lower it.

The dashboard shows detection over the last five complete runs. Incomplete batches stay out: rerun failed jobs to finish one, or use **Re-run all jobs** for a new batch. Changing any sampled source, example, control, answer key, case order, trial count, model or effort starts a new window. Prompt-only changes stay comparable.

### Add a case

Without `.github/dreaming-calibration.json` only the synthetic benchmark runs. Add one entry per case:

- **Historical:** give a name, the full pre-fix `commit`, original `source` path, a flat `path`, an inclusive one-based `range`, the keyed `lines`, allowed `rules` and expected `severity`.
- **Supporting excerpts:** list them under `context`; they inherit the commit. Add `lines` to an excerpt that a hit must cite. Include the caller, storage contract and relevant tests. For a numeric case include the input guards, stored precision and reader. Never include the correction or a regression test added later. Filenames must be distinct, flat `.ts`, `.tsx`, `.sql` or `.mdx`.
- **Small modules:** list exact repository paths under `dependencies`. Each must be reachable through literal imports from the primary file and have a distinct flat `.ts` or `.tsx` name. Use `context` for large files, dynamic lookup or SQL.
- **Synthetic:** set `fixture: true` and name whole files under `scripts/dreaming/fixtures/`, without `commit`, `source`, `range` or `dependencies`. Keep answers outside those files. Never import a fixture into application code.
- **Clean comparison:** set `control: true` and omit `lines`, `rules` and `severity`. Use only excerpts where any verified finding would be a false alarm.
- **Built-in check:** `boundary` attaches one of the fixed numeric checks in `boundaries.mjs`. Omit it unless one fits. The checks never run historical code and earn no detection credit.

Two of those checks also run against a disposable PostgreSQL before any review starts. They measure numeric conversion only. Reproduce them on Linux with `pg_virtualenv` and `psql`; the second needs PostgREST 16.7:

```sh
# boundary: parent-scale
node scripts/dreaming/corpus.mjs probe | pg_virtualenv psql -X -v ON_ERROR_STOP=1
# boundary: child-product
node scripts/dreaming/corpus.mjs rpc > products
pg_virtualenv bash scripts/dreaming/check-rpc.sh /path/to/postgrest products
```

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

Keep `AUDIT_DATE` (UTC `YYYY-MM-DD`), `AUDIT_SCOPE` and `AUDIT_RULE` the same across commands.

For a blinded historical evaluation, use a separate clean clone at the pre-fix commit, with no metrics ref or later changes visible to the models. Point `AUDIT_SCOPE` at the historical owner. Keep the answer key outside the checkout until both reviews finish, then run `node "$kit/audit.mjs" evaluate /path/to/key.json`. Example key: `[{"rule":"CON-002","path":"src/total.ts","concept":"checkout-rounding","severity":"P2"}]`. Without keyed lines, detection requires the exact path and concept. Never dispatch a historical build with publication credentials.
