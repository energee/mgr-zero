# MGR — Sending purchase orders, vendor lead times, and contract drawdown

Date: 2026-09-07
Status: Shipped, except MGR sending the email itself and reading replies (§1). Owner in code: `lib/commands/purchasing.ts`.
Migrations and code cite §1 to §5 by number. Keep the numbering.

## 1. Sending: one transition, and transport is a property

- `draft → sent` is one transition however the order left the building. `sent_via` records how: `mailto` (a person sent it from their own mail program) or `external` (phoned, faxed or a vendor portal). Do not fork `po_status` by transport. Receiving is the same in every case, and every later query would multiply.
- Both values are a person's word. A `mailto:` link returns no delivery signal. Screens say "Marked sent", never "Delivered": a buyer would believe it for the whole lead time.
- A draft, sent or partly received order offers **Email**, a prefilled `mailto:` link (`lib/mgr/po-email.ts`). Marking an order sent emails nothing, so the link stays.

### Not built: `direct`, where MGR sends the email

If it is built:

- Only `direct` earns delivery wording, such as "Delivered to orders@malt-supplier.example · 9/7 2:14pm".
- It is a separate command, `transmit_purchase_order`, with External / copper risk like `push_invoice_to_qbo`. Persist the exact rendered payload and a stable request ID before the POST. Reconcile by that ID before any retry. An uncertain response must never put two orders at the vendor.
- **Default sender:** `From: po@<mgr domain>`, the brewery as display name, and `Reply-To` the brewery's own address. It works on the day a brewery signs up. The cost is that some mail clients show "via", and that MGR owns deliverability for every tenant at once. The brewery's reply address has no typed column yet.
- **Upgrade, never required:** the brewery's own verified domain, through DKIM and SPF records it adds. A half-configured or failing domain falls back to the default sender. It never blocks an order from going out.
- Sending needs SPF, DKIM and DMARC records. It needs no MX record.
- Delivery state comes back by webhook: accepted, then delivered or bounced. A bounce must surface as work, because a silent one costs a full lead time. Opens are not modelled: image blocking makes them unreliable.
- Provider assumed **Resend**, not confirmed for purchase orders. Resend already sends buyer order confirmations (`lib/email/transport.ts`).

Deferred after that: vendor replies landing on the order (an MX record and a threaded reply address), which would give a true `acknowledged_on`. It needs inbound parsing, spam filtering and a threading scheme.

## 2. Receiving: two different deltas

| Delta | Question | Where |
| --- | --- | --- |
| Per-receipt variance | "The box said 4, I counted 3" | `receipt_lines.variance` |
| Open balance | "PO-0141 still owes 1 Citra box" | `po_open_balances` view |

- `po_open_balances` is the only place the open balance is worked out. Order status, material on order and contract drawdown read it. It is a view because a stored number would need a second trigger to stay right.
- There is no `receiving` status. `sent` already means awaiting receipt.
- An order with no lines keeps its status. `bool_and` over no rows is NULL, and must not read as partially received.

## 3. Lead time belongs to the vendor

**Decision (Ted, 2026-09-07): lead time is per vendor, not per material**, even where vendors of similar products share one. Lead time is a property of the vendor's warehouse, carrier and queue. Every observed date is keyed by the order's vendor, so the typed number and the measured one can be compared.

- The typed `vendors.lead_time_days` counts business days (`docs/plans/label-orders.md`). Planning dates a buy-by from it.
- The observed average counts calendar days from `ordered_on` to `received_on`. It is shown beside the typed number and never replaces it.

**Which vendor a shortage goes to:** the vendor of the active contract that ends soonest with at least one purchase unit still available, else `materials.default_vendor_id`, else none, and the row cannot be drafted. So a material Planning should draft needs a default vendor. "The vendor with the shortest lead time" is not an option: nothing records every vendor that sells a material.

**`vendor_lead_times` is a view. Never store the average**, because a correcting receipt must change it.

- The last receipt stops the clock: that is what the vendor promised. The view also returns the first receipt's average, because a partial arrival can unblock production.
- Lateness against `expected_on` shows which vendors' promises to stop believing.
- It covers each vendor's last 10 received orders, never all time. Hop lead times stretch at harvest and a long average hides it. Always show how many orders it rests on.
- It is split by `sent_via`. An order marked sent three days late makes the vendor look fast, so `external` sends are weaker evidence. An order with a receipt dated before it was marked sent is left out.

## 4. Contracts are not orders

**Correction (Ted, 2026-09-07):** a hop contract is a forward commitment for a crop year. Orders are placed against it through the year.

- **A contract never gates ordering.** Going past it is legal.
- One order may mix contracted and spot lines for the same material.
- A Planning draft uses that vendor's active contracts, soonest to end first, each at its own price and only for the whole purchase units it still covers. The rest is a line with no contract. Pricing 200 lb at the contract rate when 38 lb remain is wrong money.
- `contract_balances` gives four numbers: 400 committed · 262 received · 100 on order · 38 available. The buyer decides on *available*. Accounting reconciles on *received*.
- An unreceived release lowers *available*, because commitment already spent cannot be released twice. It never raises on hand, because stock that has not arrived cannot be brewed with.

## 5. Drafting from requirements

- One purchase order has one vendor and one `expected_on`. So a draft makes one order per vendor, and a split delivery date means a second order.
- The sequence matters. Sum each material across every source of demand, subtract on hand and open orders, and only then resolve the vendor, group, and round up to whole purchase units. Resolving first would give two half-orders whenever a contract expires mid-horizon.
- Open orders count as supply, or the same gap is ordered twice. Drafts do not count.
- The buy-by date belongs to the vendor, not to the shortage. One run can need cans that are still orderable and other packaging that is not. A material past its buy-by is left off the draft and named. The others are still drafted.
- Beer labels are never drafted from Planning. They are ordered per packaging date (`docs/plans/label-orders.md`).

## 6. Leftover material at run close

- Close records used, lost and unused quantities per source (`2026-09-27-packaging-actuals-design.md`). Used and lost leave stock. Unused is an observation and posts nothing: stock is not deducted until close, so there is nothing to return.
- **Never ask anyone to count labels** (Ted, 2026-09-07 and 2026-12-15). `docs/plans/label-orders.md` owns what happens to leftover labels. It replaced this spec's earlier rule to count full rolls.
- Repack owns `return_to_stock`, through `format_bom.on_break`. Do not add a second control for it.
- Rejected for now: a waste factor per material. It is a guess that goes wrong when the label stock changes. An applicator with a hardware counter would beat it, but that is a per-brewery integration.

## Open

- Vendor minimum order value and freight breaks are not modelled. Consolidation gives correct orders that a buyer may still edit by hand to clear a free-freight threshold. Worth a column when it bites.
