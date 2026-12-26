# Label orders from the packaging schedule

Status: design approved by the owner 2026-12-15. Phases 1 to 3 are built (#2094,
#2095, #2116, then #2156 and #2161). Phase 4 is coded on the unmerged branch
`feat/label-leftovers`. Phase 5 is not built. How to use it: **Packaging**, **Track a
beer's labels** and **Production defaults** in `content/docs/staff-guide.mdx`.

Each canned beer needs its own printed label, and the vendor needs the order some
business days before the packaging date. MGR drafts one purchase order for each
packaging date. The owner emails it from their own mail program with the art attached.

**Known gap until Phase 4:** once a label vendor is set, every can run's close lists
the beer's label as an ordinary material and asks for used, lost and unused numbers.
With no labels in stock, the person picks any bin and types zero (seen 2026-12-16). That
breaks owner decision 4. The launch steps at the end wait for Phase 4.

## What the owner decided

2026-12-15:

1. The label count for a beer is its planned cases on the run, times the cans in a case.
2. A label order is a real purchase order, not only an email. It is received, costed
   and billed like any other.
3. It goes out through the owner's own mail program. MGR fills in the email, stores no
   label art and sends nothing.
4. Nobody counts labels. MGR works out what is left: ordered minus used. This replaced
   the 2026-09-07 rule to count whole rolls.
5. After a run, leftover labels are kept or discarded. One-off beers usually discard.
6. The label vendor's lead time is 5 business days. Lead time is set per vendor.
7. The order carries a beer's alias and name. The vendor's invoice names beers by name,
   and the owner's email names them by series.
8. Labels are priced per 1,000. Shipping is extra, varies by shipment, and can add 20
   to 30 percent.
9. Core beers such as Lantern are sometimes bought in bulk, ahead of any one run, on
   the same shipment as another date's labels.

2026-12-16:

- A beer that is not scheduled can still have its labels ordered or counted.
  **Track labels** on its page creates the label item.
- The vendor counts a quantity break across the whole order, not per beer.
- Settings takes the label price per 1,000. A PO line, a receipt and the material's own
  price are typed per label, with the per-1,000 reading under the box.
- A run can close before its label order is received, with an explicit "Close without
  recording labels". Receiving the order later records those labels as used on that
  run. The run's lot cost does not gain the label cost.

## Choices approved with the plan

- Business-day lead time applies to every vendor. There is no holiday calendar:
  Christmas Day counts as a business day, so an order around a holiday goes out earlier
  by hand.
- A late label order is still drafted, and marked late. Planning's own draft leaves late
  lines off.
- MGR adds no spare labels and has no rule for when to stock up. A stock-up is an edit
  to a draft: raise a quantity, or add a line for a beer not packaged that day.
- A beer with two open runs gets only the first run's labels on the first order.
- Only scheduled runs count. Projected demand shows in Planning and is not ordered.
- One price per 1,000 in Settings fills each new label item. Settings refuses a label
  vendor with no price, so every new item has one.
- No keg collars or other per-beer materials.

## Rejected

- **The order as an email only** (owner). No receiving, cost, bill or label inventory.
- **A bill of materials per SKU.** A table and an editor that only labels would use.
- **A format per beer.** It breaks the price grid, which is per format.
- **Label items for every beer up front.** Production had at least 128 beers with an
  active can SKU (read 2026-12-16). Materials and the purchase order pick would fill
  with labels nobody orders.
- **Ordering from Planning, per vendor.** One PO would cover every open run, with no
  date and at placeholder quantities. Planning shows label rows and never drafts them.
- **Sharing `draft_purchase_order_from_requirements`.** It reads totals per material,
  skips late lines and sets no expected date. Sharing it would take three flags.

## Rules that hold

**Lead time.** SQL `public.add_business_days` owns the rule, and
`lib/mgr/business-days.ts` is its twin. Both are tested on
`tests/business-day-cases.ts`, because v1 kept two copies of one demand rule and they
drifted. A weekend start counts forward from Monday and back from Friday, so a buy-by
plus the lead time never lands after the need. Observed lead times stay in calendar days.

**Prices.** PO line and material prices are `numeric` cents with at most four decimals,
because a label can cost 8.25 cents. Contract prices stay whole cents.

**Label items**
- A label is a `packaging` material that `brands.label_material_id` names. A beer gets
  one on its first can run while a label vendor is set, or from **Track labels**. It
  stays after the run and after the vendor is cleared.
- Its stored name is display only. Orders print the brand's current name.
- A new label price or vendor moves only the items still at the old value. An item
  changed by hand keeps its own.
- Clearing the vendor unassigns those items and keeps their prices and stock. Setting a
  vendor again assigns the items that have none. The vendor cannot be changed or cleared
  while any draft holds a label.
- With a label vendor set, late packaging refuses cans of a beer that has no label item.
  Press **Track labels** first.

**What a run needs**
- `sku_packaging_materials` is the one view of what a SKU consumes: its `format_bom`
  rows plus one label per can. Labels go through the same math as other materials.
- Repack and the format editor stay on `format_bom`. Breaking a case must not use or
  return labels.
- A can format with no `units_per_case` makes the count unknown, never zero. Every later
  date of that beer is unknown too.
- On the packaging screens only the Labels list says a label is short. The run list, the
  schedule sheet and the close form do not.

**What a date still needs** (`label_needs`)
- Stock covers the earliest date first, then sent orders due by that date. A draft never
  counts as supply. A late or undated delivery warns and does not cover the date.
- Unused supply carries forward. A shortage stays on its own date. If Dec 23 needs 480
  and Dec 30 needs 336, a delivery of 400 expected Dec 30 leaves 480 to order for Dec 23
  and none for Dec 30.

**Drafts** (`draft_label_order`)
- A draft belongs to a date through its expected date, not a link. Moving a run leaves
  its draft on the old date.
- The quantity break is decided when the draft is made. A draft edited across the break
  is not re-priced. A note says so, and the prices are changed by hand.
- A label bought in packs is refused, not converted.

**Cost.** A label costs its last receipt, else its typed price. It counts toward a can
lot only when the run recorded labels used. Without these two rules a label never
received with a price would leave the lot with no cost.

**The email.** A PO whose lines are all labels reads as a "Label Order Request" and
counts individual labels. Any other PO reads as a "Purchase Order". MGR cannot tell that
mail was sent, so **How it went out** stays.

### Labels list wording

One row for each canning date, above Upcoming. The first state that matches wins.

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

- A later delivery adds " · PO-0004 due Wed, Dec 30", or " · PO-0004 delivery unknown"
  when it has no date.
- An unknown count adds " · Bird #3: cans per case not set", and gives the date a row
  even when nothing else is to order.
- A brewer sees no button and no PO link. A row with labels still to order ends
  " · an admin or warehouse member orders labels".

## Phase 4: keep or discard at run close (not merged)

Commit `41f7b3eb9` (2026-12-17) on `origin/feat/label-leftovers` holds the code, two
migrations and `tests/label-leftovers.test.ts`. It has no pull request, and it predates
late packaging. An ordinary close and late packaging now share
`private.packaging_close_plan` and `private.finish_packaging_run`
(`20261223044152_record_late_packaging.sql`), so the label rules go there and apply to
both. The branch patches `close_packaging_run` and `get_packaging_close_plan` instead, and
its migrations need later timestamps.

The branch differs from the rules below. They were compared on 2026-12-26, and the owner
has not chosen yet. **Recommended: the branch's rules, with one change.** They stop a
discard that another run needs, and a late receipt settles only a run someone marked.
The change: when labels are short, ask about any sent order, whatever its expected date.
The branch skips an order expected after the run, so labels that arrived early would stay
on hand after being used. The branch's rules:

- **Discard** needs a second confirmation when another open run of the beer needs labels,
  or when that need is unknown.
- Only a sent or partly received order expected by the run's planned date asks for
  "Close without recording labels". It asks whenever labels on hand are fewer than the
  cans, not only when there are none.
- Receiving settles only a run closed with that switch on. The run freezes its can count
  and the orders it waited for, so an order sent later the same day cannot settle it.
- Labels thrown away never count as labels used on a run.
- Correcting a receipt reverses its label use and records it again.
- The receive page reads "RUN-0042 closed with 3,240 labels still to record. Receiving
  records 3,240 as used on that run."

### The label row

- The close plan marks each material `label: boolean`.
- The row has no quantity, location or bin to enter. Used is the cans packaged, read from
  the actual output through `sku_packaging_materials`, and never more than the labels on
  hand. Labels in several bins are drawn from the fullest bin first.
- The person picks **Keep the rest** or **Discard the rest**. "The rest" is every label
  of that beer still on hand after this run. Discard writes it as a loss. Keep leaves it
  on hand, which lowers that beer's next order.
- There is no default. A default of Discard would throw away a bulk purchase, and MGR has
  no reliable mark for a core beer: `brands.category` is free text.
- A label with no stock and no open order is left out of the close. One SQL function owns
  that rule for both the plan and the close. Planning still counts the label.
- With a sent, unreceived order and no stock, the row stays and names that order
  (`openLabelPo: { id, number } | null` on the close plan). It offers one switch, "Close
  without recording labels", off. The run then closes with no label actual.
- Close is not ready while a label row has no choice.

| On hand | Packaged | Choice | Used | Loss | Unused |
| --- | --- | --- | --- | --- | --- |
| 3,264 | 3,200 | discard | 3,200 | 64 | 0 |
| 3,264 | 3,200 | keep | 3,200 | 0 | 64 |
| 4,800 | 480 | keep | 480 | 0 | 4,320 |
| 3,000 | 3,264 | either | 3,000 | 0 | 0 |

Wording:

- Working: "4,800 on hand · 480 used · about 4,320 left".
- Cans outnumber labels: "Used 3,000, every label on hand. 264 cans have no label
  recorded."
- Help: "Keep if this beer will be canned again with the same label. Discard if it will
  not." The close page adds "Labels have no quantity to type: pick Keep or Discard."
- Still needed: "a Keep or Discard choice for Bird #3 labels", or "receive PO-0003, or
  close without recording Bird #3 labels".
- Unreceived order: "PO-0003 is not received", and under the switch "Receiving PO-0003
  later records these labels as used on this run." Admin and Warehouse get a link to the
  PO. A brewer gets none.
- **Add material source** does not offer a label.

Use `E.chips` with nothing chosen (`on = -1`), as Reason on a beer return starts, labelled
"Leftover Bird #3 labels", and `E.sw` for the switch. Add no radio-group component. Update the close section of the
staff guide and the packaging paragraph of `brewing-domain.md`.

### Receiving labels after their run closed

Without this, late labels would count as on hand, and a core beer's next order would come
to zero.

- `private.label_use_before_receipt(p_brewery, p_material)` returns `run_id` and `qty`.
  It covers the beer's can runs that closed on or after the `ordered_on` of the oldest
  sent or partly received PO holding that label. `qty` is the cans packaged minus the
  label consumption already linked to the run. Zero rows are left out.
- `receive_purchase_order` takes those runs oldest first, after it writes a label line's
  receipt. For each it writes a `consumption` movement from the receiving location and
  bin, linked through `packaging_run_consumptions`, until the receipt or the runs' need
  runs out.
- The closed run's lot cost does not change.
- The receive page shows the same rows: "RUN-0042 packaged 3,240 cans before these labels
  were received. Receiving records 3,240 as used on that run."
- Leftovers from such an order stay on hand. Receiving does not ask Keep or Discard.

Cases to test: an order of 3,264 sent, 3,240 cans packaged and closed without labels, then
3,264 received leaves 24 on hand and 3,240 used on the run. Receiving 3,000 first leaves
none on hand; the last 264 then add 240 used and leave 24. A run that closed before the
order was sent is not touched.

## Phase 5: the Today reminder (not built)

One new migration adds the reason `label_order_due`. It does not wait for Phase 4.

| Field | Labels still to order | Order sent, never received |
| --- | --- | --- |
| When | a `label_needs` row has `qty_to_order > 0` and `due` | a sent or partly received PO for the label vendor is expected today or earlier |
| `safe_label` | "Labels for Dec 23" | "Labels for Dec 23" |
| `detail` | "order by Dec 16" or "order was due Dec 16"; with a draft, "PO-0003 is drafted, not sent" | "PO-0003 sent, not received" |
| `href` | the draft PO, else `/packaging` | that PO |

- One row for each date. Its subject is `packaging_run`, the date's lowest-numbered run.
  `due_at` is the end of `order_by` in the brewery's time zone.
- Recipients are `admin` and `warehouse`. A brewer does not see it.
- A draft, a late delivery or a short order does not clear a remaining gap.
- Decide on purpose whether Slack sends it. The Slack scan reads
  `private.today_candidates`. A reason only Today and Work show goes in
  `public.get_late_work_items` (`20261224090400_today_late_work.sql`).

## Not in this plan: shipping

A vendor invoice adds shipping that is not known when the order is placed. Receiving has
no field for it, and the QuickBooks bill is built from item lines only, so a bill posts
short by the shipping. This applies to every vendor and needs its own plan: one shipping
amount typed at receiving and spread across the receipt's lines by value. Until then a
label's cost in MGR leaves shipping out.

## At launch, after Phase 4 lands

Owner steps on Production:

1. Settings: pick the label vendor and type the label price per 1,000.
2. For each core beer with labels on the shelf: press **Track labels** on its page in
   Catalog, then enter one opening estimate with the material count. A beer already on the
   packaging schedule has its label item.
3. Vendors: confirm each vendor's lead time still reads right as business days.
