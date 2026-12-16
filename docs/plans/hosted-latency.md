<!-- Plan for making live (hosted) staff pages measurably faster. Written 2026-11-13 from the first signed-in hosted measurement. -->
# Hosted page latency

Status: approved by the owner on 2026-11-13, with decisions D1–D3 as recommended. Tasks 1, 3 and 4 ship with this plan; the rest follow the baseline in task 2.
Task 5 shipped on 2026-12-15 with the [second pass](#second-pass-2026-12-15), which also lists four decisions still open.
Branch: `perf/hosted-latency` (worktree `.agents/worktrees/docs-hosted-latency-plan`), based on `main` @ 43181bf4d.

## Goal

Live staff pages feel slower than local ones.
This plan names the causes that were measured on live, and one fix per cause, each with a number to beat.

The limits are the owner's from 2026-10-28 (`docs/operations/work-and-more-latency-2026-10-28.md`):

| Measure | Limit |
| --- | --- |
| Page | Main content and primary action usable within 2 s |
| Save, warm | Result shown within 1 s |
| Save, cold | Result shown within 3 s |

This is also the hosted signed-in measurement that #1490's record left open, and it feeds #728.

## What was measured (2026-11-13)

The owner clicked through live staff pages after the dev data was copied to Production.
Two sources were read for that window.

| Source | How | What it shows |
| --- | --- | --- |
| Postgres | `pg_stat_statements`, reset before the click-through | Time spent inside the database |
| Vercel | `vercel logs --project mgr-zero --environment production --json` | Every server request, and the `server_timing` stage lines the app already writes |
| Supabase API | `curl` on one warm connection from a desk machine | The cost of one round trip that does almost no database work |

Production data at the time: 240 orders, 218 batches, 184 recipes, 448 SKUs, 25 vessels.

### Numbers

| Measure | Result |
| --- | --- |
| Statements Postgres ran | 484 |
| Total time inside Postgres | 1.25 s |
| Average per statement | 2.6 ms |
| Slowest statement | 80 ms average, 171 ms worst (a label-image call) |
| Server requests logged in 12 minutes | 379 rows, none served from cache |
| A page read as the app saw it | 30–270 ms |
| One trivial Supabase API call, warm connection | 57–119 ms, of which Supabase reports 7 ms behind its gateway |
| Home page shell, first load | 600 ms, seen once |

The Postgres window is shorter than the Vercel window.
The statement counters were reset partway through, so they cover only the last bursts.

## Findings

Each finding has its evidence and the file that causes it.

### F1. The database is not the slow part

Postgres averaged 2.6 ms per statement.
The same reads cost the app 30–270 ms each.
`get_atp` took 7–10 ms in Postgres and 243 ms in the app.
The difference is spent on the round trip through Supabase's API, not on the query.

### F2. Each round trip has a floor of roughly 40–100 ms

A Supabase API call that the database rejects at once took 57–119 ms on a warm connection.
Supabase's own header (`x-envoy-upstream-service-time`) put the work behind its gateway at 7 ms.
`list_vessels` is a single round trip and took a median of 48 ms on live (52 samples, 29–215 ms).
So a page pays this floor once for every round trip it makes in sequence.

The desk measurement includes the desk's own network distance (about 12 ms).
The floor from inside Vercel is not yet measured directly; task 1 measures it.

### F3. Opening a list sends one server request per row

A row that opens a record sheet links to the same page with `?<param>=<id>` added.
`SheetLink` (`components/mgr/order-sheet-link.tsx`) gives that link no prefetch rule, so Next requests it as soon as the row is in view.

| Page opened | Requests to the same page |
| --- | --- |
| `/orders` | 22 in each burst, 48 in all |
| `/` (Today) | 19 |
| `/customers` | 17 |
| `/catalog` | 13 |

#1606 turned prefetch off for record links through `rowLinkPrefetch` (`lib/mgr/row-link-prefetch.ts`).
`SheetLink` was not one of its callers.

### F4. Opening Cellar loads every vessel page

Each vessel tile links to `/cellar/vessels/<id>`.
The tile link in `E.tiles` (`components/mgr/e.tsx`) has no prefetch rule either.
Opening `/cellar` sent 29 vessel-page requests in about one second, and each ran `list_vessels` through the page's `generateMetadata`.
That is the same defect #1606 fixed for table rows, on a link that fix did not cover.

### F5. Every full page load requests every navigation page, twice

A full load of a staff page was followed by requests for about 30 navigation pages, in two rounds about 1.5 s apart (80 log rows in 5 s).
The navigation links are in `components/mgr/app-shell.tsx` (sidebar tabs, sidebar children and the phone tab bar).
This version's Next.js guide says a dynamic page is not prefetched unless it has a `loading.js`.
No staff route has one, by the owner's decision in #381.
So these requests reach the server and bring back nothing that makes the later click faster.

What each of these requests returns was not inspected.
Task 5 confirms it before anything is turned off.

Confirmed on 2026-12-15: each link sent two requests, a route tree of about 1.0 KB and a response of about 1.65 KB with no page content.
A click then made one navigation request that carried the whole page, with or without the prefetch.
It was measured on Production the same day: see the [hosted result](#hosted-result-2026-12-15).

### F6. Some first reads cost about 240 ms and the cause is not known

`get_atp` (243 and 244 ms) and `daily_pick_sheet` (244 and 272 ms) were far above the floor in F2.
Their database time was about 10 ms.
The stage timer wraps a whole read, so it cannot say whether the time went to a new connection, to waiting behind the request bursts in F3–F5, or to the API itself.
Task 1 splits it.

### F7. A few pages read in sequence

Most pages already read in parallel: 54 of the 90 staff pages use `Promise.all`.
Two do not:

- `app/(app)/taproom/page.tsx` reads locations, then a count snapshot, then print labels, one after another.
- `app/(app)/cellar/vessels/[id]/page.tsx` reads all vessels, then occupancies and the unit, then readings: three steps.

At the F2 floor, each extra step costs about 40–100 ms.

## Ruled out

| Suspect | Evidence | Outcome |
| --- | --- | --- |
| Slow queries or missing indexes | 2.6 ms average, 171 ms worst | No index work in this plan |
| Stale planner statistics after the copy | 18 of 42 tables had none; `ANALYZE` was run on 2026-11-13 | Done |
| Vercel and Supabase in different regions | Functions run in `iad1`; the database is in `us-east-1` | No change |
| Session check on every navigation | `proxy.ts` verifies the token locally with `getClaims` | No change |
| Database compute size | Supabase reports 7 ms behind its gateway | Not recommended; see decision D3 |
| Membership lookup per request | Two reads, already parallel and cached per request | No change |

## Not proposed

- **Route loading skeletons.** The owner rejected them in #381 and `tests/page-loading.test.ts` pins that.
- **Connecting to Postgres directly from Vercel.** Every read goes through the API so row-level security applies. Changing that is an architecture decision, not a latency fix.
- **Caching page data.** Nothing measured here needs it yet.

## Tasks

Each code task starts with its failing test, per the operating loop.
Link rendering is the exception: the rule is tested, and the rendered page is checked by counting requests.

### Phase A: measure per round trip (do first)

**1. Log round trips per request.**
- Files: `lib/supabase/server.ts`, `lib/server-timing.ts`.
- Change: the server client gets a `fetch` (`timedFetch`) that logs each round trip on its own line: `db` for a database read, `supabase` for any other call, and `<name>_upstream` for the time Supabase reports behind its gateway. No ids, paths or query text are logged, matching the existing rule in `lib/server-timing.ts`.
- Reuse: `timeStage`, `logServerTiming` and the `Stages` type. No new log format.
- Test first: `tests/server-timing.test.ts`, cases for a database trip with its upstream time, a non-database trip, and a failed trip.
- Accept: `bunx vitest run tests/server-timing.test.ts`, `bunx tsc --noEmit`.
- Depends on: nothing.

**2. Record the hosted baseline.**
- File: `docs/operations/hosted-latency-2026-11-13.md` (new), linked from `docs/operations/pilot-latency-protocol.md`.
- Content: the numbers in this plan, the exact `vercel logs` and `pg_stat_statements` commands, and a per-page table of requests, round trips and stage time once task 1 is live.
- Accept: `bunx vitest run tests/docs.test.ts tests/design-docs.test.ts`.
- Depends on: task 1 deployed, then one owner click-through.

### Phase B: stop requests that buy nothing

**3. Sheet links follow the record-link rule.**
- File: `components/mgr/order-sheet-link.tsx`.
- Change: `SheetLink` passes `prefetch={rowLinkPrefetch(href)}`. The href already carries the record id, so the existing rule returns `false`.
- Test first: `tests/row-link-prefetch.test.ts`, a case that a sheet href (`/orders?order=<uuid>`) is not prefetched.
- Accept: the test, plus a request count: opening `/orders` sends no request per row (48 before).
- Depends on: nothing. Parallel with 4.

**4. Tile and other `E` links follow the record-link rule.**
- File: `components/mgr/e.tsx` (`E.tiles`, and the three other `<Link>` sites that take a caller's href).
- Change: each passes `prefetch={rowLinkPrefetch(href)}`.
- Test first: `tests/row-link-prefetch.test.ts`, a case for a vessel href; `tests/mgr-screens.test.ts` must stay green.
- Accept: opening `/cellar` sends no vessel-page request (29 before).
- Depends on: nothing. Parallel with 3.

**5. Navigation links: confirm, then decide (D1).**
- File: `components/mgr/app-shell.tsx`.
- First: on a preview deployment, compare click-to-content for five navigation pages with prefetch on and off, and record what a prefetch response contains.
- Then, if the owner chooses D1: the three navigation `<Link>` sites pass `prefetch={false}`.
- Accept: a full page load sends no navigation-page requests (about 60 before), and click-to-content is not slower.
- Depends on: task 1, for the comparison numbers.
- Measured on Production on 2026-12-15: see the [hosted result](#hosted-result-2026-12-15). Prefetch stays off.
- Done in code on 2026-12-15, with the numbers in the [second pass](#second-pass-2026-12-15). The comparison ran on a local production build, not on a preview deployment as this task asked, because a Preview deployment may not hold Production Supabase credentials. A local run has no cold function, so the first click after a quiet spell is not confirmed on hosted; the second pass says what to check. The tab bar's link tabs (`TabBar` in `components/mgr/qty.tsx`) follow the same rule.

### Phase C: fewer steps per page

**6. Taproom reads in parallel.**
- File: `app/(app)/taproom/page.tsx`.
- Change: reads that do not need each other's result start together. The print labels need the snapshot's revision, so that pair stays in order.
- Test first: the page's existing view test covers the output; the gain is read from task 1's `db` lines and the read's stage time.
- Accept: `/taproom` stage time drops by at least one round trip.
- Depends on: task 1.

**7. Vessel detail reads in two steps, not three.**
- File: `app/(app)/cellar/vessels/[id]/page.tsx`.
- Change: occupancies and the unit start together with the vessel list.
- Accept: the vessel page's stage time drops by one round trip; a missing vessel is still a real 404.
- Depends on: task 1.

**8. Explain the 240 ms reads (F6), then fix what it shows.**
- No file yet. Task 1's numbers say whether `get_atp` and `daily_pick_sheet` are slow alone or only during the bursts that tasks 3–5 remove.
- If they are fast once the bursts are gone, this task closes with that evidence.
- If not, it becomes one filed issue with its numbers, per the owner's one-fix-per-cause rule.
- Depends on: tasks 1, 3, 4.

### Order and parallelism

| Step | Tasks | Notes |
| --- | --- | --- |
| 1 | 1 | Alone; everything else is measured with it |
| 2 | 3, 4 | In parallel; one PR each or one together, both small |
| 3 | 2, 5 | After a deploy and one click-through |
| 4 | 6, 7, 8 | In parallel; each needs task 1's numbers |

Every PR is based on `main`.
There is no migration in this plan.
Merging to `main` deploys Production, so each merge is ask-first.

## Owner decisions

**D1. Turn off prefetch for navigation links?**
Decided 2026-11-13: yes, on the condition below.
Confirmed 2026-12-15: fully off, knowing the hover finding in the [second pass](#second-pass-2026-12-15).
Measured on Production 2026-12-15 ([hosted result](#hosted-result-2026-12-15)): prefetch stays off.
Recommended: yes, if task 5 confirms the click is not slower.
It removes about 60 server requests from every full page load.
The alternative is to prefetch a navigation link only on hover or touch, which this Next.js version documents; it keeps a head start on desktop and costs one small wrapper component.

**D2. Turn on Vercel Speed Insights?**
Decided 2026-11-13: yes.
Recommended: yes.
The app already mounts it and it reports nothing until it is enabled in the Vercel dashboard.
It gives page timings from real browsers, which the server logs cannot.
It is an ask-first hosted change.

**D3. Raise the Supabase compute tier?**
Decided 2026-11-13: no, for now.
Recommended: no, for now.
The measured cost is the round trip and the number of requests, and Supabase reports 7 ms of work behind its gateway.
Revisit only if task 1 shows calls waiting on the database during bursts after tasks 3–5 ship.

## How each fix is proved

The same three readings, before and after, on live:

1. **Requests per page.** Count log rows per page open from `vercel logs --json`. Tasks 3–5 move this.
2. **Round trips and stage time per page.** Count the `db` lines and read the stage times from the same log. Tasks 6–8 move this.
3. **Database time.** Reset `pg_stat_statements`, click through, read it back. It should stay near 2.6 ms per statement; a rise means a new slow query.

Live timing stays read-only page loads, as the owner decided on 2026-10-27.
Live saves are not timed.

## Second pass (2026-12-15)

A second look for large speed gains measured seven candidates.
Two are fixed in code.
Both were then measured on Production: see the [hosted result](#hosted-result-2026-12-15).
Four need an owner decision, listed below as D4–D7.
One stays under "Not proposed".

| # | Candidate | What was measured | Outcome |
| --- | --- | --- | --- |
| 1 | Cold starts | `/login` took 867 ms cold and 23 ms warm (Vercel function metrics, 30 minutes). A function went cold between 4 and 8 minutes idle | Decision D4 |
| 2 | Every click waits on the server | One navigation request per click; a revisited page is fetched again | Decision D5 |
| 3 | Every route renders per request | 135 routes are dynamic and 1 is static, because the root layout reads the request's CSP nonce | Decision D6 |
| 4 | Reads go through Supabase's HTTP API | A model, not a measurement, put direct SQL at about 3x on a warm page | Stays under "Not proposed" |
| 5 | Idle connections close | From a desk, a round trip after 6 s idle took 84 ms and a warm one 32 ms | Decision D7 |
| 6 | `/api/command` waited on three round trips in a row | The membership read, then the rate-limit check, then the command | Fixed |
| 7 | Navigation links prefetch nothing | Finding F5 above | Fixed (task 5) |

### Fixed: navigation links do not prefetch

Files: `components/mgr/app-shell.tsx` and `components/mgr/qty.tsx`.
`TabBar` in `qty.tsx` draws link tabs in four places.
One is navigation in D1's sense: the Work strip, which stands in for the sidebar on a phone and beside a collapsed sidebar.
The other three switch a view of one page: Prep and Brew day, the compliance cadence, and the taproom variance window.
They stop prefetching too, for the same reason, which is wider than D1 named.

Measured in a real browser on local production builds of the old and the new code.

| Reading | Before | After |
| --- | --- | --- |
| Prefetch requests, one full load of Orders at desktop width | 52 | 2 |
| Prefetch requests, the same load at phone width | 18 | 2 |
| Prefetch requests, one full load of the portal | 10 | 2 |
| Navigation requests for 12 clicks | 12 | 12 |
| Round trips the server logged during those clicks | 124 | 124 |
| Server response to a click's request, median of 12 | 33 ms | 19 ms |
| Click to content, median of 12 clicks | 51.5 ms | 61 ms |

The two requests left on each page come from a link the page itself draws, such as New order.
About 40 such links still use Next's default.
They are outside D1 and are not changed here.
A click sends the same one request and costs the server the same round trips, and the server answered it no slower.
Click to content came to 42.5, 45 and 61 ms on three runs of the new code, so the spread between runs is larger than any difference between the builds.
Local milliseconds do not predict hosted time.
The proxy still handles a prefetch request like any other, so nothing in `proxy.ts` changed.

### Not confirmed on hosted: the first click after a quiet spell

With prefetch on, hovering a link can send that link's prefetch request before the click.
On the old build, hovering two sidebar links right after a page load sent no request.
After 5½ idle minutes, hovering the same two links sent four requests, two for each link.
On the new build a hover sends nothing.
On hosted a function goes cold after 4 to 8 idle minutes, so under the old code that hover request could start the cold function before the click arrived.
What is lost is at most the time between the hover and the click, out of a cold start of about 0.85 s.
It applies to a first click after about five idle minutes, made with a mouse.
None of this was measured on hosted, because a local build has no cold start.
D1's alternative, prefetch on hover only, keeps that head start for one small wrapper component.
The owner kept prefetch fully off on 2026-12-15, knowing this.
It was then measured on Production; the result is below.

### Hosted result (2026-12-15)

Both changes reached Production on the evening of 2026-12-15.
The same requests were timed before and after, signed in as a brewery admin.
Three builds were measured: the last build without the changes, and the first two builds with them, which went live 13 minutes apart.
All requests only read.

**The rate-limit change is confirmed.**

| `/api/command` read, median of 15 calls | Before | First build after | Second build after |
| --- | --- | --- | --- |
| `list_orders` | 238 ms | 177 ms | 173 ms |
| `list_customers` | 223 ms | 166 ms | 144 ms |
| `list_skus` | 337 ms | 266 ms | 290 ms |

Each read is 47 to 79 ms faster.
The two "after" runs differ by at most 25 ms.
One read on the first build after got no answer in 30 seconds, three minutes after that build went live.
The saved Vercel log has no entry for it, and Supabase logged no slow request in that half minute.
The 90 timed reads that followed answered normally, and the cause was not found.
Most of the "before" reads ran on the build before the one named here, also without the changes.

**The prefetch change removed the requests it was meant to remove.**
One full load of Orders made 83 requests before, and 32 and 34 after.
Of those, 53 were prefetches before, and 2 and 4 after.
Nine clicks on Customers and Orders took 108 to 445 ms before, and 114 to 243 ms across two runs of nine after.

**Packaging loaded slowly three times with prefetch off, and the evidence does not point to prefetch.**
Each row is a first visit to Packaging after a full page load, timed as the navigation response in the browser.
The server logged each database read the page made, 44 per load.

| Build | Minutes since it went live | Prefetch for Packaging before the click | Navigation response | Slowest database read |
| --- | --- | --- | --- | --- |
| Before | 1 | Yes, at page load | 0.82 s | 0.27 s |
| Before | 10, after 8 quiet minutes | Yes, on hover | 1.14 s | 0.36 s |
| First after | 7 | No | 3.31 s | 2.86 s |
| Second after | 10 | No | 2.85 s | 2.60 s |
| Second after | 19, after 8 quiet minutes | Yes, sent by hand | 0.81 s | 0.27 s |
| Second after | 27, after 8 quiet minutes | Yes, sent by hand | 0.74 s | 0.20 s |
| Second after | 44, after 16 quiet minutes | No | 0.99 s | 0.30 s |
| Second after | 52, after 8 quiet minutes | No | 1.02 s | 0.31 s |
| Second after | 60, after 8 quiet minutes | Yes, sent by hand | 0.72 s | 0.21 s |

The third slow load was a second visit, nine seconds after the 3.31 s one: 4.50 s, with a slowest read of 4.15 s.
Every other repeat visit took 0.44 to 0.70 s on all three builds.
One more click is left out of the table.
It came two minutes after the second build went live, from a page the first build had served, and the browser reloaded the page in full (2.5 s).

"First visit" means first in that browser page.
On the second build the 2.85 s load was the third time that build rendered Packaging, and on the first build the second render was slower than the first.
So a page's first render on a build is not what was slow.

Supabase's own API log places part of the time.
In each slow load, one request waited 1.1 to 3.7 s at Supabase's front, its API gateway, while the service behind it answered in 4 to 14 ms.
A different request waited each time: `get_packaging_material_plan`, `occupancy_volumes` and `bins`.
Supabase logged 1,814 requests for the project in the two hours around the measurements.
Six of them waited 0.3 s or more at the front beyond the service's own time, and four of those six were in these three loads.
Its gateway retried none of them.
So that time was not spent running queries in the database.
The gateway wait does not cover all of it.
It was 1.1, 3.7 and 1.8 s in the three loads, against slowest reads of 2.9, 4.1 and 2.6 s as the function timed them.
The other 0.5 to 1.7 s passed before Supabase logged the request, and where it went is not known.
It was not a cold function either: Vercel reported a hot start for the two slow loads on the first build after, and each slow response began within 0.15 s.

Prefetch could not have prevented the gateway wait.
A prefetch request reads nothing from Supabase.
The server logged no database read for the three prefetch requests sent by hand, and Supabase logged no request at those moments.
The log alone does not rule prefetch out for the part that was not placed.
The control speaks to that: on the same build, two first visits with no prefetch took 1.0 s (the rows at 44 and 52 minutes).

Why Supabase's front made those requests wait is not known.
All three loads came within 11 minutes of a build going live, and Packaging sends its 44 reads at once.
Whether either matters was not tested.
The first build after also applied a migration; the second did not.

A smaller difference was measured.
With a prefetch-style request for `/packaging` sent by hand 3 s before the click, the response took 0.72 to 0.81 s (three clicks).
Without one it took 0.99 and 1.02 s (two clicks).
The response began after 0.07 to 0.08 s with the request and 0.18 to 0.27 s without.
Five clicks are too few to call this settled.
Before the change, with a real hover prefetch, the same quiet-spell click took 1.14 s.

Prefetch stays off, as the owner decided (D1).
The Supabase readings came from `supabase logs --remote` with a stated time range.
Without `--from` and `--to`, a custom query there covers only the last hour.

### Fixed: the rate-limit check runs beside the membership read

Files: `app/api/command/route.ts`, `lib/commands/context.ts`, `lib/server-timing.ts`.
The check and the read do not need each other's answer, so one wait now covers both.
The admission row, the limit and the fail-closed 503 are unchanged ([request-overhead decisions](../operations/request-overhead-decisions.md)).

| Read | Round trips | Longest chain before | Longest chain after |
| --- | --- | --- | --- |
| `list_orders` | 3 | 3 | 2 |
| `list_customers` | 3 | 3 | 2 |
| `list_skus` | 6 | 4 | 3 |

A local round trip takes about 10 ms, so the gain barely shows locally.
The same two builds were timed with 40 ms added to every round trip, the low end of finding F2.

| Read | Before | After | Saved |
| --- | --- | --- | --- |
| `list_orders` | 172 ms | 115 ms | 57 ms |
| `list_customers` | 167 ms | 114 ms | 53 ms |
| `list_skus` | 240 ms | 184 ms | 56 ms |

Each figure is the median of 15 requests.
The added delay is a stand-in for hosted, not a hosted measurement.

What a caller can notice:

- The response codes and their order of precedence are the same. A membership refusal (403, 409) still wins over a rate-limit refusal (429, 503).
- A signed-in request that is refused for membership now counts against that caller's limit. Before, it was refused before it was counted.
- The browser does not repeat a refused read. A 403 or 409 is not retried (`lib/commands/query-cache.ts`), and it replaces the page with the error screen, which ends that page's refresh timer. A reading kept in the offline outbox after a 409 is sent once more on each full page load or reconnect.
- This changes what the rate limit counts, which the owner settled in the [request-overhead decisions](../operations/request-overhead-decisions.md). The owner accepted it on 2026-12-15.
- A request with no valid session or token (401) still costs no membership read and no slot. An agent token whose session was ended still costs the one read that checks it, as before.
- The `Server-Timing` header keeps its three names and their order. `auth` and `admission` now overlap, so the three no longer add up.

### Decisions still open

On 2026-12-15 the owner asked for D5, D6 and D7 to be prepared next.
D4 was not chosen.
D5, D6 and D7 were tried the same day, and none is adopted; each entry ends with what was found.

**D4. Keep the functions warm?**
A cold start adds about 0.85 s to the first request after a quiet spell.
The hourly `hosted jobs` workflow already calls hosted routes, but a function went cold after 4 to 8 idle minutes, so an hourly call does not keep it warm.
The options are a request every few minutes from a scheduler, a paid plan with warm instances, or accepting it until release.
GitHub's schedule can run late or skip under load, and what Vercel's own scheduler allows on this plan is not checked yet.
Either of the first two is an ask-first hosted change.

**D5. Let a revisited page show from the browser's cache?**
`experimental.staleTimes` can keep a visited page for a set time, for example 30 seconds.
A revisit inside that time shows at once with no request.
The cost is freshness: another person's change does not show until the time is up.
A save that calls `router.refresh()` clears the cache; a form saved with `refresh: false` does not.
"Caching page data" is under "Not proposed" above, so this needs a new decision and an audit of those forms first.
Tried on 2026-12-15 on a local production build with `staleTimes.dynamic` set to 30, and not adopted as a one-line setting.
Twelve clicks made 2 navigation requests instead of 12, and click to content fell from a median of 61 ms to 38 ms.
Signing out and in as another user fetched the page again, with that user's content.
A brand saved through a form that does not refresh was missing from Catalog when it was reopened 5.9 s later, with no request made.
A rename through a form that does refresh was fetched again and showed.
Reading the code found about nine flows that save without a refresh; only the brand flow was run in a browser.
Switching brewery and switching portal customer were not run.
Each of those flows would need a refresh before this setting is safe.

**D6. Replace the per-request CSP nonce so pages can be prerendered?**
The nonce is why every route renders per request and nothing is served from the CDN.
This Next.js version documents hash-based integrity (`experimental.sri`) as the experimental alternative.
It is a security decision first and a speed decision second.
Tried on 2026-12-15 on a local production build, and not adopted.
Without the nonce read, only `/invite-expired` and about 20 docs pages became static; every signed-in page still renders per request.
With `experimental.sri` and `script-src 'self'`, a docs page did not hydrate: Next's inline scripts did not run.
The same page on the committed build hydrated and ran four inline scripts.
Allowing them would need `'unsafe-inline'`, which reverses #1721.

**D7. Hold connections to Supabase open between requests?**
Node's built-in `fetch` closes an idle connection after about 4 seconds.
Setting a longer time needs `undici` as a direct dependency, which is ask-first.
The gain was measured from a desk only.
Whether a Vercel function keeps a socket across requests is not known, so this needs hosted `db` lines from live traffic first.
Measured on Production on 2026-12-15 without signing in: the public menu route answered in 59 ms with no database read and 146 ms with one, so one trip took about 87 ms.
After a 10 second pause the first trip took 84 ms.
So a pause of that length adds nothing to a trip.
That does not settle the question.
87 ms is close to the desk's reading for a new connection (84 ms), not its warm one (32 ms), so every hosted trip may already pay for a new connection.
The measurement cannot tell a connection that stays open from one that is opened every time.
Not adopted: `undici` was not added.
