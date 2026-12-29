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

The procedure is in [`release-checklist.md`](release-checklist.md). This file only tracks the gate.
Each dated entry is evidence for its row, not a release sign-off.
Re-read each setting before marking a row done.

## How to use this record

1. The owner does the step in **What the owner does**.
2. The owner comments on #311 with the date and what changed.
3. An agent runs the **Read-only check** and links its output in **Evidence**.
4. The row becomes **done** only when the evidence matches the release SHA
   and environment it claims.

The only Supabase project is Production, `uogrvqmrbmolvtftotsf`.
The Preview project (`ugzhwxzictzvrzlacjmv`) is gone, and none will be recreated
(owner decision 2026-11-12, [#1616](https://github.com/energee/mgr-zero/issues/1616)).
Vercel Preview deployments must not hold Production Supabase credentials.
On [2026-11-13](https://github.com/energee/mgr-zero/issues/1616#issuecomment-6846763779)
Preview still pointed at the deleted project. Its secret records are separate, but
their values cannot be read, so nothing proves they differ.

**Migration hold:** the [owner accepted running without backups](https://github.com/energee/mgr-zero/issues/1615#issuecomment-6845003886)
on 2026-11-12, then took one manual dump on 2026-12-21. On 2026-12-25 the owner
accepted a manual dump as the release backup and the 2026-12-24 local restore as the
restore test. Supabase's own backups are not required.
A PR with a migration needs no owner approval to merge into `dev` (owner decision, 2026-12-25):
that merge never reaches the hosted database. The release PR into `main` applies
migrations to Production, and only a human administrator merges it. R1, R2, B2 and B3
are repeated for each release.

## Owner decisions, 2026-09-18

- **Pilot scope:** J01 ordering, J02 picked-order adjustment and J06 recovery.
  J03 production recall, J04 taproom, J05 delivery and J07 tap-board review are
  deferred from the pilot. A deferral may not affect stock, money, tenancy,
  authentication or recovery truth.
- **Auth email:** Resend, through the Vercel Marketplace integration. It waits for
  a sending domain (E1).
- **RPC advisor:** accepted as designed. See the
  [accepted advisor findings](release-checklist.md#accepted-advisor-findings).

The in-scope jobs still owe a fresh retest on the release SHA. The
[crosswalk](../audits/2026-09-11-adversarial-walkthrough.md#connected-jobs-crosswalk)
has what each job's code covers since. As of 2026-09-14:

| Job | Evidence then | Still to verify |
| --- | --- | --- |
| J01 ordering | Partial | Fresh cutover, buyer notification, remedies and price-change review |
| J02 picked-order adjustment | Proven locally | The connected 10 ordered → 6 picked → 4 shipped path |
| J06 recovery | Partial | User-visible unknown-save, support and export, and restore recovery |

## Pilot blockers

| # | Item | What the owner does | Read-only check afterwards | Evidence | Status |
| --- | --- | --- | --- | --- | --- |
| E1 | Sending domain | Provision Resend: `vercel integration add resend/resend-email -m domain=<domain> -m region=us-east-1` (terms accepted, nothing provisioned). Create a sending subdomain (e.g. `mail.<domain>`). Add its SPF and DKIM DNS records. Add a DMARC record, starting at `p=none` with a reporting address (`rua=mailto:…`) | `dig +short TXT <subdomain>` and the DKIM selector record match what Resend shows; Resend dashboard says verified (owner screenshot). `dig +short TXT _dmarc.<domain>` returns a `v=DMARC1` record | 2026-11-12: [no DMARC record](https://github.com/energee/mgr-zero/issues/1620#issuecomment-6845004478) at `_dmarc.lolev.beer` or `_dmarc.send.lolev.beer`. The owner deferred adding it at `_dmarc.lolev.beer` to this step | open |
| E2 | Supabase Auth SMTP | Point Production Auth SMTP at Resend: host, port, user, sender address | Management API `GET /v1/projects/<ref>/config/auth` shows `smtp_host` and `smtp_admin_email` set. Do not print `smtp_pass` | | open |
| E3 | App send key and scheduler | Set `RESEND_API_KEY`, `ORDER_EMAIL_FROM`, `ORDER_EMAIL_JOB_SECRET` and `APP_URL` for Production in Vercel. Set repository variable `MGR_URL` and secret `ORDER_EMAIL_JOB_SECRET`, equal to the Vercel value, for `.github/workflows/hosted-jobs.yml` | `vercel env ls production` lists all four names (values not pulled). The latest `hosted jobs` run's `order-email` job succeeded (`gh run list --workflow hosted-jobs.yml`) | The [2026-12-21 order-email job](https://github.com/energee/mgr-zero/actions/runs/50735297965) passed after the 401 incident ([#1700](https://github.com/energee/mgr-zero/issues/1700)). Recheck the names for the release. A successful job does not prove inbox delivery | open |
| E4 | Staff invitation delivered (#580, #1318) | Invite a synthetic staff user at an approved inbox. Test Resend and Cancel on a pending invitation. Accept a fresh invitation. | Owner records receipt and sender, confirms the cancelled invite cannot be used and checks the accepted membership in Team. | The [October 26 retest](https://github.com/energee/mgr-zero/issues/1318#issuecomment-6430521376) proved a clear rejection only, not delivery, Resend or Cancel | open |
| E5 | Password recovery delivered | Request a reset for that user; complete it | Owner reports receipt and a successful sign-in with the new password | | open |
| E6 | Buyer confirmation delivered (#625) | Confirm a wholesale order for a customer with a linked synthetic buyer | `get_order_email_status` for that order shows `accepted`. Owner confirms the inbox received it; `accepted` alone is not delivery | | open |
| A1 | Public signup off | Turn on `disable_signup` in Production Auth | Auth config shows `disable_signup: true` | 2026-10-26: Management API `GET /v1/projects/<ref>/config/auth` shows `disable_signup: true` | done |
| A2 | Leaked-password protection on | Turn it on in Production Auth | Auth config shows `password_hibp_enabled: true`; the `auth_leaked_password_protection` advisor no longer appears | 2026-10-26: needs a paid Supabase plan (`PATCH` returned 402). The owner deferred it past the pilot as an accepted risk: signup is off and a password change needs the current password | deferred |
| D1 | Production deploys from `main` only | Keep the Vercel project's production branch set to `main` | Owner screenshot of Settings → Git. Every Production deployment in `vercel ls --prod` comes from a `main` commit | 2026-11-13: the [production branch and the inspected deployment](https://github.com/energee/mgr-zero/issues/1617#issuecomment-6846762727) were both `main`. Recheck for the release | open |
| B1 | Restore rehearsed | Restore one Production backup into an empty local stack | Owner records backup date, restore duration and operator. Row counts of `breweries`, `orders` and `inventory_movements` match the source at backup time | 2026-12-24: the manual backup of 2026-12-21 was restored into an empty local stack and every table's row count matched ([steps and results](restore-backup.md)). A scratch hosted project has not been tried. The owner accepted the local restore on 2026-12-25 ([#1615](https://github.com/energee/mgr-zero/issues/1615)) | done |
| B2 | Pre-migration backup per release | Before each release with a migration, [take a backup](restore-backup.md#take-a-backup) | The release PR has its time, commit and checksums, and the time is before the merge | 2026-10-30: `supabase backups list` for Production returned `pitr_enabled: false` and `backups: []` (#1615) | open |
| B3 | Rollback target named | Name the previous deployment to promote if the build fails after migrations | Its SHA is recorded and its code tolerates the new schema | | open |
| N1 | Direct database network access ([#1618](https://github.com/energee/mgr-zero/issues/1618)) | Keep SSL enforcement and limit password custody to Vercel and GitHub secrets. Move migrations out of the Vercel build before restricting access after the pilot. | Confirm the acceptance conditions still hold. | [Owner accepted open network access for the pilot only](https://github.com/energee/mgr-zero/issues/311#issuecomment-6619468723) on 2026-11-03. | accepted for pilot |
| Q1 | QuickBooks invoice push and payment link | Follow the [start date steps](../plans/qbo-beer-sales.md#start-date-on-production-2027-01-01), then connect the approved QuickBooks company. Push one real invoice for a sale on or after 2027-01-01; open its payment link | `get_qbo_sync_status` shows the push; owner screenshot of the invoice in QuickBooks | | open |
| Q2 | QuickBooks manual reconciliation (#646) | Run manual payment sync once | `get_qbo_sync_status` shows the operator, last success and no unexplained failure | | open |
| Q3 | QuickBooks recovery (#641) | Disconnect and reconnect, or let a refresh token lapse in a sandbox | `get_qbo_connection` shows state `recovery_required` while broken, then `connected` after reconnect | | open |
| V1 | VoiceOver pass on `/work` (#727) | Run and record the manual check in [`work-tabs-screen-reader.md`](../testing/work-tabs-screen-reader.md) | On the chosen release SHA, confirm #789 ancestry and record a passing traversal of the named Show pick, its selected choice, changed filter results and named result region | [#789](https://github.com/energee/mgr-zero/pull/789) merged as `3f1271b82a763409e5c58ae4ce90f34d3795fd3a`. The owner [closed #727](https://github.com/energee/mgr-zero/issues/727) as code-complete on 2026-10-23. No VoiceOver traversal is recorded | open |
| S1 | Pilot scorecard defined (#729) | Name the pilot participants and sign Part A of [`pilot-scorecard.md`](pilot-scorecard.md) before any pilot user starts | Part A sign-off line is filled on `main` | The owner, the 4-week period and the M1–M6 targets are agreed. Still awaiting the participant names and the owner's Part A sign-off ([#729](https://github.com/energee/mgr-zero/issues/729)) | open |
| R1 | Green CI on the release SHA | Choose the release SHA. Re-run Docker rate-limit failures; never waive them | `gh run list --commit <sha> --workflow ci.yml` shows a completed run with every job successful | 2026-12-19: [both branches require the aggregate GitHub Actions `test` check](https://github.com/energee/mgr-zero/issues/311#issuecomment-7872001326). Verify the chosen release SHA separately | open |
| R2 | Hosted smoke | Run README's login → catalog → inventory on Production as a synthetic staff user | The Production deployment's SHA (`vercel inspect <url>`) equals R1's SHA. Owner records the result and timestamp | No authenticated smoke is recorded. A [2026-11-13 check](https://github.com/energee/mgr-zero/issues/311#issuecomment-6846764341) read only the deployed revision | open |

[Switch user acceptance](release-checklist.md#switch-user-designated-operator-only)
is separate from the login smoke. It passed locally on 2026-12-21, and the owner
closed #2214 without a hosted run because Production holds real business data. No
hosted pass is recorded.
No customer impersonation or production write is authorized by this record.

## Pilot-time, not a launch blocker

| # | Item | What the owner does | Read-only check afterwards | Evidence | Status |
| --- | --- | --- | --- | --- | --- |
| L1 | Latency thresholds (#728) | Fill the authorization table and pick the T4 report in [`pilot-latency-protocol.md`](pilot-latency-protocol.md). Authorize the hosted run on the release SHA in the first pilot weeks. It times page loads only: order submission and confirmation run on a local copy (owner, 2026-12-26) | The filled results table is on #311 with the release SHA | Volumes and limits are agreed: ≤1 s warm, ≤3 s cold ([#941](https://github.com/energee/mgr-zero/pull/941)). [Local runs](pilot-latency-protocol.md#local-run-2026-10-16) at those volumes passed ([#971](https://github.com/energee/mgr-zero/pull/971)). The three live writes timed in [#1403](https://github.com/energee/mgr-zero/issues/1403) are not the protocol's tasks. Still awaiting the owner-authorized hosted run ([#728](https://github.com/energee/mgr-zero/issues/728)) | open |

Include the [additional page and save timings](https://github.com/energee/mgr-zero/issues/728#issuecomment-6701696504)
in L1. Time its pages on hosted and its saves on a local copy, never on Production.

For #729, signing Part A is not a successful pilot. Record four weeks of actual
outcomes and attach the [Part B decision](pilot-scorecard.md#part-b-evaluation-during-and-after-the-pilot)
to #311.

## Deferred past the pilot

No code change. Credentials stay unconnected until the owner brings each into scope.

| Item | Runbook |
| --- | --- |
| Square sandbox acceptance: D7 publish, retire, retry, conflict; expected-sales reconciliation | none yet |
| Slack notification install and link, scheduled chat jobs and delivery | [Slack setup and Preview isolation](slack-setup.md) |
| Ask MGR: AI Gateway credits and the hosted composer (owner, 2026-10-26, [#329](https://github.com/energee/mgr-zero/issues/329)) | [`ask-mgr-hosted-verification.md`](ask-mgr-hosted-verification.md) |

## Separate integration checks

- **Preview Slack/chat stays disabled (#2215).** The [December 21 readback](https://github.com/energee/mgr-zero/issues/311#issuecomment-7902656526)
  confirmed five Production-only targets. Existing deployments predate the change,
  and the owner kept them for now. Check retained deployments, chat-state
  isolation, callbacks and external jobs before enabling anything. Production channel-bot approval does not cover notifications.
- **Outside agents (#1766).** Agent sign-in is in use on Production. The token hook and
  the sign-in check have [no recorded confirmation](agent-hosted-setup.md#state-on-production).
  Record the seven [client checks](../plans/agent-access.md#client-compatibility-r3)
  on #1766. Neither the application smoke nor Ask MGR proves client compatibility.
