<!-- Owner of the app's speed limits, performance rules, current numbers and latency decisions. -->
# Hosted page latency

Status: plan approved by the owner on 2026-11-13. Tasks 1, 3, 4 and 5 shipped, and so did a [second pass](#second-pass-2026-12-15) on 2026-12-15. [What is still open](#open).

This file owns the speed limits, the performance rules and the current numbers.
How to time a request by stage, and the open pilot measurement (#728), are in [`pilot-latency-protocol.md`](../operations/pilot-latency-protocol.md).
Worker throughput is in [`worker-capacity-local-2026-10-23.md`](../operations/worker-capacity-local-2026-10-23.md).

## Limits (owner, 2026-10-28)

| Measure | Limit |
| --- | --- |
| Page | Main content and primary action usable within 2 s |
| Save, warm | Result shown within 1 s |
| Save, cold | Result shown within 3 s |
| The four pilot tasks, T1 to T4 | 1 s warm, 3 s cold (owner, 2026-10-16, #728) |

- Largest Contentful Paint stands in for "usable". It does not prove that every control is ready.
- Network idle is not the measure. Traffic after the page is usable is not a defect.
- Hosted timing is read-only page loads (owner, 2026-10-27). Hosted saves are not timed, because they write real records. Time saves on a local seeded stack.
- One fix per measured slow stage, filed with its numbers. No speculative optimization.

## Rules

**Requests and round trips**

- A page pays one round trip to Supabase, roughly 40–100 ms on hosted, for each read it makes in sequence. Start reads together unless one needs another's result.
- A link to a record does not prefetch (owner, 2026-10-29, #1606). Pass `rowLinkPrefetch(href)` (`lib/mgr/row-link-prefetch.ts`). Otherwise a list runs each record page's reads once per row.
- A navigation link or link tab does not prefetch (D1).
- No route loading skeleton. The owner rejected them in #381 and `tests/page-loading.test.ts` pins that.
- Every read goes through Supabase's API so row-level security applies. Direct SQL from Vercel was modeled, not measured, at about 3x faster on a warm page. It would be an architecture decision, not a latency fix.

**Freshness (owner, 2026-10-16, #759)**

- `list_orders` refreshes every 5 s while its tab is visible, so staff see a buyer's new order within seconds. The target for other people's changes is 5–10 s. Raising it to 10 s or 30 s was not chosen, and 30 s is outside the target.
- Reference lists such as customers, locations and SKUs refresh every 30 s. A few reads run once per input (`lib/commands/query-cache.ts`).
- These are intervals, not a maximum age. A slow request or a lost connection makes data older, and the screen then says it shows last-known data.
- No Realtime service was needed for this.

**Rate limit (owner, 2026-10-16, #759)**

- `consume_command_admission` allows 120 requests a minute per signed-in user. Each request updates that user's single row, so one user's parallel requests wait on each other. It is one budget for every entry point that calls `lib/commands/admission.ts`. It fails closed with a 503.
- Counting only some requests was not chosen, because a burst can pass the limit before it trips. Dropping the limit is not advised before release.
- `/api/command` runs it beside the membership read. A request refused for membership (403) or a changed context (409) counts against the limit; a request with no session (401) does not. The owner accepted that on 2026-12-15.
- `get_cola_image` is counted only on a cache miss, inside its handler.
- Revisit either #759 choice only with measured load and a new owner decision.

**Client bundle**

- `lib/commands/all.ts` is imported by server code only. No client route contained a command registration module when this was measured.
- The Ask MGR conversation loads on first open (`React.lazy` in `components/mgr/composer.tsx`). It holds the AI SDK and Streamdown. Do not import it from `views/composer.tsx` or `E`: that once put markdown into every page, the portal included.
- The outbox view stays in the eager part, so a saved reading can be reached when the conversation chunk fails to load offline.
- `radix-ui` imports already tree-shake, so they need no rewrite and no `optimizePackageImports` entry. `@hugeicons/core-free-icons` has one because it is a single 6,000-line barrel.
- To inspect a bundle, run `bunx next experimental-analyze --output`. It estimates reachable modules. It does not measure transfer size.

**Indexes**

- Do not add an index for every foreign-key column (#1664). A composite key can use an existing index in another column order, and each extra index slows writes. Add one after `EXPLAIN` shows a scan on a real lookup. `tests/schema-rls-indexes.test.ts` checks the named lookups.

## Current numbers

### Hosted

| Measure | Result | Taken |
| --- | --- | --- |
| Postgres, per statement | 2.6 ms average, 171 ms worst | 2026-11-13 |
| One page read as the app saw it | 30–270 ms | 2026-11-13 |
| One Supabase API call that does no database work, warm, from a desk | 57–119 ms, of which 7 ms is behind Supabase's gateway | 2026-11-13 |
| `/login`, cold and warm | 867 ms and 23 ms. A function went cold after 4 to 8 idle minutes | 2026-12-15 |
| `/api/command` read, median of 15 | `list_orders` 173 ms, `list_customers` 144 ms, `list_skus` 290 ms | 2026-12-15 |
| One full load of Orders | 32 and 34 requests, of which 2 and 4 were prefetches (83 and 53 before D1) | 2026-12-15 |
| Nine clicks on Customers and Orders | 114–243 ms | 2026-12-15 |
| First visit to Packaging, 44 reads, no prefetch | 0.99 and 1.02 s, but 2.85–4.50 s in [three loads](#packaging-loaded-slowly-three-times) | 2026-12-15 |
| Three saves in a separate QA brewery ([#1403](https://github.com/energee/mgr-zero/issues/1403)) | Warm medians 0.26, 0.40 and 0.26 s. Cold Complete batch 1.39 s, about 1.1 s of it the function's cold start | 2026-10-26 |

Production held 240 orders, 218 batches, 184 recipes, 448 SKUs and 25 vessels on 2026-11-13.
The #1490 and #1491 pages have not been timed on hosted as a set; that is part of #728.

### Local

Production build, loopback, laptop, October 2026.
These show the app's own cost. Local milliseconds do not predict hosted time.
No run used a phone or a throttled network.

- Today and every Work, Settings and lot trace page showed its main content within 0.60 s on the first load after a restart and 0.28 s warm.
- Confirm, Ship, Delivered, Receive PO and Save ship-to showed their result within 0.24 s cold and 0.21 s warm.
- A lot trace for 155 shipments decoded to 1,090 KB of HTML. No other app page was over 400 KB.
- Splitting out the Ask MGR conversation cut the JavaScript for a direct load of `/orders` from 623,446 to 418,551 encoded bytes, and `/portal` from 550,431 to 396,379.

### Field

Speed Insights is mounted in `app/layout.tsx`, and no field sample is recorded here.
The targets are LCP < 2.5 s, INP < 200 ms, CLS < 0.1, FCP < 1.8 s and TTFB < 800 ms.

## Findings (2026-11-13)

- **F1. The database is not the slow part.** `get_atp` took 7–10 ms in Postgres and 243 ms in the app. The rest is the round trip through Supabase's API.
- **F2. Each round trip has a floor of roughly 40–100 ms.** `list_vessels` is one round trip and took a median of 48 ms on live (52 samples, 29–215 ms).
- **F3. Opening a list sent one server request per row.** `/orders` sent 48. Fixed by task 3.
- **F4. Opening Cellar loaded every vessel page.** It sent 29 requests in about a second, each reading `list_vessels`. Fixed by task 4.
- **F5. A full page load requested every navigation page, twice.** Next does not prefetch a dynamic page's content without a `loading.js`, so each pair returned about 2.7 KB and nothing the click could use. Fixed by task 5.
- **F6. Some first reads cost about 240 ms and the cause is not known.** `get_atp` (243 and 244 ms) and `daily_pick_sheet` (244 and 272 ms) had about 10 ms of database time.
- **F7. Two pages read in sequence**: Taproom and vessel detail. Each Taproom step needs the one before it (task 6).

### Ruled out

| Suspect | Evidence |
| --- | --- |
| Slow queries or missing indexes | 2.6 ms average per statement |
| Stale planner statistics | 18 of 42 tables had none after the data copy. `ANALYZE` was run on 2026-11-13 |
| Regions | Functions run in `iad1` and the database in `us-east-1` |
| Session check on every navigation | `getClaims` verifies the token in the function. Hosted signed with ES256 on 2026-10-26, so the cost is one key fetch of about 0.05–0.075 s per new instance (#1403). With a symmetric key it would call Supabase Auth each time |
| Compute size | Supabase reports 7 ms behind its gateway (D3) |
| Membership lookup per request | Two reads, already parallel and cached per request |
| Table-wide ledger locks | Their part in slow saves was never measured. They were replaced anyway on 2026-11-03 (#1628) |

## Tasks

| # | Task | State |
| --- | --- | --- |
| 1 | Log each Supabase round trip (`timedFetch`, `lib/server-timing.ts`) | Shipped |
| 2 | Record a per-page hosted baseline: requests, round trips and stage time | Open. Belongs with #728 |
| 3 | Sheet links follow the record-link rule | Shipped |
| 4 | Tile and other `E` links follow it too | Shipped |
| 5 | Navigation links do not prefetch (D1) | Shipped 2026-12-15 |
| 6 | Taproom reads in parallel | Done as far as it can be: the labels need the snapshot, and the snapshot needs the location |
| 7 | Vessel detail reads occupancies and the gravity unit beside the vessel list | Open: they still wait for it (`app/(app)/cellar/vessels/[id]/page.tsx`). A missing vessel must stay a real 404 |
| 8 | Explain F6 | Open: check whether those reads are still slow now that the request bursts are gone. If so, file one issue with numbers |

## Second pass (2026-12-15)

Two changes shipped: navigation links stopped prefetching, and the rate-limit check moved beside the membership read.
Both were measured on Production before and after.

- **Rate limit.** Each read on `/api/command` got 47–79 ms faster, one round trip.
- **Prefetch.** A full load of Orders dropped from 83 requests to 32 and 34. Clicks were not slower.
- About 40 links that a page itself draws, such as New order, still used Next's default. They are outside D1.
- With a mouse, a hover used to send a request that could start a cold function before the click. Prefetch off loses that head start, at most the time between the hover and the click. The owner knew this and kept prefetch off.
- After a quiet spell, a request for Packaging sent by hand 3 s before the click cut the response from about 1.0 s to 0.72–0.81 s. Five clicks are too few to settle it.

### Packaging loaded slowly three times

Three first or second visits to Packaging took 2.85, 3.31 and 4.50 s with prefetch off.
Every other first visit took 0.72–1.14 s, and every other repeat visit 0.44–0.70 s.

- In each slow load one request waited 1.1–3.7 s at Supabase's API gateway, while the service behind it answered in 4–14 ms. A different request waited each time.
- Another 0.5–1.7 s passed before Supabase logged the request. Where it went is not known.
- It was not a cold function: Vercel reported a hot start for the two slow loads on the first build, and each slow response began within 0.15 s.
- The evidence does not point to prefetch. A prefetch reads nothing from Supabase, and two first visits without one took 1.0 s on the same build.
- All three came within 11 minutes of a build going live, and Packaging sends 44 reads at once. Whether either matters was not tested.

## Owner decisions

**D1. Prefetch for navigation links: off.** Decided 2026-11-13, confirmed 2026-12-15. It removed about 50 requests from each full page load. The alternative is to prefetch on hover only, which needs one small wrapper component.

**D2. Vercel Speed Insights: yes.** Decided 2026-11-13. It reports nothing until it is enabled in the Vercel dashboard, an ask-first hosted change.

**D3. Larger Supabase compute tier: no, for now.** Decided 2026-11-13. Revisit only if calls wait on the database during bursts.

**D4. Keep functions warm: not chosen.** A cold start adds about 0.85 s to the first request after a quiet spell. The hourly `hosted jobs` run does not keep a function warm. The options are a request every few minutes, a paid plan with warm instances, or accepting it until release. The first two are ask-first. GitHub's schedule can run late or skip under load, and what Vercel's own scheduler allows was not checked.

**D5. Show a revisited page from the browser's cache (`experimental.staleTimes`): tried, not adopted.** At 30 s, twelve clicks made 2 navigation requests instead of 12, and click to content fell from a median of 61 ms to 38 ms locally. But a brand saved through a form that does not refresh was missing when Catalog was reopened. About nine flows save without a refresh, and each would need one first. Switching brewery or portal customer was not tested.

**D6. Replace the per-request CSP nonce so pages can be prerendered: tried, not adopted.** Only `/invite-expired` and about 20 docs pages became static; signed-in pages still render per request. With `experimental.sri` and `script-src 'self'`, Next's inline scripts did not run. Allowing them needs `'unsafe-inline'`, which reverses #1721.

**D7. Hold connections to Supabase open between requests: not adopted.** Node's `fetch` closes an idle connection after about 4 s. Keeping it longer needs `undici` as a direct dependency, which is ask-first. On hosted a trip took about 87 ms, and 84 ms after a 10 s pause. That is close to a new connection from a desk (84 ms), not a warm one (32 ms), so every hosted trip may already open one. The measurement cannot tell.

## How to prove a fix

Take the same readings before and after, on live, with read-only page loads:

1. **Requests per page.** Count log rows per page open: `vercel logs --project mgr-zero --environment production --json`.
2. **Round trips and stage time.** Read the `db` and page-read lines in the same log ([stage timings](../operations/pilot-latency-protocol.md#stage-timings)).
3. **Database time.** Reset `pg_stat_statements`, click through, read it back. Well above 2.6 ms per statement means a new slow query.
4. **Gateway wait.** `supabase logs --remote` with `--from` and `--to`. Without them a custom query covers only the last hour.

Prefetch runs only in a production build.
Compare builds of the same age: the slow Packaging loads all came soon after a build went live.
To estimate a change locally, add 40 ms to every round trip, the low end of F2. It stands in for hosted; it does not measure it.

## Open

- Tasks 2, 7 and 8 above.
- Why Supabase's gateway made Packaging's requests wait.
- One `/api/command` read got no answer in 30 s, three minutes after a build went live on 2026-12-15. Neither log explains it. The 90 timed reads after it were normal.
- D4: whether to keep functions warm.
- Whether Speed Insights has been turned on since D2 is not recorded.
