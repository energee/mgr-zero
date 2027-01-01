# MGR — Slice 1 Design: Core + Orders

Approved by Ted 2026-08-30. The code for all ten slices below has shipped.
This document records product intent and decisions. Whether a table or command
exists is read from `supabase/migrations` and `lib/commands/registry.ts`.

## Product context

MGR is a multi-brewery SaaS for brewery operations. Work was split into ten slices.

| # | Slice | What it covers, and decisions that still hold |
|---|-------|----------|
| 1 | **Core + Orders** | Tenancy, roles, catalog, finished-goods ledger, wholesale portal, staff orders, taproom transfers, invoicing, QuickBooks. Sections 1–5 below |
| 2 | Raw materials | Vendors, POs, receiving, lots, and a materials ledger like the finished-goods one. Packaging materials are ordinary materials. Shortfall = required − on hand − open POs, so returned leftovers suppress a reorder. Hop and malt contracts are committed quantities drawn down over time. Only counted quantities post at receiving; over and short are recorded |
| 3 | Recipes | Recipe versions, scaling, costing |
| 4 | Batches + cellar | Schedule, vessels (barrels are vessels too), readings, transfers. A transfer to an empty vessel opens its occupancy in the same transaction and closes the source only when it is fully emptied. No vessel status is stored. Phone forms must tolerate brewery-floor wifi |
| 5 | Packaging | Runs, lot codes, yields, losses. The bill of materials belongs to the format. Closing a run records actual use, loss and leftovers. A keg names its container source: `owned_fleet` (keg ledger), `per_fill_rental` (cost per fill, billed by the vendor) or `one_way_material` (consumed like cans) |
| 6 | Compliance | The TTB Brewer's Report of Operations and destination-state totals are computed from the movement ledger. COLA, formula and state brand registrations are tracked. State excise calculation and state forms are outside v1 (audit D1). The CBMA reduced-rate table was never built |
| 7 | POS | Square sales give *expected* consumption only. A keg kicked empty and the taproom count move stock (schema design §16.15). An item needs an exact mapping before its sales count |
| 8 | Planning | Order demand against the brew and packaging schedule, feeding material shortfalls and draft POs |
| 9 | Keg fleet | An owned-keg event ledger. Balances derive from events. Shipping posts `shipped`; full-beer returns post `returned` only up to the customer's holding for that pool and size, without reducing the beer credit (#815, #2749). The deposit refund and the Returned event are separate records (owner, 2026-09-26, #577). The refund posts both only when the empties arrive with it. A recovered shell previously marked Lost that is missing from the receiving bin's count uses Found, without changing customer Lost history or clearing a deposit mismatch |
| 10 | Deliveries | Self-distribution routes and a truck load list that is derived, never stored. `confirm_delivery` closes an existing shipment's stop; it never ships again |

"Audit" is `2026-09-27-v1-completeness-audit.md`, which holds the v1 scope rulings.

### Compliance research that shaped the ledger

- Wholesale into another state needs a supplier registration there. In most
  states the distributor remits excise. Ohio and Wisconsin make the out-of-state
  brewery register and remit on volume shipped in.
- Only about 11 states and DC allow interstate direct-to-consumer (DTC) beer
  shipping (2026). Each has its own license, a yearly volume cap per customer, and
  periodic shipment reports. PA needs more than a manufacturing license to ship.
- So every removal records channel, destination and barrels in an immutable
  ledger, and reports are computed from it. DTC has a channel but no v1 flow. A
  customer's yearly DTC volume would be a query, not new schema.

## Stack

Next.js (App Router), Supabase (Postgres, RLS, Auth) and Vercel. Rejected:
tenancy in the app layer (Neon/Drizzle), and a separate API backend. A
compliance-grade multi-tenant ledger needs isolation enforced by the database.

### AI-first architecture

Every domain operation is one typed command. The web UI, Ask MGR and outside
agents all call it, so AI cannot become a second implementation. The AI acts as
the signed-in user under the same roles and RLS. It only proposes writes; a
person confirms each one. There is no auto-commit. Owners:
`.agents/ARCHITECTURE.md` rule 1 and `2026-09-07-mgr-ai-chat-design.md`.
Voice is a possible later transport over the same loop. Nothing is built for it.

### Engineering principles

- YAGNI. Add an extension point only for a named future consumer.
- One command per operation, always. UI may repeat until the rule of three.
- shadcn/ui primitives, then small composed components, then feature views.
- Cohesion and intuitiveness outrank reuse when they conflict.
- **Consistency beats local perfection.** Solve a problem the same way
  everywhere, even when a local design is better. A new pattern must replace the
  old one *everywhere*, or it does not come in.

### Performance budget

- Server Components by default. The server is the source of truth. TanStack Query
  caches a few reads (#381).
- Every list is paginated and indexed in the migration that adds it.
- No full-page spinners. A save waits for the server; the optimistic updates first planned were never built.
  No route loading skeletons (owner, #381).
- Row links to a record page do not prefetch (owner, 2026-10-29, #1606).
- Speed limits are in `docs/plans/hosted-latency.md` (owner, 2026-10-28). They replace the first targets of
  300 ms for a page and 100 ms for a save. Regressions are bugs, not backlog items.
- Common tasks take ≤2 interactions. "Counting taps" in the UI layout plan says where
  that promise applies.

### Deployment modes

Both modes run the same code and schema.

- **SaaS:** one Supabase project, many breweries, RLS isolation.
- **Dedicated:** a customer's own Supabase project with one `breweries` row.
  `MGR_DEDICATED=1` refuses brewery creation (`docs/operations/hosted-config.md`).

Keep `brewery_id` and RLS in both modes, with no "only one tenant" shortcuts and
identical migrations. Moving a brewery between modes is then a row move.

## 1. Tenancy, auth, roles

`.agents/ARCHITECTURE.md` rule 3 owns tenant isolation. Decisions behind it:

- JWT claims carry no tenant. Access comes from membership tables, so one email
  can be staff at one brewery and a buyer at another.
- Roles are permission bundles, not job titles: `admin`, `sales`, `warehouse`,
  `brewer`, `taproom`. A member can hold several (schema design §2).
- There is no driver role. A driver has `warehouse`, and can act only on routes
  where they are the named driver. An admin can act on any route.
- Admin invites staff by role. Sales invites buyers to a customer account.

## 2. Product catalog

The schema design owns the tables. `bbl_per_unit` is exact because every ledger
row converts to barrels for tax. A keg deposit is its own line type, never part
of the SKU price. The original price lists became sale channel × price group ×
format (`2026-09-07-mgr-pricing-grid-naming.md`).

## 3. FG inventory — movement ledger

- Inventory is the sum of an append-only ledger, never a quantity column. A
  correction is a new entry (`.agents/ARCHITECTURE.md` rule 2).
- `bbl` is stored when the movement is written, so later catalog edits cannot
  change history.
- On-hand is a view. Materialize it only if it measurably slows.
- A transfer to a taproom moves stock. It is not the taxpaid removal. The removal
  is recorded when our own keg is closed at Empty, or when a taproom count shows
  the beer is gone.
- A count is a durable record even when nothing changed, because movements alone
  cannot prove that a count happened.

## 4. Orders & invoicing

- PA allows self-distribution, so bars and retailers are direct customers.
- The destination state on a removal comes from the order's ship-to.
- Every order names the location it ships from. Staff choose it. Portal orders
  use the location an admin set. Nothing assumes a location called "Warehouse".
- Status is `draft → submitted → confirmed → picked → shipped`, or `cancelled`.
  Buyers act up to `submitted`. "Invoiced" and "paid" are derived from invoices,
  never order statuses.
- Picking can start any time after confirm, because the allocation already holds
  the beer. Lowering or cancelling a picked order flags the staged beer for
  restocking. Adding or raising a line returns it to `confirmed` (#811).
- **Short shipping closes the order.** A shortage needs a reason. The remainder is
  cancelled, only shipped quantities are billed, and there is no backorder state.
- Availability at confirm warns and never blocks. Breweries oversell on purpose
  against planned production.
- Shipping writes the shipment, removals, allocations, order state and any
  invoice in one transaction, so stock and orders cannot drift apart.
- Invoice timing is an explicit choice stored on the shipment: `now` or
  `on_delivery`. Never infer it from a blank carrier or a later route. For
  refusals see `2026-09-27-failed-delivery-design.md`.
- A return with credit is a negative-line invoice plus `return_in` movements.
- No barcode scanning or wave picking.

## 4b. Allocation & taproom demand

- Available to promise (ATP) = on hand − open allocations − our own kegs on tap.
  Confirming allocates, shipping fulfils, cancelling releases.
- ATP may go negative, visibly. A shortfall view shows who competes for the beer.
  No priority is stored. Staff resolve it by releasing or adjusting.
- Replenishment compares taproom stock with its par and suggests quantities.
  Staff choose the source and destination before anything is created.
- A standing taproom allocation protects taproom supply from wholesale overselling.

## 5. QBO boundary

QuickBooks is the book of record for money. MGR is the record for inventory and
orders. Invoices go out; payment status comes back.

- Payment status returns through a manual sync. The original webhooks and daily
  poll are outside v1 (audit D5).
- Each brewery links its own company. The exact outbound payload is saved before
  the POST and retried with the same request ID.
- An unmapped customer blocks the push. Beer lines share one Beer Sales item per
  company, not one item per SKU (`docs/plans/qbo-beer-sales.md`).
- MGR never creates QuickBooks customers or items. Creating a customer on first
  push was designed and then dropped (2026-12-25,
  `2026-10-11-qbo-customer-reconciliation-design.md`).
- A payment sets `invoices.paid_at`. The order does not change. Payments received
  outside QuickBooks: `docs/plans/invoice-local-payments.md`.
