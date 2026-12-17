# Label orders from the packaging schedule

Status: design approved by the owner 2026-12-15. Phases 1 and 2 landed
in #2094 and #2095. Phase 3 is in progress in #2116. Tasks 1–5 below
describe the original implementation, not work to repeat.

Source: owner conversation 2026-12-15. Line numbers are from `origin/main`
fc164f37f and may move a little.

## Why

Each canned beer needs its own printed label. The label vendor needs the order
some business days before the packaging date. Today the owner works out the
count by hand and types the email. A run scheduled late, or an order sent late,
means no labels on packaging day.

## Goal

For each packaging date, MGR prepares one purchase order for the label vendor.
It lists each beer packaged in cans that day and the number of labels, counted
in single labels. The owner opens a prefilled email from that purchase order,
drops in the label art, and sends it.

The email reads like the one the owner sends today:

```
Label Order Request

Packaging Date: December 23, 2026

Labels Needed:

Marsh Wren #2 (Bird #2) x 3,168 labels

Harbor IV x 3,168 labels

Double Lantern III x 3,672 labels

Bird #3 x 3,264 labels
```

A beer with an alias prints as the alias, then its name in brackets. A beer
with no alias prints its name. The vendor's invoice names beers by name, and
the owner's email names them by series, so the order carries both.

## What the owner decided

| # | Decision |
| --- | --- |
| 1 | The label count for a beer is its planned cases on the run, times the cans in a case. |
| 2 | A label order is a real purchase order, not only an email. It can be received, costed and billed like any other. |
| 3 | The order goes out through the owner's own mail program. MGR fills in the email. The owner attaches the art and sends. |
| 4 | Nobody counts labels. MGR works out what is left: ordered minus used. |
| 5 | After a run, leftover labels are either kept in inventory or discarded. One-off beers usually discard. |
| 6 | The label vendor's lead time is 5 business days. Lead time must be configurable per vendor. |
| 7 | MGR holds both a beer's name and its alias, so either one identifies a label to the vendor. |
| 8 | Labels are priced per 1,000. Shipping is extra, varies by shipment, and can add 20 to 30 percent. |
| 9 | Core beers such as Lantern are sometimes bought in bulk, ahead of any one run, on the same shipment as another date's labels. |

## Non-goals

- MGR does not store label art or attach files.
- MGR does not send the email itself.
- No holiday calendar. A business day is Monday to Friday. Christmas Day counts
  as one, so an order around a holiday goes out earlier by hand.
- No typed label count anywhere, at receiving or at run close.
- No label items made ahead for beers that have never been scheduled for cans.
- No rule that decides when to stock up or how much. The owner types it.
- No keg collars or other per-beer materials.
- No nightly job. Everything is worked out when a page is opened.

## Anti-goals

- A second way to compute material needs. Labels go through the same math as
  every other packaging material.
- A label order that silently leaves a beer off because it is late.
- Ordering labels for runs weeks away, whose planned quantities are still
  placeholders.

## What exists today

| Need | What exists | Gap |
| --- | --- | --- |
| Vendor lead time | `vendors.lead_time_days`, typed on the vendor form | It counts calendar days |
| Buy-by date | `material_requirements.buy_by` (`20261017143500_projected_packaging_demand.sql:138`) | Calendar days |
| Expected date on a new PO | `expectedFromLeadTime` (`lib/mgr/new-po-view.ts:34`) | Calendar days |
| Draft a PO from shortages | `draft_purchase_order_from_requirements` (`00001_baseline.sql:5885`) | One PO per vendor across every open run. No expected date. Skips late lines. |
| Packaging material needs | `packaging_material_plan` and the `req` part of `material_requirements`, both joined on `format_bom` | `format_bom` belongs to a format. A format has no beer. |
| Single-unit ordering | A material with purchase unit `each` and factor 1 | None |
| Mark a PO sent | `send_purchase_order`, "From my mail client" (`components/mgr/views/receive-po.tsx:94`) | No email is built |
| Use, lose or keep a material at run close | Used, Damaged / lost and Unused returned (`components/mgr/views/packaging-materials.tsx:44`) | Each is a typed number |
| Brand series name | `brands.alias`, shown by `nameWithAlias` (`lib/mgr/labels.ts:56`) | None |
| Reminder that something needs buying | None. Today has no purchasing reason (`lib/commands/today.ts:11`) | All of it |

## Approaches

### What a label order is

| | A. Labels are a purchase-order item | B. The order is only an email |
| --- | --- | --- |
| Gives | A PO per packaging date, the email, receiving, cost, a QuickBooks bill, keep or discard | The email, a due date, a sent mark |
| Label inventory | Estimated per beer | None |
| Size | Larger | About a quarter of A |

The owner picked A.

### How a beer is tied to its label

| | 1. One label item per beer | 2. A bill of materials per SKU | 3. A format per beer |
| --- | --- | --- | --- |
| How | `brands.label_material_id` points at the beer's label material | A new table of SKU, material and quantity | A separate Case format for every beer |
| Labels per case | Derived from the format's cans per case | Typed on every SKU | Typed on every format |
| Cost | One column and one shared view | A table and an editor that only labels would use | Breaks the price grid, which is per format |

This plan uses 1. It is my call, not the owner's. Approach 2 models a general
case nobody asked for. Approach 3 fights the catalog.

### Where the order starts

| | P. From the packaging schedule, per date | Q. From Planning, per vendor |
| --- | --- | --- |
| Matches the email | Yes, one request per packaging date | No, one PO for every open run |
| Far-out runs | Left alone until their week | Ordered now, at placeholder quantities |

This plan uses P. It is my call. Planning keeps showing label shortages, since
labels are materials, and leaves them out of its own draft.

## Design

### 1. Lead time counts business days

- `vendors.lead_time_days` means business days, for every vendor.
- `buy_by` is the needed-by date minus that many business days.
- A new PO's expected date is today plus that many business days.
- A count that starts on a weekend is cautious both ways. Going forward it
  starts from the Monday after. Going back it starts from the Friday before.
  So `buy_by` plus the lead time never lands after the needed-by date.
- The vendor form and vendor page say "business days".
- There is one business-day rule, owned by SQL. The TypeScript expected date
  is tested against the same fixture table as the SQL function. v1 kept two
  copies of one demand rule and they drifted (`~/Repos/mgr`, migration 00279).
- Both use UTC days. One test crosses a weekend and a daylight-saving change.
  v1 landed a day early across one (`po-generator.ts:151`).

### 2. One label item per beer

- The brewery names its label vendor once, in Settings.
- With no label vendor set, nothing below happens. Other breweries see no
  change.
- A beer gets a label material the first time it has a can package on an open
  packaging run. Nobody creates it by hand. It stays after the run, so a core
  beer's labels can be ordered and held between runs.
- MGR proposes a label order only for scheduled runs. A beer that is not
  scheduled can still have its labels ordered or counted (owner, 2026-12-16):
  **Track labels** on the beer's page creates its label material on request
  (Task 17). From then on it is in the material pick of a purchase order,
  listed first for the label vendor (`vendorMaterialsFirst`), and it can be
  counted on Materials.
- Label materials are not created for every beer up front. Production has at
  least 128 beers with an active can SKU and none inactive (read 2026-12-16),
  so that would fill Materials and the purchase order pick with labels nobody
  orders.
- The material is a `packaging` material, base and purchase unit `each`, factor
  1, default vendor the label vendor.
- Settings also holds one label price, typed per 1,000 labels as the vendor
  quotes it. A new label material takes it as its typed price.
- A label costs 8.25 cents at an example price of $82.50 per 1,000. `purchase_order_lines.unit_cost_cents`
  and `materials.purchase_unit_cost_cents` are whole cents today, so both
  become `numeric`. Receipts and movements already are (#495).
- That change is its own phase. It touches the one `::int` cast of the line
  price, in `private.insert_purchase_order_lines`
  (`20261029104000_update_draft_purchase_order.sql:24`), which both
  `create_purchase_order` and `update_purchase_order` call,
  the `integer` parameter of `upsert_material` (`20261128100000_material_price.sql:63`),
  the command input schemas, every view that reads either column, and the
  QuickBooks bill rounding. Contract prices stay whole cents.
- A label's price is shown per 1,000 wherever it appears. Settings types it
  per 1,000. A PO line, a receipt and the material's own price are typed per
  label, like every other price, with the per-1,000 reading under the box
  (Task 12). The owner chose this over typing per 1,000 there (2026-12-16).
- Settings can also hold one quantity break: a number of labels and a lower
  price per 1,000. The vendor counts the break across the whole order, not per
  beer (owner, 2026-12-16). **Create label order** prices every line at the
  break price when the order's labels add up to the break quantity or more.
  A draft whose quantities are changed afterwards is not re-priced.
- `brands.label_material_id` records which material is the beer's label.

### 3. Label needs use the shared math

- One new view gives, for each SKU, its packaging materials and quantity per
  unit. It holds the format's `format_bom` rows, plus one label row when the
  SKU's format is a can package and its brand has a label material.
- The label row's quantity is the format's `units_per_case`: 24 for a Case, 4
  for a Four Pack.
- A can format with no `units_per_case`, such as a composed case, gets no label
  row. The label line names that beer as "count unknown". It is never shown as
  zero. The brewery's two can formats both carry the number.

Readers that work out what a run needs move to the view:

| Reader | Where |
| --- | --- |
| Planning | the `req` part of `material_requirements` |
| Per-run shortage, schedule preview, close plan, close | `packaging_material_plan` |
| Close cost | `close_packaging_run` (`20261117090000_split_batch_cost.sql:244`) |
| Output correction cost | `correct_packaging_run_outputs` (`20261117090000_split_batch_cost.sql:381`) |
| The material lock | `lock_packaging_materials` (`20261023150000_lock_retry_not_nowait.sql:39`) |

Readers that stay on `format_bom`, because a label is not part of a format:

| Reader | Why |
| --- | --- |
| Repack (`record_repack_impl`) | Breaking a case must not use or return labels |
| The format editor (`lib/commands/catalog.ts:412`, `rows-form.tsx`) | It edits the format's own rows |

### 4. The label order on the packaging schedule

Each packaging date with can runs shows one label line. Nothing is stored.

- Upcoming runs are a flat, sortable list today
  (`lib/mgr/packaging-runs-view.ts:161`). The dates get their own short
  **Labels** list above it, and Upcoming keeps its columns and its sort
  (settled 2026-12-16, Task 11).
- What a date needs comes from its runs, through `packaging_material_plan`.
  `material_requirements` cannot give it: that view has one row per material,
  summed across every date.
- Use stock first, then outstanding deliveries expected by the packaging
  date. Drafts are visible but never supply. With no vendor, hide the list.
- Only scheduled runs count. Projected demand from unscheduled batches and
  orders still shows in Planning, and is not part of a label order.

| State | The line reads |
| --- | --- |
| Labels are short and no PO covers them | Labels: order by Wed, Dec 16, with **Create label order** |
| The order-by date has passed | The same, marked late |
| A draft PO holds them | Labels: PO-0003 draft, linking to it |
| A draft PO holds them, past the order-by date | The same, marked late and not sent |
| A sent PO holds them | Labels: PO-0003 sent Dec 16 |
| Labels are on hand | Labels received |

**Create label order** drafts one PO for the label vendor. Its expected date is
the packaging date. A late line is still drafted.

Each line is one beer's uncovered quantity on that date. Carry unused supply
forward, not shortages. If Dec 23 needs 480 and Dec 30 needs 336, a delivery
of 400 expected Dec 30 leaves 480 to order for Dec 23 and none for Dec 30.

A beer whose quantity comes to zero is not left off silently. The label line
names what covers it: labels on hand, or the earlier order still open.

The draft is an ordinary draft PO. Its quantities can be changed and lines
added before it is sent, on the existing Edit purchase order screen.

A stock-up is that edit: raise a core beer's quantity, or add a line for a core
beer that is not packaged that day. Its labels then sit on hand, and later
orders for that beer come to zero until they are used up.

### 5. The email

A draft PO shows **Email** and the vendor's name. It opens the mail program
with the vendor's address, a subject and the body.

- A PO whose lines are all beer labels uses the label wording shown under Goal.
- Any other PO uses the same shape with "Purchase Order", "Needed by" and
  "Items", and each line's own unit word.
- The existing "How it went out" step stays. MGR cannot tell that mail was
  sent.

### 6. Leftover labels at run close

- A label line at run close has no number to type.
- Used is the cans actually packaged, and never more than the labels on hand.
- The line offers one choice: **Discard the rest** or **Keep the rest**.
- "The rest" is every label of that beer still on hand after this run's use.
  The line shows that number, marked as approximate.
- There is no default. The person picks one each time. A default of Discard
  would throw away a bulk purchase, and MGR has no reliable mark for a core
  beer: `brands.category` is free text.
- Discard writes the remainder as a loss. Keep leaves it on hand.
- Kept labels lower that beer's next order, because the order subtracts what is
  on hand.
- Receiving a label order is expected before its run closes. Close refuses a
  material whose stock is short (`20260928100000_packaging_actuals.sql:118`).
- When a sent label order for the beer is not yet received, the label line
  names that order and links to receiving it. The run can still close, with
  an explicit "Close without recording labels" (owner, 2026-12-16). Receiving
  the order later records the labels as used on that run (Task 16).
- When nothing was ordered through MGR, the label line records none used. Close
  wants a location and bin on every material row
  (`lib/mgr/packaging-actuals.ts:16`), so the builder settles how a row with no
  stock gets one.

## Assumptions to confirm at approval

Each row says what this plan does. Approving the plan approves these choices.

| # | Question | This plan does |
| --- | --- | --- |
| A | Does business-day lead time apply to every vendor? | Yes. A 7-day hop vendor's buy-by moves earlier by the weekends in between. |
| B | Which name prints for a beer? | Both: "Bird #1 (Barn Owl)". A beer with no alias prints its name alone. |
| C | Is a late label line still ordered? | Yes, marked late on the schedule. Planning's own draft still leaves late lines off. |
| D | Does MGR order extra labels as spare? | No. The count is exactly the planned cans. The owner raises it by hand for a stock-up. |
| E | A beer has two open runs. What does the first order hold? | Only the first run's labels. The second run is ordered with its own date. |
| F | Do labels have to be received in MGR? | Yes, when they were ordered through MGR. Receiving is one screen, prefilled with what was ordered, and run close links to it. |
| S | Can a run close before its label order is received in MGR? | Yes, with an explicit "Close without recording labels" (owner, 2026-12-16). Receiving the order later records those labels as used on that run. The run's lot cost does not gain the label cost. |
| R | Is a quantity break counted per beer or per order? | Per order, as the owner said on 2026-12-16. One break, in Settings. A draft edited across the break is not re-priced; the prices are changed by hand. |
| G | Where does a label's price come from? | One price per 1,000 labels in Settings, copied to each new label item. It can be changed on a PO line. |
| K | Does label cost count toward the cost of the packaged beer? | Yes, when the run recorded labels used. |
| O | What does a label cost when it was never received with a price? | Its typed price. A lot's cost uses what was paid on the last receipt (`private.material_source_cost`), and stock from an opening estimate has no receipt. Without this, every can lot of a core beer would lose its cost. |
| P | Can a label vendor be saved without a label price? | No. Settings refuses it, so every new label item has a price. |
| Q | Can Planning draft a label order? | No. Planning shows label rows and sends the reader to the packaging schedule. Its draft would cover every open run with no date, and the label line could not see it. |
| H | Does MGR remind anyone the order is due? | It shows on the packaging schedule. The Today reminder is the last phase. |
| M | Is there a default for leftover labels at run close? | No. Keep or Discard is picked each time, one tap. |
| N | How do labels already on the shelf get into MGR at launch? | One opening estimate per core beer, entered with the existing material count. |
| L | Is shipping part of this plan? | No. It applies to every vendor and gets its own plan. This is my call, not the owner's. |
| I | Is the earlier rule "labels are counted by whole roll" still wanted? | No count of any kind for labels. The rule's intent, never asking for a label count, is kept. |
| J | What happens to a beer whose can format has no cans-per-case number? | It gets no label line item and is named "count unknown". |

## Phases

Each phase is its own pull request, based on `main`.

| Phase | Ships | Schema |
| --- | --- | --- |
| 1 | Business-day lead time, and the Email button on any draft PO | One migration: the business-day function and the view |
| 2 | Prices in fractions of a cent on PO lines and materials | One migration: the two columns and the functions that cast them |
| 3 | Label vendor and label price settings, label item per beer, shared needs view, label line and Create label order on the packaging schedule | One migration |
| 4 | Keep or discard at run close, and labels received after their run closed | One migration |
| 5 | Today reminder when a label order is due | One migration |

Phase 1 is useful alone: a PO made by hand gets the right dates and the email.
Phase 2 is also needed by the shipping plan below.

## Left to the builder

- The subject line of the email.
- Nothing about the Labels list's layout: Task 11 settles it.
- The formatter for the printed beer name. `nameWithAlias` prints
  "Name · Alias" (`lib/mgr/labels.ts:56`). The order prints "Alias (Name)".
- Planning's "N day lead" text (`lib/mgr/planning-view.ts:101`) says business
  days.
- Whether observed lead time, which is calendar days today, is converted or
  relabelled.

## Not in this plan: shipping

A vendor invoice adds shipping that is not known when the order is placed.
Receiving has no field for it, and the QuickBooks bill is built from item
lines only, so a bill posts short by the shipping. This applies to every
vendor. It needs its own plan: one shipping amount typed at receiving and
spread across the receipt's lines by value. Until then a label's cost in MGR is
its price without shipping.

## Documents this changes

- `.agents/superpowers/specs/brewing-domain.md:18` says the operator confirms
  used, lost and unused quantities at close, and that a bill of materials
  belongs to a format. Phase 3 adds the per-beer label row. Phase 4 adds the
  label line with no typed quantity.
- `content/docs/staff-guide.mdx` gains the label order, the email and the
  keep-or-discard choice, each in the phase that ships it.
- `content/docs/api/` is regenerated for any new or changed command.

## Risks

- Merging a migration deploys Production. Each phase is ask-first to land.
- A draft PO is not counted as supply. The label line shows an existing draft
  so the same labels are not drafted twice.
- Business-day lead time moves every buy-by earlier. More Planning lines fall
  past their buy-by, and Planning's own draft leaves those off.
- A `mailto:` link has a length limit. A label order is a few short lines, far
  under it.

## Implementation plan

> For agentic workers: use superpowers:subagent-driven-development or
> superpowers:executing-plans to run this task by task. Steps use checkboxes.

**Goal:** one purchase order per packaging date for the label vendor, in single
labels, emailed from the owner's mail program.

**Architecture:** a label is a `packaging` material tied to its beer by
`brands.label_material_id`. One view, `sku_packaging_materials`, gives every
reader what a SKU consumes. One view, `label_needs`, gives each packaging date
what to order. The email is a pure function of a purchase order.

**Tech stack:** Next.js App Router, TypeScript, Supabase Postgres, vitest.

### Global constraints

- Each phase is its own branch from `main`, made with
  `scripts/worktree.sh <branch>`. No stacked PRs.
- A schema change is a new migration file. Never edit a committed one. Stamp
  it when the branch is cut, with `date -u +%Y%m%d%H%M%S`, so it is later than
  every migration on `main`. File names below show `<stamp>`. Run
  `bun run migrations:lock` after adding one.
- Every new view is `with (security_invoker = true)`.
- Predicates go in the query, not the page.
- Product screens use `E.pick`, `E.edit`, `E.sw`, `Qty`. No native selects or
  number inputs. No outline buttons. No route loading skeletons.
- A new command or query needs an `API_AREAS` rule and `bun run docs:api`.
- Each task starts with its failing vitest. UI rendering is checked in the
  browser with the `browse` skill, on phone and desktop, on the test stack.
- Proof before each push, as separate commands: `bun run test`,
  `bunx tsc --noEmit`, `bun run lint`. Then `/simplify` and the Haiku check.
- The PR body carries `TODO:`, `DOCS:` and `API:` lines and names this plan.
- Landing a phase deploys Production. Ask the owner first.
- Restart `next dev` after editing a command file.

### Review focus

Each line has a test in the task that owns the code.

| # | Input or condition | Expected | Task |
| --- | --- | --- | --- |
| 1 | A beer name with `#`, `&`, brackets or a macron, such as "Bird #3" or "Kōwhai" | The whole email body survives the `mailto:` link | 3, 12 |
| 2 | A run's planned cases rise after its label order is drafted | The label line says the draft is short, and by how many | 9, 11 |
| 3 | The vendor has no email address | No Email button; the page says to add one on the vendor | 3 |
| 4 | A run moves to another date after its label order is sent | The new date shows the labels as covered by that order | 9 |
| 5 | More cans are packaged than labels are on hand | Used is capped at the labels on hand; close is not refused | 13 |
| 6 | Label stock that was never received with a price: an opening estimate, or a line added with no price | The can lot still gets a cost, from the label's typed price | 7 |
| 7 | Someone drafts from Planning's label vendor group | Planning offers no draft for label rows, and the draft command skips them | 7 |

### Parallelism

| Phase | Tasks | Order |
| --- | --- | --- |
| 1 | 1, 2, 3 | 1 then 2. Task 3 runs beside them. |
| 2 | 4, 5 | 4 then 5. Phase 2 can be built beside Phase 1. Land them one at a time. |
| 3 | 6 to 12, 17, 18 | 6, then 7 and 8 together, then 9, 10, 11. Tasks 12, 17 and 18 run beside 9 to 11. Needs Phases 1 and 2 on `main`. |
| 4 | 13, 14 | 13 then 14. Needs Phase 3. Can be built beside Phase 5. |
| 5 | 15 | Needs Phase 3. |

---

## Phase 1: business-day lead time and the PO email

Branch `feat/business-day-lead-time`.

### Task 1: business days in SQL

**Files**
- Create: `supabase/migrations/<stamp>_business_day_lead_time.sql`
- Create: `tests/business-day-cases.ts`
- Test: `tests/purchasing.test.ts`

**Interfaces**
- Produces: `public.add_business_days(p_from date, p_days int) returns date`,
  `immutable strict`. Positive steps forward, negative steps back. Zero returns
  `p_from`. A weekend day is never returned unless `p_days` is zero.
- Produces: `BUSINESS_DAY_CASES: { from: string; days: number; expected: string }[]`.

**Migration**
```sql
create function public.add_business_days(p_from date, p_days int) returns date
language sql immutable strict set search_path = '' as $$ ... $$;
-- No loop over p_days: vendors.lead_time_days may be any int.
-- Whole weeks by arithmetic, then at most four single steps.
revoke all on function public.add_business_days(date, int) from public, anon;
grant execute on function public.add_business_days(date, int) to authenticated, service_role;
```
Then `create or replace view public.material_requirements` from its latest
definition, found with `grep -ln "view public.material_requirements"`. Change
two expressions only:
```sql
public.add_business_days(gap.needed_by, -v.lead_time_days) as buy_by,
coalesce(public.add_business_days(gap.needed_by, -v.lead_time_days) < current_date, false) as out_of_reach,
```

- [ ] Write `BUSINESS_DAY_CASES` with exactly these rows:

| from | days | expected | why |
| --- | --- | --- | --- |
| 2026-12-23 | -5 | 2026-12-16 | the label vendor's case |
| 2026-12-16 | 5 | 2026-12-23 | forward |
| 2026-12-18 | 1 | 2026-12-21 | Friday to Monday |
| 2026-12-21 | -1 | 2026-12-18 | Monday back to Friday |
| 2026-12-19 | 1 | 2026-12-22 | starts on a Saturday: counts from Monday |
| 2026-12-19 | -1 | 2026-12-17 | starts on a Saturday, back: counts from Friday |
| 2026-12-23 | 0 | 2026-12-23 | zero |
| 2026-12-16 | 10 | 2026-12-30 | two whole weeks |
| 2026-12-20 | 1 | 2026-12-22 | starts on a Sunday: counts from Monday |
| 2026-12-20 | -1 | 2026-12-17 | starts on a Sunday, back: counts from Friday |
| 2026-12-19 | -5 | 2026-12-11 | a week back from a Saturday |
| 2026-12-19 | 5 | 2026-12-28 | a week on from a Saturday |
| 2026-12-23 | -7 | 2026-12-14 | more than a week back |
| 2027-03-12 | 1 | 2027-03-15 | across the daylight-saving change |

- [ ] In `tests/purchasing.test.ts`, add a test that runs every case through
  `sql("select public.add_business_days(...)")`. Add one for the view: build
  the need the way the neighbouring tests do, on a Wednesday at least two
  weeks after today, from a 5-day vendor. Its `buy_by` is the Wednesday
  before, and `out_of_reach` is false. Do not hard-code a calendar date here:
  `out_of_reach` reads `current_date`. A null lead time gives a null `buy_by`.
  Run it; it fails on the missing function.
- [ ] Write the migration. Run `bun run migrations:lock`.
- [ ] Run `MGR_TEST_DB_RESET=1 scripts/test-db.sh`, then
  `bunx vitest run tests/purchasing.test.ts tests/migrations-applied.test.ts`.
  Both pass.

**Depends on:** nothing.

### Task 2: business days in TypeScript, and the wording

**Files**
- Create: `lib/mgr/business-days.ts`
- Modify: `lib/mgr/new-po-view.ts:34-45`, `lib/mgr/planning-view.ts:101`,
  `lib/mgr/vendors-view.ts:75`, `lib/mgr/vendor-view.ts:25-35`,
  `components/mgr/views/vendor.tsx:55`, `lib/commands/field-errors.ts:22`,
  `lib/mgr/field-vocabulary.ts:209`
- Test: `tests/business-days.test.ts`, `tests/purchasing-view.test.ts`,
  `tests/planning-view.test.ts`, `tests/vendor-detail-view.test.ts`
- Docs: `content/docs/staff-guide.mdx`, the vendor lead time and Planning
  buy-by passages

**Interfaces**
- Consumes: `BUSINESS_DAY_CASES` from Task 1.
- Produces: `addBusinessDays(day: string, days: number): string`, ISO dates in
  and out, UTC date math only.

- [ ] Write `tests/business-days.test.ts`: every `BUSINESS_DAY_CASES` row
  through `addBusinessDays`. Run it; it fails on the missing module.
- [ ] Implement `addBusinessDays`. `expectedFromLeadTime` calls it.
- [ ] Change the wording, each with its view test updated first:
  - `leadTimeNote`: "Today plus 5 business days: the lead time set on Fictional Label Works."
  - Planning row: "5 business day lead · buy by Dec 16"
  - Vendors row and vendor page: "5 business days"
  - Vendor form label, hint and errors: "business days"
  - `field-vocabulary.ts` `leadTimeDays` unit: "business days"
  - Observed averages are measured in calendar days and stay so. Where one
    prints beside the typed lead time it says "calendar days".
- [ ] Run `bun run docs:api` and commit what it changes. Correct the sentence
  in `.agents/superpowers/specs/2026-09-07-mgr-purchasing-send-and-lead-times.md`
  that defines lead time, if it says calendar days.
- [ ] Run `bunx vitest run tests/business-days.test.ts tests/purchasing-view.test.ts tests/planning-view.test.ts tests/vendor-detail-view.test.ts tests/mgr-screens.test.ts tests/docs.test.ts`. All pass.

**Depends on:** Task 1.

### Task 3: the Email button on a draft PO

**Files**
- Create: `lib/mgr/po-email.ts`
- Modify: `lib/commands/purchasing.ts:427` (add `pack_name` to the line's
  `materials(...)` select), `app/(app)/purchase-orders/[id]/po-actions.tsx`,
  `components/mgr/views/receive-po.tsx`
- Test: `tests/po-email.test.ts`
- Docs: `content/docs/staff-guide.mdx`, sending a purchase order

**Interfaces**
- Produces:
```ts
export type PoEmailLine = { name: string; qty: number; unit: string; labelFor?: { name: string; alias: string | null } };
export type PoEmail = { poNumber: string; vendorEmail: string | null; expectedOn: string | null; lines: PoEmailLine[] };
export function poEmailBody(po: PoEmail): string;
export function poEmailHref(po: PoEmail): string | null; // null when vendorEmail is null
```
- `labelFor` is unused until Task 12. Leave it out of the type until then.

- [ ] Write `tests/po-email.test.ts`:
  - body for `PO-0007`, expected `2026-12-23`, one line `Briess Pilsen`, 163,
    unit `bag`, equals exactly
    `"Purchase Order PO-0007\n\nNeeded by: December 23, 2026\n\nItems:\n\nBriess Pilsen x 163 bags"`;
  - a PO with no expected date leaves the "Needed by" paragraph out;
  - `poEmailHref` starts `mailto:` plus the encoded address, and
    `decodeURIComponent` of its `body=` value equals `poEmailBody(po)` for a
    line named `Bird #3 & Kōwhai (test)`;
  - `poEmailHref` is `null` when `vendorEmail` is `null`.
  Run it; it fails on the missing module.
- [ ] Implement both functions. Quantities use `toLocaleString("en-US")`. The
  unit word is the material's `pack_name`, else its `purchase_uom`, made plural
  by the existing `plural` helper. Encode with `encodeURIComponent`. Run
  `bun run docs:api` after the `pack_name` change and commit what it changes.
- [ ] On a draft PO, show **Email** plus the vendor's name as a link to
  `poEmailHref`. With no vendor email, show no link and the text "Add an email
  address on the vendor to email this order." The "How it went out" step is
  unchanged.
- [ ] Run `bunx vitest run tests/po-email.test.ts tests/purchasing-view.test.ts tests/mgr-screens.test.ts`.
  Open a draft PO in the browser, phone and desktop; the link opens a filled
  message.

**Depends on:** nothing.

---

## Phase 2: prices in fractions of a cent

Branch `feat/fractional-cent-prices`.

### Task 4: widen the two price columns

**Files**
- Create: `supabase/migrations/<stamp>_fractional_cent_prices.sql`
- Test: `tests/purchasing.test.ts`

**Migration**
```sql
alter table public.purchase_order_lines alter column unit_cost_cents type numeric;
alter table public.materials alter column purchase_unit_cost_cents type numeric;
```
- Drop and recreate, unchanged, every view that reads either column. Find them
  with `pg_depend`, as `20260924180000_receipt_cost_precision.sql` did.
- `create or replace` `private.insert_purchase_order_lines` with
  `(l->>'unit_cost_cents')::numeric`. It holds the only cast of the line price;
  `create_purchase_order` and `update_purchase_order` call it and do not change.
- `receive_purchase_order` and `correct_purchase_receipt` accept a typed cost
  of at most four decimals instead of whole cents.
- Both columns keep a check: zero or more, at most 2147483647, at most four
  decimals. As `int` they had those limits for free.
- Drop `upsert_material` and create it again with
  `p_purchase_unit_cost_cents numeric`. A changed parameter type would
  otherwise leave two overloads.
- `material_contracts.unit_cost_cents` stays `int`.

- [ ] Add tests: a PO line saved at `8.25` reads back `8.25`; receiving 3,120
  of it writes a receipt line cost of `8.25` and a movement unit cost of
  `8.25`; a material's typed price of `8.25` reads back `8.25`. Run; they fail
  on the integer cast.
- [ ] Write the migration. Run `bun run migrations:lock`.
- [ ] Run `MGR_TEST_DB_RESET=1 scripts/test-db.sh`, then
  `bunx vitest run tests/purchasing.test.ts tests/migrations-applied.test.ts`.

**Depends on:** nothing.

### Task 5: accept and show fractional cents

**Files**
- Modify: `lib/commands/purchasing.ts` (the `unitCostCents` and
  `purchaseUnitCostCents` zod fields), the PO and material money formatters
  found with `grep -rn "unit_cost_cents" lib/mgr`
- Test: `tests/purchasing-form-submission.test.ts`, `tests/purchasing-view.test.ts`,
  and the QuickBooks bill test found with `grep -ln "qbo_receipt_bills\|receipt bill" tests`

- [ ] Add tests: the command accepts `8.25` and rejects `-1` and a value with
  five decimals; a line of 3,120 at `8.25` cents totals `$257.40`, and 2,880
  totals `$237.60`; the QuickBooks bill line amount for that receipt is
  `257.40`. Run; they fail on the integer schema.
- [ ] Change the schemas to a non-negative number of at most four decimals.
  A price under one cent per unit shows four decimals, "$0.0825". Totals still
  round once, to the cent.
- [ ] Run `bun run docs:api`, then the three test files and
  `tests/api-docs.test.ts`.

**Depends on:** Task 4.

---

## Phase 3: label items and the label order

Branch `feat/label-orders`.

### Task 6: label settings and the label item

**Files**
- Create: `supabase/migrations/<stamp>_brand_labels.sql`
- Create: `tests/label-materials.test.ts`

**Migration**
```sql
alter table public.breweries
  add column label_vendor_id uuid,
  add column label_price_per_1000_cents integer check (label_price_per_1000_cents >= 0),
  add foreign key (label_vendor_id, id) references public.vendors (id, brewery_id);
alter table public.brands
  add column label_material_id uuid unique,
  add foreign key (label_material_id, brewery_id) references public.materials (id, brewery_id);
create function private.ensure_brand_label(p_brewery uuid, p_brand uuid) returns uuid ...;
```
- `ensure_brand_label` returns the brand's label material. A brand that already
  has one gets it back even after the label vendor is cleared. Otherwise it
  returns null and writes nothing when the brewery has no label vendor.
- A new label material is named `Label · <brand name>`. When that name is
  taken in the brewery it is `Label · <brand name> · <first 8 characters of
  the brand's id>`, so a name never stops a packaging run. The name is display
  only: the order prints the brand's own name. It is category `packaging`,
  base and purchase unit `each`, factor 1, default vendor the label vendor,
  typed price `label_price_per_1000_cents / 1000.0`. The setting is whole cents
  per 1,000, so the price per label never has more than three decimals and
  fits Phase 2's four-decimal rule. Divide by `1000.0`: integer division would
  price a label at 8 cents, not 8.25.
- `private.replace_packaging_run_outputs` (latest in
  `20261026130001_packaging_plan_whole_kegs.sql`) calls it when an output's
  format has `package_type = 'can'`.
- `set_brewery_operating_defaults` (latest in
  `20261017143500_projected_packaging_demand.sql`) gains three parameters,
  each with a default: `p_label_vendor uuid default null`,
  `p_label_price_per_1000_cents integer default null` and
  `p_set_label boolean default false`. Drop the old signature so no overload
  remains.
- The two label values are written together, and only when `p_set_label` is
  true. Then a null vendor clears the label vendor ("None"). When it is false
  both keep their stored values, so today's callers are unchanged. The existing
  `coalesce` keep rule cannot do this, because null has to mean "None".
- When the label vendor goes from null to set, it calls `ensure_brand_label`
  for every brand on an open can run.
- It refuses a label vendor with no label price: "type the label price per
  1,000 to set a label vendor". Clearing the vendor is never refused, with or
  without a price. Label items already made stay.
- Both composite keys exist: every tenant table has `unique (id, brewery_id)`,
  and `breweries.portal_fulfillment_location_id` uses the same `(column, id)`
  foreign key (`00001_baseline.sql:540`).

- [ ] Write `tests/label-materials.test.ts`:
  - with no label vendor, scheduling a can run leaves `label_material_id` null;
  - with one, it creates `Label · <brand>` as described, priced `8.25` when
    the setting is `8250`;
  - scheduling the same brand again creates no second material;
  - a keg-only run creates none;
  - setting the label vendor afterwards backfills brands on open can runs;
  - a label vendor with no label price is refused;
  - a call that leaves `p_set_label` false keeps both stored values;
  - setting the vendor, then clearing it with `p_set_label` true and a null
    vendor, reads back null, and a can run scheduled after that creates no
    label material.
  Run; it fails on the missing columns.
- [ ] Write the migration. Run `bun run migrations:lock` and the test.

**Depends on:** Phases 1 and 2 on `main`.

### Task 7: one view for what a SKU consumes

**Files**
- Modify: the Task 6 migration
- Test: `tests/label-materials.test.ts`, `tests/packaging-actuals.test.ts`,
  `tests/purchasing.test.ts`

**Interfaces**
- Produces:
```sql
create view public.sku_packaging_materials with (security_invoker = true) as
  select s.brewery_id, s.id as sku_id, b.material_id, b.qty_per_unit
  from public.skus s join public.format_bom b on b.format_id = s.format_id
  union all
  select s.brewery_id, s.id, br.label_material_id, f.units_per_case
  from public.skus s
  join public.formats f on f.id = s.format_id
  join public.brands br on br.id = s.brand_id
  where f.package_type = 'can' and f.units_per_case is not null
    and br.label_material_id is not null;
```

Readers that switch from `format_bom` to this view, each replaced from its
latest definition:

| Reader | Latest definition |
| --- | --- |
| `packaging_material_plan` | `20260928100000_packaging_actuals.sql:38`, unless a later file replaces it |
| `material_requirements`, the `req` part | Task 1's migration |
| close cost in `close_packaging_run` | `20261117090000_split_batch_cost.sql:244` |
| `correct_packaging_run_outputs` | `20261117090000_split_batch_cost.sql:381` |
| `lock_packaging_materials` | `20261023150000_lock_retry_not_nowait.sql:35`. It reads nothing: it takes table locks, `format_bom` among them. Add `public.brands` to its lock list so a label pointer cannot change during a close. |

`record_repack_impl` and the format editor keep `format_bom`.

Close cost (`20261117090000_split_batch_cost.sql:246-258`) sums each material's
`private.material_source_cost`, and is null when any is null. Two rules keep a
label from removing a can lot's cost:

- A label row is costed only when the run's material record has an actual for
  it with `qty_used > 0`.
- A label's unit cost is `material_source_cost`, else its typed price
  `purchase_unit_cost_cents`. Other materials keep today's rule.

Planning does not draft labels:

- `material_requirements` gains a last column `label boolean`: the material is
  some brand's `label_material_id`.
- `draft_purchase_order_from_requirements` skips a label row with reason
  `label`, beside `no_vendor` and `out_of_reach`.
- `canDraftMaterialRequirement` (`lib/mgr/supply-workflow.ts:64`, from #2015)
  is the one rule for what Planning may draft. It refuses a label row, so
  `toPlanningViewProps` (`lib/mgr/planning-view.ts:111`) leaves label rows out
  of `draftIds`. Their detail ends "order from the packaging schedule".

**More files:** `lib/mgr/supply-workflow.ts` and its test,
`lib/mgr/planning-view.ts`, `tests/planning-view.test.ts`,
`lib/commands/purchasing.ts` (the requirements row type).

- [ ] Add tests: a run of 136 Cases for a labelled brand plans 3,264 of its
  label; 10 Four Packs plan 40; kegs plan none; `material_requirements` shows
  the label short by 3,264 with the label vendor and a business-day `buy_by`;
  a repack of one Case moves no label stock; a can format with null
  `units_per_case` plans no label. Run; they fail.
- [ ] Add cost tests. Each closes a labelled can run and asserts every output's
  `unit_cost_cents` is not null:
  - labels received at `9.5`, which differs from the typed `8.25` so the test
    can tell them apart: the Case cost is the liquid cost plus `228`;
  - label stock from a material count, never received: the same, from the
    typed price;
  - a label line received with no price: the same, from the typed price;
  - no label stock, so no label actual: the liquid cost alone.
- [ ] Add Planning tests: the draft command given a label material returns it
  under `skipped` with reason `label` and creates no PO; a vendor group of
  only label rows has empty `draftIds` (review focus 7).
- [ ] Add the view, switch the five readers, and make the Planning changes.
  Run the four test files and the full `bun run test`.

**Depends on:** Task 6.

### Task 8: the label settings

**Files**
- Modify: the Task 6 migration
- Modify: `lib/commands/settings.ts:122` (`BREWERY_COLUMNS`) and `:222`,
  `lib/commands/purchasing.ts` (`list_vendors`), `app/(app)/settings/settings-form.tsx`,
  `components/mgr/views/brewery-settings-form.tsx`, `lib/mgr/settings-view.ts`
- Test: `tests/settings.test.ts`, `tests/settings-view.test.ts`,
  `tests/settings-field-validation.test.ts`
- Docs: `content/docs/staff-guide.mdx`, Settings

**Interfaces**
- `set_brewery_operating_defaults` input gains `labelVendorId: string | null`
  and `labelPricePer1000Cents: number | null`, whole cents. The two travel
  together: send both or neither. Both omitted keeps the stored values
  (`p_set_label` false). Both sent writes both, and a null vendor is "None".
- The quantity break. `breweries` gains `label_break_qty integer` (`> 0`) and
  `label_break_price_per_1000_cents integer` (`>= 0`), with a CHECK that both
  are null or both are set. `set_brewery_operating_defaults` gains
  `p_label_break_qty integer default null` and
  `p_label_break_price_per_1000_cents integer default null`, written with the
  other two label values when `p_set_label` is true. Drop the Task 6
  signature so no overload remains.
- The command input gains `labelBreakQty: number | null` and
  `labelBreakPricePer1000Cents: number | null`. They are sent with the other
  two label fields. Both null means no break. One without the other is
  refused: "type both the break quantity and its price, or neither".

- [ ] Add tests: both values save and read back; a vendor of another brewery
  is refused; one of the two sent without the other is refused; a call with
  neither keeps both; "None" clears the vendor; the form shows the price as
  dollars per 1,000, "82.50", and sends `8250`; a break of 10,000 labels at
  "75.00" saves and reads back as `10000` and `7500`; a break quantity with
  no break price is refused; clearing both removes the break;
  `list_vendors({ active: true })` leaves out an inactive vendor. Add view
  tests for what Save still needs: "a label price per 1,000" when a vendor is
  picked with no price; "both the break quantity and its price, or neither";
  "a break price below the label price". Run; they fail.
- [ ] Add the four fields to the Brewery details form, as one group of two
  rows. **Label vendor** sits beside **Label price per 1,000 ($)**. **Break
  quantity (labels)** sits beside **Break price per 1,000 ($)**. One line of
  help follows: "An order of this many labels or more uses the break price."
  The break fields are optional.
- [ ] Say what Save still needs in `brewerySettingsReason`, so the form
  refuses before the server does. The server refusals stay as the backstop.
- [ ] Run `bun run docs:api`, then the three test files, `tests/api-docs.test.ts`
  and `tests/mgr-screens.test.ts`.

**Components**

| Element | Use | Copy from |
| --- | --- | --- |
| The form | the Brewery details form and its two-column grid. There is no separate operating defaults form. | `components/mgr/views/brewery-settings-form.tsx:35` |
| Label vendor | `E.pick` with a `{ value: "", label: "None" }` option | `components/mgr/views/sku.tsx:69` |
| Its options | `list_vendors` with a new input `active`. A stored vendor that is no longer active is added as its own option, from the brewery's row. No filter in the page. | `lib/commands/purchasing.ts:150` |
| Money fields | `E.edit(…, "number")` with `optionalMoneyError`, `toCents` and `dollarsInput`, at two decimals | `components/mgr/views/keg-fleet.tsx:41` |
| Break quantity | `E.edit(…, "number", …, { min: 1, step: 1 })` | `components/mgr/views/vendor.tsx:55` |
| Help line | `FieldDescription` with an id, passed as `aria-describedby` | `components/mgr/views/brewery-settings-form.tsx:47` |
| Save and feedback | the form's own `E.submit` and `CommandFormMessage` | `components/mgr/views/brewery-settings-form.tsx:60` |

**Depends on:** Task 6.

### Task 17: labels for a beer that is not scheduled

**Files**
- Modify: the Task 6 migration
- Modify: `lib/commands/catalog.ts` or the file that owns `get_brand` (the
  read and the new command), `lib/mgr/brand-view.ts`,
  `components/mgr/views/brand.tsx`, the brand page under
  `app/(app)/catalog/brands/[id]/`, `lib/mgr/api-operations.ts`
- Test: `tests/label-materials.test.ts`, `tests/brand-view.test.ts` or the
  file that tests `brand-view.ts`
- Docs: `content/docs/staff-guide.mdx`, the beer's page; `bun run docs:api`

**Interfaces**
- `public.track_brand_labels(p_brewery uuid, p_brand uuid, p_request_id uuid)
  returns uuid`: calls `private.ensure_brand_label` and returns the label
  material's id. It refuses with "pick a label vendor in Settings first" when
  the brewery has none. A second call returns the same id and writes nothing.
- Command `track_brand_labels`, input `{ brandId }`, roles `PO_ROLES`.
- The brand read gains `label: { materialId: string; onHand: number;
  onOrder: number } | null` and `canTrackLabels: boolean`. `canTrackLabels` is
  true when the brewery has a label vendor, the brand has an active SKU on a
  can format, and it has no label material. The query works this out, not the
  page.

- [ ] Add database tests: tracking creates the material with the label
  vendor and price, linked to the brand; a second call returns the same id; no
  label vendor is refused; another brewery's brand is refused; a sales member
  is refused; after tracking, scheduling the beer in cans creates no second
  material. Run; they fail.
- [ ] Add view tests for the row's three states below. Run; they fail.
- [ ] Add the function, the command with its `API_AREAS` rule, the two read
  fields and the row.

**The row** on the beer's page, one `E.row` titled "Labels":

| State | Detail | Right side |
| --- | --- | --- |
| No label vendor, or no active can SKU and no label material | no row | |
| Can track | "Not tracked. A scheduled can run starts it." | `E.act("Track labels")` for a member who can order; nothing for others |
| Tracked | "4,000 on hand · 3,264 on order" | a link to the material's page |

**Components**

| Element | Use | Copy from |
| --- | --- | --- |
| The row | `E.row(title, detail, action)` | `components/mgr/views/brand.tsx:202` |
| Track labels | `E.act` with `onClick`, off while the command runs, and `CommandFormMessage` for a refusal | `app/(app)/planning/draft-button.tsx` |
| Link to the material | the row's `href`, as other rows that open a record | `components/mgr/e.tsx:222` |

**Depends on:** Task 6. Runs beside Tasks 9 to 12.

### Task 18: a label price change reaches existing label items

**Files**
- Modify: the Task 6 migration (`set_brewery_operating_defaults`)
- Test: `tests/settings.test.ts`
- Docs: `content/docs/staff-guide.mdx`, Brewery details

**Rule**
- A label item takes the label price when it is made. When Settings saves a
  different label price, every label item of the brewery whose price still
  equals the old label price takes the new one.
- A label item whose price was typed by hand, so it differs from the old label
  price, keeps its price.
- A label item is a material some brand's `label_material_id` names. The
  price compared and written is `purchase_unit_cost_cents`, the label price
  per 1,000 divided by `1000.0`.
- Clearing the vendor removes inherited vendor assignments, not prices or
  stock. Re-enabling assigns items with no vendor. Preserve explicit overrides.
  Refuse switching or clearing while any draft contains labels. Name the PO.

- [ ] Add tests: two label items at the old price and one typed by hand;
  after saving a new label price the two hold the new price and the third is
  unchanged; saving the same price changes nothing; another brewery's label
  items are untouched. Run; they fail.
- [ ] Add one `update` to `set_brewery_operating_defaults`, after it reads the
  old price under its lock.
- [ ] Say it in the staff guide beside the label price field.

**Depends on:** Task 8. Runs beside Tasks 12 and 17.

### Task 9: what each packaging date needs

**Files**
- Modify: the Task 6 migration
- Modify: `lib/commands/purchasing.ts`
- Create: `tests/label-orders.test.ts`

**Interfaces**
- Produces `public.label_needs`, `security_invoker`, one row per packaging date
  and label material on an open run:

| Column | Meaning |
| --- | --- |
| `brewery_id`, `planned_on`, `material_id`, `brand_id` | the row's key |
| `qty_needed` | labels the date's runs plan, through `packaging_material_plan` |
| `qty_through` | `qty_needed` summed over this material's open runs on or before `planned_on`; null when any of those dates has a null `qty_needed` |
| `on_hand`, `on_order` | Stock and outstanding `po_open_balances` due by this date, across vendors. Received quantities count only in stock. |
| `available` | Stock and eligible deliveries less supply consumed by earlier dates. An unmet need stays on its own date. |
| `qty_to_order` | `greatest(0, qty_needed - available)` when known |
| `qty_drafted` | this material's quantity on draft POs for the label vendor whose `expected_on` is `planned_on` |
| `draft_po_id`, `open_po_id` | The date's label draft even if the scheduled beers change, and the first delivery contributing to this beer on this date |
| `warning_po_id`, `warning_expected_on` | When short, the first later or undated delivery. It does not suppress ordering. |
| `due`, `late` | Order by today or earlier, and strictly before today, in the brewery's timezone. Both false without a deadline. |
| `order_by` | `add_business_days(planned_on, -lead_time_days)` of the brewery's label vendor; null when the vendor has no lead time |

A labelled beer on a can format with null `units_per_case` still gets a row,
with `qty_needed` and `qty_to_order` null. It is never zero. Every later date
of that beer has a null `qty_through` and `qty_to_order` too: stock covers the
earliest date first, and how much the unknown date takes is not known. A date
with a Case run and a loose-can run of one beer has a null `qty_needed`.

- Produces query `list_label_needs`, input `{}`, roles `PO_ROLES` plus
  `brewer`, rows as above with `brandName`, `brandAlias`, `draftPoNumber` and
  `openPoNumber`. A row can hold both a draft and an earlier open order, and
  that date's row in the Labels list names each by its own number.
- Return `warningPoNumber` for late or undated deliveries. Use the view's
  deadlines for the schedule and Today. Test early, on-time, late, undated
  and partially received deliveries, reschedules and local midnight.

- [ ] Write `tests/label-orders.test.ts` with these cases:
  - one beer, one run of 136 Cases: `qty_to_order` 3,264;
  - Lantern on two dates needing 480 and 336, nothing in stock: 480 and 336;
  - the same after the first order is sent: 0 and 336;
  - the same with 4,800 on hand: 0 and 0;
  - a run moved to a later date after its order is sent: the new date shows 0
    and `open_po_id` set (review focus 4);
  - a draft for 3,168 and a need of 3,264: `qty_drafted` 3,168 and
    `qty_to_order` 3,264 (review focus 2);
  - a label vendor with no lead time gives a null `order_by`;
  - a can format with null `units_per_case` gives a row with null `qty_needed`;
  - an unknown date, then a date needing 336 with 500 on hand: the later row
    has `qty_needed` 336 and a null `qty_through` and `qty_to_order`;
  - one date with a Case run and a loose-can run of one beer: null
    `qty_needed`.
  Run; it fails on the missing view.
- [ ] Add the view and the query. Add its `API_AREAS` rule and run
  `bun run docs:api`.
- [ ] Run `tests/label-orders.test.ts` and `tests/api-docs.test.ts`.

**Depends on:** Task 7.

### Task 10: Create label order

**Files**
- Modify: the Task 6 migration, `lib/commands/purchasing.ts`
- Test: `tests/label-orders.test.ts`

**Interfaces**
- Produces command `draft_label_order`, input `{ plannedOn: string }`, roles
  `PO_ROLES`, result `{ purchaseOrderId: string }`.
- SQL: `public.draft_label_order(p_brewery uuid, p_planned_on date, p_request_id uuid) returns jsonb`,
  using `private.assert_staff`, `private.claim_command_request` and
  `private.complete_command_request` as `draft_purchase_order_from_requirements`
  does (`00001_baseline.sql:5885`).
- It is its own function because that one reads per-material totals, skips
  late lines and sets no expected date. Sharing it would take three flags.

Rules:
- Vendor is the brewery's label vendor. `expected_on` is `p_planned_on`. The
  note is "Label order for packaging" plus the date.
- One line per `label_needs` row for the date with `qty_to_order > 0`, late or
  not.
- Each line's `unit_cost_cents` is the material's `purchase_unit_cost_cents`,
  which may be null. The exception is the quantity break: when the brewery
  has one and the draft's labels, summed over its lines, are at or above
  `label_break_qty`, every line's price is
  `label_break_price_per_1000_cents / 1000.0`. Nothing else fills a PO line's
  price from the material
  today, and a receipt line with no cost blocks its QuickBooks bill.
- Refuse with "no label vendor set" when there is none.
- Refuse with "nothing to order for that date" when every row is zero.
- Refuse with "a label order is already drafted for that date" when
  `draft_po_id` is set on any row.
- Keep the brewery row lock through the draft check and insert. Settings
  takes the same lock before checking for drafts. Test simultaneous requests
  with different IDs and a vendor switch racing a draft.

- [ ] Add tests for each rule, plus: the draft for 2026-12-23 holds four lines
  of 3,168, 3,168, 3,672 and 3,264; a late date still drafts; a second call
  with the same request id returns the same PO. Add break tests, with a break
  of 10,000 at `7500`: that four-line draft totals 13,272 and every line is
  priced `7.5`; a draft of one line of 3,264 is priced `8.25`; a draft that
  totals exactly 10,000 gets the break; with no break set the 13,272 draft is
  priced `8.25`. Run; they fail. A database
  test takes its packaging date from `current_date`, not a literal, so it
  does not start failing when the literal date passes.
- [ ] Write the function and register the command. Add its `API_AREAS` rule
  and run `bun run docs:api`.
- [ ] Run `tests/label-orders.test.ts`, `tests/api-docs.test.ts` and
  `bun run test`.

**Depends on:** Task 9.

### Task 11: the Labels list on the packaging schedule

**Files**
- Create: `lib/mgr/label-orders-view.ts`, `tests/label-orders-view.test.ts`,
  `app/(app)/packaging/label-order-button.tsx`
- Modify: `app/(app)/packaging/page.tsx`, `lib/mgr/packaging-runs-view.ts:157`,
  `components/mgr/views/packaging-runs.tsx:100`, `lib/commands/packaging.ts`
  (`materialShortages`)
- Test: the file that already tests `list_packaging_runs` shortages
- Docs: `content/docs/staff-guide.mdx`, Packaging

**Layout** (settled 2026-12-16, after the usability audit)

A **Labels** section sits above Upcoming. It has one row per canning date that
has labels to order, or a label order not yet received. A date whose labels
are all on hand has no row. With no rows the section is not drawn. Upcoming
keeps its columns and its sort.

Each row is dense, like a row in a GitHub list:

| Part | Holds |
| --- | --- |
| Title | the date, "Wed, Dec 23" |
| Detail | one sentence, from the table below |
| Right | **Create label order**, or the PO's number as a link |
| Tone | the warning dot when late |

**Interfaces**
```ts
export type LabelRowView = {
  key: string;             // ISO packaging date
  title: string;           // "Wed, Dec 23"
  detail: string;
  late: boolean;
  draftDate?: string;      // set when Create label order is offered
  po?: { text: string; href: string };
};
export function toLabelRows(rows: LabelNeedRow[], canOrder: boolean): LabelRowView[];
```
- Use the query's `late` flag rather than the browser's date.
- `canOrder` is `canRun(ctx, "draft_label_order")`. A brewer reads the list
  and cannot order. Without `canOrder` a row has no `draftDate` and no `po`,
  and a row with something to order ends " · an admin or warehouse member
  orders labels".
- A beer whose stock on hand alone covers its need counts as on hand,
  whatever is on order.

The detail for one date, by state. This table is the wording that ships. Where
the Design section's table differs, this one wins. The first state that
matches wins.

| State | Detail | Right |
| --- | --- | --- |
| A draft holds the date's labels | "PO-0003 draft, not sent" | PO-0003 |
| The same, past the order-by date | "PO-0003 draft, not sent · was due Wed, Dec 16" | PO-0003 |
| The draft is short for a beer | "PO-0003 draft has 3,168 for Bird #3 · needs 3,264" | PO-0003 |
| Something to order | "4 beers · 13,272 labels · order by Wed, Dec 16" | Create label order |
| The same, late | "4 beers · 13,272 labels · order was due Wed, Dec 16" | Create label order |
| Some of the date's beers are covered | "2 of 4 beers · 6,528 labels · order by Wed, Dec 16" | Create label order |
| A sent PO, and more to order since | "PO-0003 sent · 96 more for Bird #3 · order by Wed, Dec 16" | Create label order |
| The label vendor has no lead time | "4 beers · 13,272 labels · set a lead time on the label vendor" | Create label order |
| A sent PO covers it | "PO-0003 sent, not received" | PO-0003 |
| Everything is on hand | no row | |

A beer whose `qty_to_order` is null is not ordered. Its date's detail gains
" · Bird #3: cans per case not set", and the date has a row even when nothing
else is to order. This covers a later date of a beer whose earlier date is
unknown.

- [ ] Write `tests/label-orders-view.test.ts`: one case per row above, the
  null `qty_needed` case, a brewer's row, and a date that is late by the
  brewery's date but not by UTC. Run; it fails on the missing module.
- [ ] Add a test: `list_packaging_runs` leaves a brand's label material out of
  each run's shortages. The Labels list owns that need. Without this every
  can run reads "Label short" and "Resolve" until its order is sent. Run; it
  fails.
- [ ] Implement `toLabelRows`. `toPackagingRunsViewProps` carries
  `labels: LabelRowView[]`. Put the shortage predicate in `materialShortages`,
  in the query.
- [ ] Add the button. It runs `draft_label_order` and opens the new PO.
- [ ] Run both test files and `tests/mgr-screens.test.ts`. Check the page in
  the browser, phone and desktop, with a seeded label vendor and two dates.

**Components**

| Element | Use | Copy from |
| --- | --- | --- |
| The section | `E.ttl("Labels")`, then one `E.row(title, detail, right, late ? "w" : "")` per date | `components/mgr/views/planning.tsx:39` |
| Create label order | `E.act("Create label order", late ? "attention" : "primary", undefined, onClick, busy \|\| done)`. Not a filled `Button`: several dates would put several filled buttons on one page. While busy it reads "Creating…". | `components/mgr/e.tsx:249` |
| The command | `useCommandAction().run("draft_label_order", { plannedOn }, …)`. It makes the request id. | `app/(app)/planning/draft-button.tsx` |
| After success | open the new PO from the result, and latch the button off with `done` | `app/(app)/transfers/new-transfer-form.tsx:42`, `app/(app)/orders/[id]/restock/put-back-button.tsx:14` |
| A refusal | `CommandFormMessage`, in that date's row | `components/mgr/command-form.tsx:199` |
| PO link | `E.act("PO-0003", "primary", href)` | `components/mgr/views/packaging-runs.tsx:36` |
| Handing the button to the view | as the Planning page hands `DraftButton` to `PlanningView` | `app/(app)/planning/page.tsx` |

**Depends on:** Tasks 9 and 10.

### Task 12: label wording, names and price

**Files**
- Modify: `lib/mgr/labels.ts`, `lib/mgr/po-email.ts`, `lib/mgr/money.ts`,
  `lib/commands/purchasing.ts:427`, `lib/mgr/receive-po-view.ts`
  (`poLineDetail`), `lib/mgr/new-po-view.ts`, `components/mgr/views/receive-po.tsx`,
  `components/mgr/views/new-po.tsx`, `components/mgr/views/material.tsx`
- Test: `tests/po-email.test.ts`, `tests/enum-labels.test.ts` or the file that
  already tests `nameWithAlias`
- Docs: `.agents/superpowers/specs/brewing-domain.md:18`, the per-beer label row

**Interfaces**
- Produces `labelOrderName(brand: { name: string; alias?: string | null }): string`,
  "Alias (Name)" or the name alone.
- `PoEmailLine` gains `labelFor?: { name: string; alias: string | null }`,
  filled from the brand whose `label_material_id` is the line's material.

- [ ] Add tests:
  - `labelOrderName` gives "Marsh Wren #2 (Bird #2)" and "Harbor IV";
  - a PO whose every line has `labelFor`, expected 2026-12-23, has the body
    shown under Goal, exactly;
  - the name printed follows the brand after it is renamed, not the material's
    stored name;
  - a PO with one label line and one malt line uses the Purchase Order wording,
    and names the label line by `labelOrderName` plus " label";
  - the `mailto:` body round-trips for "Bird #3" (review focus 1).
  Run; they fail.
- [ ] Add tests for the price reading and the two checks:
  - `per1000(8.25)` gives "$82.50 per 1,000", and a blank or invalid price
    gives nothing;
  - a PO line for a label is titled "Bird #3 label", from `labelOrderName`,
    and its detail ends "· $75.00 per 1,000";
  - `labelBreakNote` for a break of 10,000 at $75.00 and a label price of
    $82.50: 9,800 labels priced 7.5 gives "9,800 labels is under the 10,000
    break. 4 lines are priced at the break price; the regular price is $82.50
    per 1,000."; 12,000 labels priced 8.25 gives "12,000 labels is at or over
    the 10,000 break. 3 lines are priced above the break price of $75.00 per
    1,000."; matching prices, or no break, give nothing;
  - picking a label material on Edit purchase order fills Unit cost from the
    material's typed price.
  Run; they fail.
- [ ] Implement:
  - the label line's title and per-1,000 detail on the PO page;
  - "= $82.50 per 1,000" under every box where a label's price is typed: a PO
    line on New and Edit purchase order, Receive, Correct receipt, and the
    label material's own price. It follows the typed value and shows nothing
    for a blank or invalid one;
  - the `labelBreakNote` text, as a note on a draft label order's page and on
    Edit purchase order;
  - Email as a button on any draft PO, so it can be tapped on a phone. On a
    label order one line follows it: "Attach the label art in your mail
    program and send it, then Mark sent."
- [ ] Run the test files and `tests/purchasing-view.test.ts`. Open a drafted
  label order in the browser and follow the Email link.

**Components**

| Element | Use | Copy from |
| --- | --- | --- |
| Per-1,000 text | one formatter, `per1000`, in `lib/mgr/money.ts`. Lint lets no other module draw money. | `money` in the same file |
| PO line title and detail | `E.row`, with the title from `labelOrderName` and the detail from `poLineDetail` | `app/(app)/purchase-orders/[id]/po-actions.tsx:54` |
| Hint under a price box | `FieldDescription` with an id, passed to the field as `aria-describedby`. Not `E.edit`'s `note`: a number field drops it. The Receive cost field needs an `id` first. | `components/mgr/views/brewery-settings-form.tsx:47` |
| Break note | `E.note` | `components/mgr/views/packaging-materials.tsx:45` |
| Email button | a ghost `Button` wrapping the `mailto:` anchor with `asChild`. `E.btn` wraps a route `Link`. | `components/ui/button.tsx` |
| The line after Email | `FieldDescription` | as above |

**Depends on:** Task 6. Runs beside Tasks 9 to 11.

---

### Added during Phase 3's review

The review of the whole branch added four behaviors that no task above names.

- **Track labels waits for a Settings save.** `track_brand_labels` takes the brewery's workflow lock before it makes the item. A label price saved at the same moment cannot leave the new item at the old price.
- **A vendor change moves label items.** Changing the label vendor moves each label item whose default vendor is still the old vendor. An item pointed at another vendor by hand stays.
- **A label is never short on the material plan.** `get_packaging_material_plan` keeps a label row's on-hand and on-order figures and leaves its shortage empty. The schedule sheet, the close form and chat no longer call a label short, because labels are ordered per run.
- **A draft is matched, not linked.** Moving a run leaves its draft on the original expected date. Resolve label drafts before changing vendors.

## Phase 4: keep or discard at run close

Branch `feat/label-leftovers`.

### Task 13: the label row's arithmetic

**Files**
- Modify: `lib/mgr/packaging-actuals.ts`, `lib/commands/packaging.ts`
  (`get_packaging_close_plan`)
- Test: `tests/packaging-actuals.test.ts`, `tests/packaging-actuals-view.test.ts`

**Interfaces**
- `get_packaging_close_plan` marks each material `label: boolean`, and for a
  label adds `openLabelPo: { id: string; number: string } | null`.
- A label material with no stock at all is left out of the close plan, in
  `get_packaging_close_plan` and in `close_packaging_run` alike. One SQL
  function owns that rule and both call it. Planning still counts it.
- Produces:
```ts
export type LabelLeftover = "keep" | "discard";
export function labelActual(source: { qty: number }, cansPackaged: number, choice: LabelLeftover): { used: number; loss: number; unused: number };
```
- `packagingActualsReady` is false while a label row has no choice.
- `packagingCloseReason` names the missing choice: "a Keep or Discard choice
  for Bird #3 labels".
- Label stock in more than one bin is drawn from the fullest bin first. The
  row asks for no location or bin.
- **A run can close before its label order is received in MGR** (owner,
  2026-12-16). When the beer has a sent label order that is not received and
  no label stock, the close plan keeps the label row with
  `openLabelPo` set. The row asks for one explicit choice, "Close without
  recording labels", off until the person turns it on.
  `packagingActualsReady` is false until then. The run then closes with no
  label actual. Receiving the order later records those labels as used on
  this run (Task 16).

- [ ] Add tests:
  - 3,264 on hand, 3,200 packaged, discard: used 3,200, loss 64, unused 0;
  - the same, keep: used 3,200, loss 0, unused 64;
  - 4,800 on hand, 480 packaged, keep: used 480, unused 4,320;
  - 3,000 on hand, 3,264 packaged: used 3,000, loss 0, and close succeeds
    (review focus 5);
  - a labelled beer with no label stock and no open label order closes, and
    its record has no label row;
  - the same beer with a sent, unreceived label order is not ready until
    "Close without recording labels" is on, and then closes with no label row;
  - a label row with no choice is not ready.
  Run; they fail.
- [ ] Implement. Cans packaged is the run's actual output through
  `sku_packaging_materials`.
- [ ] Run both test files and `bun run test`.

**Depends on:** Phase 3 on `main`.

### Task 14: the label row on the close screen

**Files**
- Modify: `components/mgr/views/packaging-materials.tsx:44`,
  `lib/mgr/close-packaging-run-view.ts`, `app/(app)/packaging/[id]/run-actions.tsx`
- Test: `tests/packaging-actuals-view.test.ts`
- Docs: `content/docs/staff-guide.mdx`, closing a run;
  `.agents/superpowers/specs/brewing-domain.md:18`

- [ ] Add view tests:
  - a label row has no quantity inputs and no location or bin pick;
  - it shows its working: "4,800 on hand · 480 used · about 4,320 left";
  - when cans outnumber labels it reads "Used 3,000, every label on hand. 264
    cans have no label recorded.";
  - it offers Keep the rest and Discard the rest with neither chosen;
  - Still needed reads "a Keep or Discard choice for Bird #3 labels" until one
    is picked;
  - a label is not offered by Add material source;
  - with `openLabelPo` and no stock it reads "PO-0003 is not received", and
    offers one switch, "Close without recording labels", off. Under it:
    "Receiving PO-0003 later records these labels as used on this run." Still
    needed reads "receive PO-0003, or close without recording Bird #3 labels".
    Admin and Warehouse get a link to that PO. A brewer gets no link.
  Run; they fail.
- [ ] Implement. The row is one line of working, the choice, and one line of
  help: "Keep if this beer will be canned again with the same label. Discard
  if it will not." Add one sentence to the close page's instructions: "Labels
  have no quantity to type: pick Keep or Discard."
- [ ] Run the test file and `tests/mgr-screens.test.ts`. Close a seeded run in
  the browser, phone and desktop, once with Keep and once with Discard, and
  read the label's stock afterwards.

**Components**

| Element | Use | Copy from |
| --- | --- | --- |
| The row | the existing material row, without its three number fields and its picks | `components/mgr/views/packaging-materials.tsx:38` |
| Working and help lines | `FieldDescription`, with ids the choice points at | `components/mgr/views/brewery-settings-form.tsx:47` |
| Keep or Discard | `E.chips(["Keep the rest", "Discard the rest"], on, { onChange, label: "Leftover Bird #3 labels" })` with `on = -1` for nothing chosen. `E.chips` cannot start empty today: change its `value: arr[on]` to `value: arr[on] ?? ""` in `components/mgr/e.tsx:317`. Add no radio-group component. | `components/mgr/views/channel.tsx:50` |
| Why Close is off | one more item in `packagingCloseReason` | `lib/mgr/close-packaging-run-view.ts:43` |
| The unreceived order | `E.info` holding an `E.link` | `components/mgr/views/receive-po.tsx:94` |
| Close without recording labels | `E.sw(on, label, onChange)` | `components/mgr/e.tsx:269` |

**Depends on:** Task 13.

### Task 16: receiving labels after their run closed

The owner chose to let a run close before its label order is received
(2026-12-16). Without this task those labels would count as on hand once
received, and a core beer's next order would come to zero.

**Files**
- Create: `supabase/migrations/<stamp>_label_receipt_after_close.sql`,
  `tests/label-leftovers.test.ts`
- Modify: `lib/commands/purchasing.ts` (the receive page's read),
  `lib/mgr/receive-po-view.ts`, `components/mgr/views/receive-po.tsx`
- Test: `tests/purchasing-view.test.ts`
- Docs: `content/docs/staff-guide.mdx`, receiving and closing a run

**Interfaces**
- One SQL function owns the rule,
  `private.label_use_before_receipt(p_brewery uuid, p_material uuid)`, giving
  `run_id` and `qty` rows. It covers the can runs of the beer whose label is
  `p_material` that closed on or after the `ordered_on` of the oldest sent or
  partly received PO holding that material. A run's `qty` is its cans
  packaged minus the label consumption already linked to it. Rows with zero
  are left out.
- `receive_purchase_order`, after it writes a label line's receipt, takes
  those runs oldest first. For each it writes a `consumption` movement from
  the receiving location and bin, linked to the run through
  `packaging_run_consumptions`, until the received quantity or the runs'
  quantities run out.
- The closed run's lot cost does not change. A label recorded this way is
  stock only.
- The receive page's read gives each label line
  `usedBeforeReceipt: { runNumber: string; qty: number }[]`, from the same
  function.

- [ ] Add tests:
  - an order of 3,264 is sent, the run closes without recording labels after
    packaging 3,240 cans, and 3,264 are received: 24 are on hand, a
    consumption of 3,240 is linked to the run, and the run's output cost is
    unchanged;
  - the same with only 3,000 received: none on hand and a consumption of 3,000;
  - a second receipt of the remaining 264 records 240 more as used and leaves
    24 on hand;
  - a run that closed before the order was sent is not touched;
  - a beer with no closed run receives as it does today;
  - the receive line reads "R-0042 packaged 3,240 cans before these labels
    were received. Receiving records 3,240 as used on that run."
  Run; they fail.
- [ ] Write the migration and the read. Run `bun run migrations:lock` and
  `bun run docs:api`.
- [ ] Run both test files, `tests/purchasing.test.ts` and `bun run test`.

**Components**

| Element | Use | Copy from |
| --- | --- | --- |
| The line's note | `E.info` under that receipt line | `components/mgr/views/receive-po.tsx:94` |

**Depends on:** Task 13.

Leftovers from an order received after its run closed stay on hand. The
receive form does not ask Keep or Discard.

---

## Phase 5: the Today reminder

Branch `feat/label-order-reminder`.

### Task 15: a Today row when a label order is due

**Files**
- Create: `supabase/migrations/<stamp>_today_label_order_due.sql`
- Modify: `lib/commands/today.ts:11`, the Today view model and its labels
- Test: `tests/commands-today.test.ts`, `tests/today-view.test.ts`
- Docs: `content/docs/staff-guide.mdx`, Today

**Migration**
`create or replace` `private.today_candidates` from its latest definition
(`20261104044054_today_order_amount.sql`), adding one candidate per packaging
date:

| Field | Value |
| --- | --- |
| `reason` | `label_order_due` |
| When | A `label_needs` row has `qty_to_order > 0` and `due`. A draft, late delivery or short order does not clear a remaining gap. |
| `subject_type`, `subject_id` | `packaging_run`, the date's lowest-numbered run |
| `safe_label` | "Labels for Dec 23" |
| `detail` | "order by Dec 16", or "order was due Dec 16"; with a draft, "PO-0003 is drafted, not sent" |
| `due_at` | the end of `order_by` in the brewery's time zone |
| `href` | the draft PO when there is one, else `/packaging` |
| `recipient_roles` | `admin`, `warehouse` |

A second candidate covers the order that went out and was never received:
reason `label_order_due`, when a sent or partly received PO for the label
vendor has `expected_on <= current_date`. Its `safe_label` is "Labels for Dec
23", its `detail` "PO-0003 sent, not received", and its `href` that PO.

- [ ] Add tests: a sent label order whose expected date is today gives one
  row naming the PO, and none once it is received.
- [ ] Add tests: a date due today gives one row; due tomorrow gives none; a
  date with a sent order gives none; a date with an unsent draft still gives
  one, naming the draft; two beers on one date give one row; a brewer does not
  see it. Run; they fail.
- [ ] Add `label_order_due` and `packaging_run` to the `TodayItem` unions and
  the query description. Check whether the chat scan
  (`.agents/superpowers/specs/2026-09-01-mgr-chat-notifications-design.md`)
  forwards new reasons; if it does, add the reason to its allow-list or its
  skip-list on purpose.
- [ ] Write the migration, run `bun run migrations:lock`, `bun run docs:api`,
  the two test files, `tests/taproom-today.test.ts` and `bun run test`.

**Depends on:** Phase 3 on `main`.

---

## At launch, after Phase 4 lands

These are owner steps on Production, not code. They wait for Phase 4: until
then a label is an ordinary typed row at run close. A person picks its bin
and types the number used, or picks any bin and types zero when no labels are
in stock (seen on the test stack, 2026-12-16).

1. Settings: pick the label vendor and type the label price per 1,000.
2. For each core beer with labels on the shelf: open the beer in Catalog,
   press **Track labels**, then enter the count with the existing material
   count. A beer already on the packaging schedule has its label item and
   needs no press.
3. Vendors: confirm each vendor's lead time still reads right as business days.
