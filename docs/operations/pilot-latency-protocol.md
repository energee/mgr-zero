<!-- Protocol for timing four core tasks at pilot data volumes (#728), and how to read stage timings; evidence goes to #311. -->
# Pilot latency protocol

Status: **volumes and limits agreed 2026-10-16; authorization awaiting owner**. Owner: Ted.
Tracks [#728](https://github.com/energee/mgr-zero/issues/728), gate L1 in [`pilot-gate-status.md`](pilot-gate-status.md). Evidence goes to the release index [#311](https://github.com/energee/mgr-zero/issues/311).

This is release evidence, not a claim that the app is slow.
It is pilot-time work, not a launch blocker (#311, 2026-10-11): measure during the pilot's first weeks.
General page and save limits, performance rules and current numbers are in [`hosted-latency.md`](../plans/hosted-latency.md).

## Authorization required before running

Nothing here may run until the owner records each item.

| Item | Owner decision |
| --- | --- |
| Environment | Name the disposable environment, or name the pilot environment for read-only timing. |
| Dataset source | Real pilot data as it accumulates, or an approved disposable copy. Name which. |
| Timed writes | Name where order submission (T2) and confirmation (T3) may run. |
| Accounts | Name the staff and buyer accounts used for timing. |

Fixed limits, not owner choices:

- No production writes beyond those timed writes; no bulk load into production.
- No hosted setting changes.
- No new dependency or analytics package; a stopwatch or the browser's network panel is enough.

Authorized by: ____________ Date: ____________ Environment: ____________

## Pilot dataset volumes

Agreed by the owner on 2026-10-16.
They are 3× the pilot brewery's expected size: about 50 SKUs, 30 customers and 30 orders a week over 2 years (about 3,000 orders).
A run well below these volumes is not evidence for #728.

| Measure | Agreed value | Measured count at run |
| --- | ---: | ---: |
| Active SKUs | 150 | |
| Customers | 90 | |
| Ship-tos | 120 | |
| Orders in history | 9,000 | |
| Order lines in history | 45,000 | |
| Inventory ledger rows | 90,000 | |
| Invoices in history | 9,000 | |

## Tasks and limits

Each task starts at the user's action and ends when the result is usable on screen.
The agreed limit for every task is **1 s warm and 3 s cold** (owner, 2026-10-16).

| # | Task | Start | End | Route |
| --- | --- | --- | --- | --- |
| T1 | Older-order lookup (staff) | Search submitted for an order at least 6 months old | That order's detail is readable | `/orders` → `/orders/[id]` |
| T2 | Buyer order submission | Buyer selects **Place order** on a reviewed cart | The submitted order is shown | `/portal` |
| T3 | Staff confirmation | Staff presses confirm on the T2 order | Order shows as confirmed | `/orders/[id]/confirm` |
| T4 | Representative report | Report requested | Report is fully rendered | Owner picks one; proposal: the compliance period at `/compliance/[period]` |

- A task passes when the median of the warm runs is within the warm limit.
- The first cold run (first load after a deploy or an idle period) must be within the cold limit.
- Any failed run counts against the task, whatever its time.
- Keep every run, slow ones included. Do not replace one.

## What to record per run set

| Field | Example |
| --- | --- |
| Environment | Project name and region, never keys |
| Device | Model, OS, browser and version |
| Network | Wired, office Wi-Fi, or phone hotspot |
| Elapsed times | Every run in seconds; at least 5 warm runs per task |
| Failures | Error text, timestamp, and whether a retry succeeded |

## Pages to re-time on hosted

#1490 and #1491 closed on 2026-11-07 with their code causes fixed.
Their hosted re-time is now part of #728.
Use the page limit in [`hosted-latency.md`](../plans/hosted-latency.md#limits-owner-2026-10-28).

- **Work (#1490):** Today, Work, New order, Order detail, Confirm order, New route, Transfers, Purchase orders, PO detail, Vendors, Batches, Packaging, Pick and Replenishment.
- **More (#1491):** `/compliance/lots/<id>`, `/settings`, `/settings/import`, and the Monthly / Quarterly / Annual switch on `/compliance`. Open an existing lot; do not create one.

Use an owner-approved existing staff login.
Record the deployment SHA, one first-browser load and at least three warm loads per page, with main content, first byte, payload size and the [stages](#stage-timings).
A first-browser load is not proof of a cold function.
If the headers or logs are not available, record that gap. Do not infer the slow stage.
Read access does not authorize hosted saves: do not run Confirm, Ship, Delivered, Receive PO or Save ship-to to time them.

## Stage timings

The app reports where a request's server time went, in the Server-Timing form `name;dur=ms`.
Only stage names, command names and durations are written: never ids, secrets, inputs or query text.
The code is `lib/server-timing.ts`.

| Stage | Where it is reported | What it times |
| --- | --- | --- |
| `session` | `Server-Timing` header on every staff and portal page load and client navigation (`proxy.ts`) | The session refresh before the page renders |
| `auth` | `Server-Timing` header on every `/api/command` response | Building the caller's context: session or bearer token, and membership |
| `admission` | Same header | The rate-limit check. It starts once the session or token is verified and overlaps the rest of `auth` |
| `command` | Same header | The command or query itself, including its RPC |
| `shell` | Function log line | The staff layout's brewery, identity and membership reads |
| `<command name>`, for example `trace_lot` | Function log line | One staff page read through `runPageQuery` or `optionalPageQuery` |
| `db` | Function log line, one per round trip | One call from the signed-in server client to Supabase's database API |
| `supabase` | Function log line, one per round trip | One call from that client to any other Supabase API, such as Auth |
| `db_upstream`, `supabase_upstream` | Same line as its round trip | The time Supabase reports behind its gateway. The rest of the round trip is network and gateway time |

- Server components cannot set response headers, so the shell and page reads go to the function log, one JSON line each: `{"event":"server_timing","timing":"trace_lot;dur=48.1"}`.
- A stage that fails is still timed. Later stages are then missing because they never ran.
- `auth` and `admission` overlap, so the three save stages do not add up. The time before `command` is at least the longer of the two.
- The layout and the page render at the same time, so their stages overlap too.
- A page read's round trips are logged before the read's own line.
- `/docs` pages skip the session refresh and send no stages.

### Reading it

1. **In the browser.** Open DevTools, Network, select the document or the `/api/command` request, then the Timing tab. Or run `performance.getEntriesByType("navigation")[0].serverTiming` in the console for the page load.
2. **In the function log.** Find the same request in the Vercel function logs and read its `server_timing` lines. Reading hosted logs needs owner access.
3. **Split the time.**
   - Network and cold start: the browser's waiting time (time to first byte) minus the server stages.
   - Session: the `session` stage.
   - Page reads: the longest of `shell` and the page's read lines.
   - Save: the `command` stage.

A large gap between time to first byte and the stages points at a cold start or the network.
A large `command` or read stage points at that RPC.
File each slow stage as its own fix, with its numbers.

### Ledger lock waits

Most stock writers lock per brewery and ledger table, with advisory locks (`20261104010440_brewery_ledger_locks.sql`, #1628).
The table-wide locks they replaced were never shown to have caused the slow hosted Ship in #1490.
A wait on one now shows in `pg_stat_activity` as `wait_event_type = 'Lock'` and `wait_event = 'advisory'`; `pg_blocking_pids(pid)` names the holder.
Hosted already logs lock waits: `log_lock_waits` was `on` and `deadlock_timeout` `1s` on 2026-10-30.
Observe a wait that happens by itself. Do not trigger a Ship or a competing write, run a manual vacuum or change a setting to reproduce one.
Do not publish raw log statements that contain request inputs.

## Local run, 2026-10-16

This run supplements #728. It does not fill the authorization table or replace the real pilot measurement.
All four tasks met the limits, with no task errors in 32 runs.

| Task | First cold (s) | Slowest cold (s) | Warm median (s) | Slowest warm (s) |
| --- | ---: | ---: | ---: | ---: |
| T1 Older-order lookup | 0.56 | 0.93 | 0.61 | 0.68 |
| T2 Buyer submission | 1.07 | 1.07 | 0.23 | 0.30 |
| T3 Staff confirmation | 1.22 | 1.22 | 0.36 | 0.55 |
| T4 September compliance report | 1.12 | 1.12 | 0.76 | **1.05** |

One warm T4 run took 1.046 s. It passes, because the rule uses the median. Its cause was not established.

- Revision `b74c62086`, production build, MacBook Air M4, loopback, one user, three cold and five warm runs per task. The [raw runs](pilot-latency-local-2026-10-16.json) hold every sample and the excluded attempts.
- "Cold" means only that the Node process was new. The browser, Postgres and OS caches stayed warm, so this is not a hosted cold start.
- The dataset met the agreed volumes but was synthetic: one warehouse, can-case SKUs only, evenly spaced orders, no cellar, keg or multi-state data. The September report covered 3,700 ledger rows and 370 invoices.
- The clock ran in the page, from the click or input event until the task's own result was in the page plus two animation frames. A finished network response did not count as usable.
- The dataset loader and the harness were not committed.

## Results

Fill one row per task per run set.
Attach the completed table to #311 with the release SHA.
Triage each measured failure as its own issue.

| Date | Release SHA | Task | Condition | Runs | Median (s) | Max (s) | Failures | Within agreed limit | Operator |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- |
| | | T1 | cold | | | | | | |
| | | T1 | warm | | | | | | |
| | | T2 | cold | | | | | | |
| | | T2 | warm | | | | | | |
| | | T3 | cold | | | | | | |
| | | T3 | warm | | | | | | |
| | | T4 | cold | | | | | | |
| | | T4 | warm | | | | | | |

Out of scope: load or concurrency testing, and optimization before a measured failure.
