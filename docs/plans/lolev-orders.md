# Historical orders: customers, export, pickups, one-way kegs

Status: built (#907, 2026-10-15). The columns and constraints are in
`.agents/superpowers/specs/2026-08-31-mgr-schema-design.md`.

Customer orders come from a private spreadsheet export, because the legacy
application's order collection is not complete. This repository is public: keep
the workbooks, price files, customer roster, tenant mappings, prices, fee
amounts, deposits and lessor assignments in private operator files.

## Decisions (owner, 2026-10-15)

### Tasks 1, 2 and 3 — Customers: country and alias

- Import only customers with orders.
- Keep one customer per company, without spreadsheet country or color suffixes.
  Treat each distributor's regional blocks as one customer where appropriate.
- Each customer has one optional staff-only **alias**, like `brands.alias`, for a
  source that uses a different trading name.
- Every customer and ship-to has a **country**. A US one also has a state. Street,
  city and ZIP are optional until known, in the US too.

### Task 4 — Export destination

- International customers use the built-in `Export` channel
  (`tax_treatment = 'export'`). A ship-to outside the US on any other treatment
  is refused at ship.
- Export prices are set per format. Leave an unsupported format's price empty so
  it cannot be ordered.
- An export removal carries `dest_country` and no state.
  `private.destination_state_facts` leaves out that removal's invoice lines,
  returns and adjustments. Otherwise each would read as `Unassigned` and raise
  the compliance warning.

### Task 5 — Pickup orders

- A pickup order is never routed. It still names a destination, for TTB.
- It is always invoiced when it ships. Only a route delivery can write an
  on-delivery invoice, and a pickup never has one.

### Task 6 — One-way kegs

- The only one-way keg is the sixtel. It is a format of its own, priced in its
  own cells. A one-way keg is a SKU on a keg format with no `container_source`.
- Each one-way keg carries a non-refundable fee as its own invoice line. The fee
  is set per sale channel and frozen when the order line is added (#1873,
  2026-11-18). That replaced one brewery-wide fee: only export orders ship
  one-way kegs, and the taproom builds the fee into its price.
- An ordinary return never credits the fee. A refused delivery does, for the
  refused kegs.
- A returnable SKU keeps its keg pool. A customer using another pool needs the
  SKU for that pool.
- In history, export sixtels were one-way and domestic sixtels returnable.

### Task 7 — Historical orders

`record_historical_order` (admin) takes an order picked up before
`books_opened_on`. Shipping old orders through the live workflow would invent
inventory transactions.

- It writes a shipped pickup order, its shipment and an invoice at the given
  prices, paid on the pickup day so it never shows as owed or overdue.
- It writes no stock movement, allocation, deposit, fee line or keg event:
  those were settled outside MGR. A one-way keg line still records its channel's
  fee on the order line.
- The invoice is `not_synced`. It is never sent to QuickBooks and cannot be
  returned or credited.
- It sends no notification. v1 cancelled its old orders and sent one
  high-priority broadcast per order to every user.
- No filed report may cover the pickup day.

## Import rules (local runner, git-ignored)

- **One order per customer per pickup date.** Blocks for the same day merge, and
  lines of the same brand and format add up. A block with no pickup date takes
  its tab's can date.
- Where a source has regional blocks and a combined total, check that they agree
  and import only the total. `In House` and `Customer TOTALS` blocks are not orders.
- Read each block's columns by header name. Some tabs have no `price tier`
  column, which shifts the quantities left.
- Orders on or after `books_opened_on` are live. Create them submitted, not
  confirmed, so staff confirm them against available stock.
- A historical line uses the configured grid price for the customer's channel and
  the beer's tier. A line with no price cell is reported, not imported.
- Derive each request id from the customer and pickup day, so a rerun replays
  instead of duplicating.
- The runner writes unless it is given `--dry-run`. Run that first. The first design was
  the other way round, with `--apply` to write; the built script has no `--apply`.
- Fail closed: an unmapped customer or beer name stops the pass. So does a block
  with two pickup dates. Report an ambiguous date cell; never invent a date.
- Match a beer by name or alias, then by series number. The owner resolves
  misspellings, renamed brands and unmatched rows.
- Create a missing brand × format SKU with its approved keg pool. Never overwrite
  an existing SKU's pool. Check pools with the owner rather than take a legacy
  default.

## Open

- **Export classification.** Check each international customer's treatment against
  export paperwork before its first live export shipment.
