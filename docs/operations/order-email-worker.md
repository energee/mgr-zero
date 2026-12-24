# Buyer order-confirmation email

How the order-confirmation email worker is configured and scheduled, and how an operator reads its failures and recovers.

## Weekly release digest

The same worker also delivers the weekly release digest
(`docs/plans/release-pool-and-ceilings.md`). `POST /api/email/jobs/digest`
builds and queues the digests, then sends them with the worker's batch. It
leases batches of ten while the provider accepts mail, up to ten batches; the
hourly worker run sends anything left. It takes the same bearer token
(`ORDER_EMAIL_JOB_SECRET`), the worker's `RESEND_API_KEY` and `ORDER_EMAIL_FROM`,
and `APP_URL` for the link in the email. `.github/workflows/hosted-jobs.yml` calls it once a day at 13:07 UTC.
A brewery is included on the weekday an admin chose under **Settings →
Releases → Weekly digest** and the following day for catch-up. The default
is **Off**, which queues nothing.

- One delivery is queued per portal user per week (the key is the Monday of
  that week). Calling the job again, or changing the digest day mid-week,
  queues nothing new, so a re-dispatch is safe.
- A digest row has `digest_week` set and no `order_id`. It does not appear
  in an order's confirmation status.
- A user with nothing to read (no new release, no limit lifting within a week,
  no beer open to everyone) is skipped.
- If the scheduled run is missed, the next day's run catches up automatically.
  A failed read queues no partial digests. Re-dispatch `hosted jobs` on the
  chosen day or the following day to retry.
- Failures log `Release digest failure` with a `stage` of `configuration`,
  `read`, `build` or `queue`, and never an address or message body. The
  route answers a generic HTTP 500.
- Delivery failures after queueing are the worker failures described below.
  The route answers HTTP 503 when no digest was accepted but some were kept
  for retry or blocked, and HTTP 500 when the worker throws. Queued rows stay
  queued for the hourly run.

Do not turn the digest on for a brewery with real customer logins until the
wording is approved: the first run emails every portal user.

Wholesale confirmation queues mail for the customer's currently linked portal
buyers. No linked buyers produces a blocked `no_recipient` record. Admin/Sales
can read confirmation email states on the order screen and through the
[Orders API](/docs/api/orders). The status `accepted` means Resend accepted it,
not that it reached an inbox.

A confirmation names the customer account. It gives the brewery's
**Customer-facing phone** when one is set, and links to the order in the portal. The database does
not know the site's address, so each run first calls `link_order_emails`, which
adds the link to saved confirmations no run has attempted. An attempted email is
never changed.

The internal `POST /api/email/jobs/deliver` worker requires a bearer token
matching `ORDER_EMAIL_JOB_SECRET`. It uses `RESEND_API_KEY` and
`ORDER_EMAIL_FROM`, and `APP_URL` for the order link; missing configuration refuses the job before any lease.
Each call processes at most ten emails. `confirm_order` runs the same batch
through Next's `after()` once its response is sent, so a new confirmation
goes out within seconds without the route or its secret. That run's failures
log the same categories and leave the row queued. `.github/workflows/hosted-jobs.yml`
calls the route hourly, at minute 23, as the retry path and as a backstop for
rows queued outside a request (Vercel Hobby cron is daily at most). Nothing
time-critical waits for it: confirmations and digests send when they are queued. It needs the
repository variable `MGR_URL` and the secret `ORDER_EMAIL_JOB_SECRET`, equal to
the Vercel value. A selected job fails when `MGR_URL` is absent or its call fails.
The workflow monitor opens one issue per failing worker, so an open email-worker
issue does not hide a new retention failure. Repeated failures of the same worker
reuse its open issue without adding hourly comments.
Measured capacity, lease and burst drain times are in
[worker capacity, 2026-10-23](worker-capacity-local-2026-10-23.md).
Domain and provider credentials require user approval (#311).

The sending domain needs SPF, DKIM and a DMARC record (gate E1 on #311).
Start DMARC at `p=none` with a reporting address (`rua=mailto:…`).
Check it read-only with `dig +short TXT _dmarc.<domain>`.
On 2026-10-29 no DMARC record existed (#1620).
Tests mock the provider and send no real mail.

## Failures and retries

Worker failures emit `Order email delivery failure` with sanitized `stage` and
`category` fields. Provider failures include `providerStatus` when an HTTP
response exists. A validated opaque `deliveryId` identifies a leased delivery;
logs never include recipients, message contents, credentials, raw provider
payloads, or exception messages. The status API keeps its existing generic
`provider_uncertain` / `provider_rejected` codes; detailed causes are operator
logs, not customer-facing fields. The hosted-jobs workflow's
`curl --fail-with-body` fails a run that is not HTTP 200, so the workflow watcher
reports it. The deliver route answers:

| Status | When |
| --- | --- |
| 503 | No email was accepted and at least one is waiting for a retry, or `undelivered` is above zero |
| 200 | Otherwise, including an empty batch and one where the only failures are refused addresses |
| 500 | The worker itself failed |

`undelivered` counts mail an outage is holding or has lost: emails still waiting
an hour after their first attempt, and emails MGR gave up on in the last day
(`count_undelivered_order_emails`). The alert therefore stays open
after the last retry, and closes by itself a day after the last lost email. Use
that day to find the affected orders and tell those buyers.

A refused address alone never fails this route. Its order warns Admin
and Sales while the order is confirmed or picked. The digest route still fails
when every digest was refused, because no order shows a digest. A digest left
for the hourly run and refused there appears only in the log, as `rejected`.

A 401 from `/api/email/jobs/deliver` itself fails before any worker log.
It means the deployed `ORDER_EMAIL_JOB_SECRET` is unset or differs from the
GitHub secret (`lib/jobs/auth.ts`). Set the Vercel Production value equal to the
GitHub secret, redeploy, and re-dispatch `hosted-jobs` (#1700).

Use the log category to recover before the saved 23-hour cutoff:
- `configuration` at the configuration stage: restore the worker's provider,
  sender, `APP_URL` (a full URL), or service-client settings before the next scheduled run.
- `authentication` with HTTP 401/403: investigate the Resend key and sending
  domain authorization. Fix approved configuration promptly; these still retry.
- `rate_limit` (429), `outage` (5xx), `concurrent_request` (idempotent 409),
  `network` (including HTTP 408), or `malformed_response` (including an
  unreadable 409 conflict) at send: investigate provider health or
  response handling and let scheduled retries reuse the frozen request.
- `database` at link: restore database access. No email was leased or sent.
- `rejected` at send: investigate the definitive provider rejection using its
  HTTP status and delivery identity; the existing delivery stays blocked.
- `database` at lease or record_result: restore database access. A record_result
  failure may follow provider acceptance; never create a replacement send.
- `malformed_response` at lease: investigate the lease RPC contract before
  restarting. No provider call occurs for an invalid leased batch.
- `lease_lost` at record_result or `lease_expired` at send: investigate worker
  timing/concurrency; let the lease workflow recover with the same identity.
  The worker finishes the rest of the batch before returning HTTP 500.
- `retry_window_expired`: the lease RPC normally blocks expired deliveries
  before returning them, so inspect this code through the status API. The worker
  logs it only when the cutoff passes after leasing. Investigate the provider's
  outcome; do not reset the window, change the provider key, or automatically
  resend a blocked delivery.

Retries wait 5, 10, 20, 40, then at most 60 minutes between attempts.
They preserve the original recipient, body, sender and provider key.
[Resend retains idempotency keys for 24 hours](https://resend.com/changelog/idempotency-keys);
MGR stops after 23 hours from the first attempt. A blocked uncertain delivery
requires provider investigation and never automatically receives a new key.
Removed buyers or changed addresses suppress pending mail. Existing historical
confirmations are not backfilled, and a confirmed order is not undone by a
failed email.
