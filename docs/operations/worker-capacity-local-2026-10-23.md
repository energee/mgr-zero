# Notification worker capacity, local measurement (2026-10-23)

Capacity of the order-email worker, chat delivery and the chat scan, measured on a laptop against fake providers ([#936](https://github.com/energee/mgr-zero/issues/936), closed 2026-10-26).
Nothing here was measured on hosted: not scheduler delay, function deadlines, or real Resend and Slack latency.

**There is headroom for a one-brewery pilot.** Targets for burst size and delay are [not agreed](#before-changing-anything).

| Worker | Capacity |
| --- | --- |
| Order email | 10 messages per call |
| Chat delivery, one conversation | 40–55 messages a minute at 500–100 ms per send |
| Chat delivery, ten conversations | 111–583 messages a minute at 500–0 ms per send |
| Chat scan | About 8 ms per brewery |

The numbers are from `a7e6f3008` on Postgres 17.11, Apple M4 and loopback.
Workers ran back to back, so they show capacity, not a schedule.

## Order email

One call leases at most 10 rows for 10 minutes (`lease_order_emails`) and sends them one at a time.

- **Speed is not the limit.** Ten sends take 1.1 s at 100 ms per send and 5.1 s at 500 ms.
- **The schedule limits only retries.** `confirm_order` and the digest route send as soon as they queue. `hosted-jobs.yml` calls the worker hourly for what failed, so a backlog of B failed sends needs up to B ÷ 10 hourly runs.
- **A call fits its lease.** If every send hangs until the 15 s transport timeout, a call takes about 150 s. That is under the workflow's 240 s curl cap and the 600 s lease. Only a send cycle over 24 s would pass the cap.
- **Failures keep their rows.** A 429 makes a row due again in 5 minutes. If a worker dies, its rows wait out the 10-minute lease and are then sent once, with the same idempotency key.

## Chat delivery

A batch leases up to 50 rows (the RPC allows 100) for 60 s, sends one at a time, and stops when under 5 s of lease is left (#1186).
Sends to one conversation stay at least 1 s apart (`lib/chat/pacing.ts`).
A row costs about 20–40 ms of database work beyond the provider call.

| Case | Rows that fit one batch | Messages a minute |
| --- | --- | --- |
| One conversation | 55 s ÷ (1 s + latency): 50 rows at 100 ms, 37–38 at 500 ms | 60 ÷ (1 + latency in s) |
| Many conversations | 55 s ÷ (latency + 40 ms): 100 rows at about 0.5 s | 302 at 100 ms, 111 at 500 ms |

- Rows a batch does not reach are leased again by the next one, without a duplicate.
- Two workers at once split 100 rows with no duplicates (`skip locked`).
- A send that outlives the 5 s margin can be posted twice when another worker runs. The shared Slack client therefore has a 3 s timeout, no retries and no waiting on a 429 (`lib/chat/slack-adapter.ts`, #1249). `tests/chat-slack-client.test.ts` covers it.
- That is not proof of exactly-once delivery. Slack can accept a post before the client times out.
- One batch stalled for 243 s in the first run and did not repeat in three reruns. Its cause is unknown.
- **No schedule yet.** `hosted-jobs.yml` does not call the chat scan or delivery routes. Scheduling them belongs to #311.

## Chat scan

Breweries are scanned one after another: 50 took 0.38 s.
One brewery took 5 ms with no open submitted orders and 16 ms with 500.
Hosted adds one round trip per brewery. Even at 100 ms each, 50 breweries take 5 s.
Only submitted orders were seeded, not picks, deliveries or fermentation readings.

## Before changing anything

The [owner review of 2026-10-26](https://github.com/energee/mgr-zero/issues/936#issuecomment-6405906115) parked this work.

- **Owner:** agree burst size, arrival rate and acceptable delay, separately for email and chat.
- **Hosted, with approval:** record queue depth, age of the oldest pending job, actual start times and function deadlines. The email, scan and delivery routes set no `maxDuration`, so the Vercel project default applies.
- **Providers, with approval:** measure real Resend and Slack latency and throttling.
- **Change code only on evidence:** an email backlog older than one cron interval, or scheduled chat runs that keep leaving rows behind. Then lower the chat batch limit, or raise the email batch size in a new migration. Do not add concurrency, a second queue or a faster schedule first.
