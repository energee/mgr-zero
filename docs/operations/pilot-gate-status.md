<!-- Status record for the pilot release gate decided on #311 (2026-10-11): owner steps, read-only checks, evidence. -->
# Pilot gate status

Each row's **Status** column is the record. Owner: Ted. Tracks the release index
[#311](https://github.com/energee/mgr-zero/issues/311).
Source: the "Pilot gate decisions (2026-10-11)" comment on #311.

Scope is **pilot first**: one or two breweries.
Full-v1 provider acceptance comes after the pilot.

Every hosted change, credential, spend and deploy is the owner's.
An agent only verifies, **read-only**; it never changes a hosted setting, sends mail, or deploys.
Never paste keys, tokens, SMTP passwords or backup download links here.

The general procedure stays in [`release-checklist.md`](release-checklist.md).
This file only tracks the pilot gate.
The historical hosted reading is [2026-09-18](release-readiness-2026-09-18.md).
Each dated entry below is evidence for that row, not a release sign-off.
Re-read each setting before marking a row done.

## How to use this record

1. The owner does the step in **What the owner does**.
2. The owner comments on #311 with the date and what changed.
3. An agent runs the **Read-only check** and links its output in **Evidence**.
4. The row becomes **done** only when the evidence matches the release SHA
   and environment it claims.

Production Supabase is `uogrvqmrbmolvtftotsf`.
The 2026-09-18 record also named a Preview project, `ugzhwxzictzvrzlacjmv`.
That project no longer exists ([#1616](https://github.com/energee/mgr-zero/issues/1616)).
On 2026-10-30, `supabase projects list` showed only Production.
Owner decision 2026-11-12: there is no Preview project, and none will be recreated.
Vercel Preview deployments must not hold Production Supabase credentials.
The [November 13 check](https://github.com/energee/mgr-zero/issues/1616#issuecomment-6846763779)
found that Preview still pointed at the deleted project. Separate secret records
do not establish that the underlying values differ.

**Migration hold:** the [owner accepted running without backups for now](https://github.com/energee/mgr-zero/issues/1615#issuecomment-6845003886).
A PR with a migration needs no owner approval to merge into `dev` (owner decision, 2026-12-25):
that merge never reaches the hosted database. The release PR into `main` applies
migrations to Production, and only a human administrator merges it. B1–B3 remain open.

## Pilot blockers

| # | Item | What the owner does | Read-only check afterwards | Evidence | Status |
| --- | --- | --- | --- | --- | --- |
| E1 | Sending domain | Create a Resend sending subdomain (e.g. `mail.<domain>`). Add its SPF and DKIM DNS records. Add a DMARC record, starting at `p=none` with a reporting address (`rua=mailto:…`) | `dig +short TXT <subdomain>` and the DKIM selector record match what Resend shows; Resend dashboard says verified (owner screenshot). `dig +short TXT _dmarc.<domain>` returns a `v=DMARC1` record | 2026-11-12: [#1620](https://github.com/energee/mgr-zero/issues/1620#issuecomment-6845004478) found no DMARC record at either name. The owner deferred the record at `_dmarc.lolev.beer` to sending-domain setup. | open |
| E2 | Supabase Auth SMTP | Point Production Auth SMTP at Resend: host, port, user, sender address | Management API `GET /v1/projects/<ref>/config/auth` shows `smtp_host` and `smtp_admin_email` set. Do not print `smtp_pass` | | open |
| E3 | App send key and scheduler | Set `RESEND_API_KEY`, `ORDER_EMAIL_FROM`, `ORDER_EMAIL_JOB_SECRET` and `APP_URL` for Production in Vercel. Set repository variable `MGR_URL` and secret `ORDER_EMAIL_JOB_SECRET`, equal to the Vercel value, for `.github/workflows/hosted-jobs.yml` | `vercel env ls production` lists all four names (values not pulled). The latest `hosted jobs` run's `order-email` job succeeded (`gh run list --workflow hosted-jobs.yml`) | The 401 incident [#1700](https://github.com/energee/mgr-zero/issues/1700) recovered. The [2026-12-21 order-email job](https://github.com/energee/mgr-zero/actions/runs/50735297965) passed. Recheck the names for the release. A successful job does not prove inbox delivery. | open |
| E4 | Staff invitation delivered (#580, #1318) | Invite a synthetic staff user at an approved inbox. Test Resend and Cancel on a pending invitation. Accept a fresh invitation. | Owner records receipt and sender, confirms the cancelled invite cannot be used and checks the accepted membership in Team. | The [October 26 retest](https://github.com/energee/mgr-zero/issues/1318#issuecomment-6430521376) verified a clear rejection, not successful delivery, Resend or Cancel. | open |
| E5 | Password recovery delivered | Request a reset for that user; complete it | Owner reports receipt and a successful sign-in with the new password | | open |
| E6 | Buyer confirmation delivered (#625) | Confirm a wholesale order for a customer with a linked synthetic buyer | `get_order_email_status` for that order shows `accepted`. Owner confirms the inbox received it; `accepted` alone is not delivery | | open |
| A1 | Public signup off | Turn on `disable_signup` in Production Auth | Auth config shows `disable_signup: true` | 2026-10-26: Management API `GET /v1/projects/<ref>/config/auth` shows `disable_signup: true` | done |
| A2 | Leaked-password protection on | Turn it on in Production Auth | Auth config shows `password_hibp_enabled: true`; the `auth_leaked_password_protection` advisor no longer appears | 2026-10-26: `PATCH` with `password_hibp_enabled: true` returned 402. The setting needs a paid Supabase plan, and the advisor still appears. The owner deferred it past the pilot as an accepted risk: signup is off and a password change needs the current password | deferred |
| D1 | Production deploys from `main` only | Keep the Vercel project's production branch set to `main` | Owner screenshot of Settings → Git. Every Production deployment in `vercel ls --prod` comes from a `main` commit | 2026-11-13: [CLI access restored](https://github.com/energee/mgr-zero/issues/1617#issuecomment-6846762727). The production branch was `main` and the inspected deployment was from `main`. Recheck the release and deployment history. | open |
| B1 | Restore rehearsed | Restore one Production backup into a scratch Supabase project | Owner records backup ID, restore duration and operator. Row counts of `breweries`, `orders` and `inventory_movements` match the source at backup time | 2026-10-30: `supabase backups list` for Production returned `pitr_enabled: false` and `backups: []`. There is nothing to restore from ([#1615](https://github.com/energee/mgr-zero/issues/1615)). 2026-12-24: the manual backup of 2026-12-21 was restored into an empty local stack and every table's row count matched ([steps and results](restore-backup.md)). A scratch hosted project has not been tried | open |
| B2 | Pre-migration backup per release | Before each release migration, take an on-demand backup and record its ID here | The ID appears in `GET /v1/projects/<ref>/database/backups` with a time before the release deployment | 2026-10-30: no backups exist (#1615) | open |
| B3 | Rollback target named | Name the previous deployment to promote if the build fails after migrations | Its SHA is recorded and its code tolerates the new schema | | open |
| N1 | Direct database network access ([#1618](https://github.com/energee/mgr-zero/issues/1618)) | Keep SSL enforcement and limit password custody to Vercel and GitHub secrets. Move migrations out of the Vercel build before restricting access after the pilot. | Confirm the acceptance conditions still hold. | [Owner accepted open network access for the pilot only](https://github.com/energee/mgr-zero/issues/311#issuecomment-6619468723) on 2026-11-03. | accepted for pilot |
| Q1 | QuickBooks invoice push and payment link | Connect the approved QuickBooks company. Push one real invoice; open its payment link | `get_qbo_sync_status` shows the push; owner screenshot of the invoice in QuickBooks | | open |
| Q2 | QuickBooks manual reconciliation (#646) | Run manual payment sync once | `get_qbo_sync_status` shows the operator, last success and no unexplained failure | | open |
| Q3 | QuickBooks recovery (#641) | Disconnect and reconnect, or let a refresh token lapse in a sandbox | `get_qbo_connection` shows state `recovery_required` while broken, then `connected` after reconnect | | open |
| V1 | VoiceOver pass on `/work` (#727) | Record the manual VoiceOver traversal described on #727 | On the chosen release SHA, confirm #789 ancestry and record a passing traversal of the selected tab, changed filter results and labelled tab panel | 2026-10-30: [#789](https://github.com/energee/mgr-zero/pull/789) merged as `3f1271b82a763409e5c58ae4ce90f34d3795fd3a`, verified ancestor of the reviewed `18df6c892`. The owner [closed #727](https://github.com/energee/mgr-zero/issues/727) as code-complete on 2026-10-23; no completed VoiceOver traversal is recorded | open |
| S1 | Pilot scorecard defined (#729) | Name the pilot participants and sign Part A of [`pilot-scorecard.md`](pilot-scorecard.md) before any pilot user starts | Part A sign-off line is filled on `main` | The scorecard is on `main` (#883). [#941](https://github.com/energee/mgr-zero/pull/941) recorded the owner, the 4-week period and the approved M1–M6 targets. Still awaiting the participant names and the owner's Part A sign-off ([#729](https://github.com/energee/mgr-zero/issues/729)) | open |
| R1 | Green CI on the release SHA | Choose the release SHA. Re-run Docker rate-limit failures; never waive them | `gh run list --commit <sha> --workflow ci.yml` shows a completed run with every job successful | 2026-12-19: [both branches require the aggregate GitHub Actions `test` check](https://github.com/energee/mgr-zero/issues/311#issuecomment-7872001326). Verify the selected release SHA separately. | open |
| R2 | Hosted smoke | Run README's login → catalog → inventory on Production as a synthetic staff user | The Production deployment's SHA (`vercel inspect <url>`) equals R1's SHA. Owner records the result and timestamp | The [November deployment check](https://github.com/energee/mgr-zero/issues/311#issuecomment-6846764341) established the deployed revision at that time, not an authenticated smoke result for the chosen release. | open |

[Switch user acceptance](release-checklist.md#switch-user-designated-operator-only)
is separate from the login smoke. [Neither hosted workflow has a recorded pass](https://github.com/energee/mgr-zero/issues/311#issuecomment-7872213619).
For #2214, the designated operator must use approved synthetic non-admin staff
and buyer memberships. Record scope, attribution and exit results separately on
#311. No customer impersonation or production write is authorized by this record.

## Pilot-time, not a launch blocker

| # | Item | What the owner does | Read-only check afterwards | Evidence | Status |
| --- | --- | --- | --- | --- | --- |
| L1 | Latency thresholds (#728) | Fill the authorization table and pick the T4 report in [`pilot-latency-protocol.md`](pilot-latency-protocol.md). Authorize the hosted run on the release SHA in the first pilot weeks | The filled results table is on #311 with the release SHA | Volumes and limits are agreed: ≤1 s warm, ≤3 s cold ([#941](https://github.com/energee/mgr-zero/pull/941)). Local runs at those volumes passed ([#971](https://github.com/energee/mgr-zero/pull/971), [results](pilot-latency-local-2026-10-16.md)). [#1403](https://github.com/energee/mgr-zero/issues/1403) timed three writes on live Production; those are not the protocol's tasks. Still awaiting the owner-authorized hosted run ([#728](https://github.com/energee/mgr-zero/issues/728)) | open |

Include the [additional page and save timings](https://github.com/energee/mgr-zero/issues/728#issuecomment-6701696504)
in L1. Read access does not authorize hosted saves.

For #729, signing Part A is not a successful pilot. Record four weeks of actual
outcomes and attach the [Part B decision](pilot-scorecard.md#part-b-evaluation-during-and-after-the-pilot)
to #311.

## Deferred past the pilot

No code change. Credentials stay unconnected until the owner brings each into scope.

| Item | Runbook |
| --- | --- |
| Square sandbox acceptance: D7 publish, retire, retry, conflict; expected-sales reconciliation | none yet |
| Slack notification install and link, scheduled chat jobs and delivery | [Slack setup and Preview isolation](slack-setup.md) |
| Ask MGR: AI Gateway credits and the hosted composer. Deferred past the pilot by the owner on 2026-10-26 ([#329](https://github.com/energee/mgr-zero/issues/329)) | [`ask-mgr-hosted-verification.md`](ask-mgr-hosted-verification.md) |

## Separate integration checks

- **Preview Slack/chat stays disabled (#2215).** The [December 21 readback](https://github.com/energee/mgr-zero/issues/311#issuecomment-7902656526)
  confirmed five Production-only targets. Existing deployments predate the change.
  Check retained deployments, chat-state isolation, callbacks and external jobs
  before enabling anything. Production channel-bot approval does not cover notifications.
- **Outside agents (#1766).** [Hosted sign-in setup](agent-hosted-setup.md)
  requires separate approval. Record the seven [client checks](../plans/agent-access.md#client-compatibility-r3)
  on #1766. Neither the application smoke nor Ask MGR proves client compatibility.
