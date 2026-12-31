# Buyer order-confirmation email

How the order-confirmation email worker is configured and scheduled, and how an operator reads its failures and recovers.

## Setup

| Setting | Where | Used for |
| --- | --- | --- |
| `ORDER_EMAIL_JOB_SECRET` | Vercel, and an equal GitHub secret | The bearer token of both routes |
| `RESEND_API_KEY`, `ORDER_EMAIL_FROM` | Vercel | Sending |
| `APP_URL` | Vercel | The link in the email. A full URL |
| `MGR_URL` | GitHub repository variable | The origin `hosted-jobs.yml` calls |

Missing configuration refuses the job before any lease. Domain and provider
credentials require user approval (#311). The sending domain's SPF, DKIM and DMARC
records are gate E1 in the [pilot gate status](pilot-gate-status.md).
Tests mock the provider and send no real mail.

## Confirmations

A wholesale confirmation queues mail for the customer's currently linked portal
buyers. No linked buyers produces a blocked `no_recipient` record. Each email has one
recipient, so a buyer never sees another buyer's address. Admin and Sales
can read the email states on the order screen and through the
[Orders API](/docs/api/orders). The status `accepted` means Resend accepted it,
not that it reached an inbox.

A confirmation names the customer account. It gives the brewery's
**Customer-facing phone** when one is set, and links to the order in the portal.
The database does not know the site's address, so each run first calls
`link_order_emails`, which adds the link to saved confirmations no run has
attempted. An attempted email is never changed.

`confirm_order` sends right after its response, through Next's `after()`. That run
needs neither the route nor its secret. Its failures log the same categories and
leave the row queued.

`POST /api/email/jobs/deliver` sends at most ten emails a call.
Due order confirmations go before weekly emails, oldest first within each group.
`.github/workflows/hosted-jobs.yml` calls it hourly, at minute 23, to retry failures
and to catch rows queued outside a request. Nothing time-critical waits for it. The
scheduler is GitHub Actions, chosen when Vercel's Hobby plan ran cron at most daily.
The team has been on Pro since 2026-12-16.
A selected job fails when `MGR_URL` is absent or its call fails. The workflow monitor
opens one issue per failing worker. Repeated failures of the same worker reuse its
open issue without hourly comments.
Measured capacity, lease and burst drain times are in
[worker capacity, 2026-10-23](worker-capacity-local-2026-10-23.md).

Removed buyers or changed addresses suppress pending mail. Before each attempt,
MGR also suppresses confirmations for orders already cancelled. It cannot recall
mail already sent. Historical confirmations are not backfilled, and a failed
email does not undo a confirmed order.

## Weekly release digest

`POST /api/email/jobs/digest` builds and queues the
[weekly release digests](../plans/release-pool-and-ceilings.md), then sends them with
the worker's batch: up to ten batches of ten while the provider accepts mail. The
hourly run sends anything left. `hosted-jobs.yml` calls it daily at 13:07 UTC.

A brewery is included on the weekday an admin chose under **Settings →
Releases → Weekly digest**, and on the following day for catch-up. The default
is **Off**, which queues nothing.

Do not turn the digest on for a brewery with real customer logins until the
wording is approved: the first run emails every portal user.

- One delivery is queued per portal user per week (the key is the Monday of
  that week). Calling the job again, or changing the digest day mid-week,
  queues nothing new, so a re-dispatch is safe.
- A digest row has `digest_week` set and no `order_id`. It does not appear
  in an order's confirmation status.
- A user with nothing to read (no new release, no limit lifting within a week,
  no beer open to everyone) is skipped.
- A failed read queues no partial digests. Re-dispatch `hosted jobs` on the
  chosen day or the following day to retry.
- A beer is new when it opened to the customer on or after the previous digest
  day, so a digest sent a day late skips none. A beer released on a digest day,
  before that day's run, is listed as new twice.
- Failures log `Release digest failure` with a `stage` of `configuration`,
  `read`, `build` or `queue`, and never an address or message body. After
  configuration they also carry the error's `code`. At `read`, `57014` means the
  database read ran out of time: `release_digest_rows` allows itself 60 seconds.

## Status codes

`curl --fail-with-body` fails a workflow run that is not HTTP 200, so the workflow
watcher reports it.

| Status | Deliver route | Digest route |
| --- | --- | --- |
| 503 | No email was accepted and at least one is waiting for a retry, or `undelivered` is above zero | No digest was accepted but some were kept for retry or blocked |
| 200 | Otherwise, including an empty batch and one where the only failures are refused addresses | Otherwise |
| 500 | The worker itself failed | Building, queueing or the worker failed. Queued rows stay queued for the hourly run |
| 401 | The deployed `ORDER_EMAIL_JOB_SECRET` is unset or differs from the GitHub secret | Same |

A 401 comes before any worker log. Set the Vercel Production value equal to the
GitHub secret, redeploy, and re-dispatch `hosted-jobs` (#1700).

`undelivered` counts mail an outage is holding or has lost: emails still waiting
an hour after their first attempt, and emails MGR gave up on in the last day
(`count_undelivered_order_emails`). The alert therefore stays open
after the last retry, and closes by itself a day after the last lost email. Use
that day to find the affected orders and tell those buyers.

A refused address alone never fails the deliver route. Its order warns Admin
and Sales while the order is confirmed or picked. The digest route still fails
when every digest was refused, because no order shows a digest. A digest left
for the hourly run and refused there appears only in the log, as `rejected`.

## Failures and retries

Worker failures log `Order email delivery failure` with a sanitized `stage` and
`category`, `providerStatus` when an HTTP response exists, and an opaque
`deliveryId` once an email is leased. Logs never include recipients, message
contents, credentials, raw provider payloads, or exception messages. The status API
shows only the generic `provider_uncertain` and `provider_rejected` codes.

Retries wait 5, 10, 20, 40, then at most 60 minutes between attempts.
They preserve the original recipient, body, sender and provider key.
[Resend retains idempotency keys for 24 hours](https://resend.com/changelog/idempotency-keys);
MGR stops 23 hours after the first attempt. A blocked uncertain delivery
requires provider investigation and never automatically receives a new key.

Recover before that cutoff, by log category:

| Category and stage | What to do |
| --- | --- |
| `configuration` at configuration | Restore the provider, sender, `APP_URL` or service-client settings before the next scheduled run |
| `authentication` (401/403) at send | Investigate the Resend key and sending domain authorization. Fix approved configuration promptly; these still retry |
| `rate_limit` (429), `outage` (5xx), `concurrent_request` (idempotent 409), `network` (including 408) or `malformed_response` (including an unreadable 409) at send | Investigate provider health or response handling. Let scheduled retries reuse the frozen request |
| `rejected` at send | Investigate the definitive rejection by its HTTP status and delivery ID. The delivery stays blocked |
| `database` at link | Restore database access. No email was leased or sent |
| `database` at lease or record_result | Restore database access. A record_result failure may follow provider acceptance; never create a replacement send |
| `malformed_response` at lease | Investigate the lease RPC contract before restarting. No provider call occurs for an invalid leased batch |
| `lease_lost` at record_result, or `lease_expired` at send | Investigate worker timing and concurrency. Let the lease workflow recover with the same identity. The worker finishes the rest of the batch before returning HTTP 500 |
| `retry_window_expired` | Usually visible only through the status API: the lease RPC blocks expired deliveries before returning them, and the worker logs it only when the cutoff passes after leasing. Investigate the provider's outcome. Do not reset the window, change the provider key, or automatically resend a blocked delivery |
