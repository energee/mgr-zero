# MGR — Schema design decisions

Date: 2026-08-31. Decided with Ted. The tables and their rules are in
`2026-08-31-mgr-schema-design.md`; what exists is read from `supabase/migrations`.
The baseline is no longer edited. A schema change is a new migration (`AGENTS.md` Authority).

Enums stay conservative: adding a value later is one line; a wrong one is forever.

## Decisions

| Area | Decision | Consequence for schema |
|---|---|---|
| Batches | A batch can split across vessels and blend with other batches | `batches` → `vessel_occupancies` → `transfers` carry volume; blends are traceable |
| FG lots | Packaging run = lot; one run draws from exactly one vessel occupancy — required to *start* a run, not to plan one (amended by `2026-09-05-mgr-packaging-source-planning.md`) | `packaging_runs.occupancy_id`; `lots` 1:1 with runs |
| Kegs | Counts per customer, not serials. Pools by ownership: owned / leased / pay-per-fill. One-way kegs are materials | `keg_pools`, `keg_events` append-only count ledger; deposits reference the pool |
| Readings | Manual entry only | `fermentation_readings`: batch, optional occupancy that must hold it. No devices table |
| Premises | One per brewery | The TTB registry number stays on `breweries` |
| Material lots | Per-material `lot_tracked` flag. A tracked material's movements must name a lot, except an opening balance; an untracked one's must not | Trigger-enforced `material_movements.lot_id` |
| Consumption | Actual lots at brew time where tracked | Brew-day use names the lot it drew |
| Tax | QuickBooks computes | No tax tables; invoices store QuickBooks totals after sync |
| Recipes | Immutable versions; scale from the original total and volume for packs and totals, otherwise from the rate per bbl | `recipes`, `recipe_versions`, `recipe_ingredients` |
| Pricing | No per-SKU or per-customer price in the grid, which replaced the original price lists (`2026-09-07-mgr-pricing-grid-naming.md`). A Square menu may override one beer's pour price | `channel_prices`, `pos_menu_lines.price_override_cents` |
| POS | Per-item sales lines from Square | `pos_connections`, `pos_sales`; unmapped items are flagged |
| Filings | Store the filed snapshot | `report_filings`; the ledger stays recomputable |
| Short-ship | The remainder is always cancelled | The order closes on ship; no backorder state |
| Vessels | Capacity, **no status column**: unmaintained state is worse than none | Occupancy derives from open `vessel_occupancies` |
| Deliveries | Both own-truck routes and carrier shipments | `routes` and `deliveries` for self-distribution; `shipments` for everything |

Conventions are in the design doc §0. One more: destructive DDL on a deployed table is guarded
(`if exists (select 1 from <table>) then raise`). A migration must refuse to drop data it did not
expect.

## Derived values: views for state, snapshots for inputs, storage for facts of record

Decided 2026-08-31 during the recipe-development design.

- **Current state derives in views** (on hand, ATP, occupancy, keg balances). Never store a value the
  database can recompute: stored copies drift.
- **Facts of record are stored.** A movement's `bbl`, an invoice total, a filed snapshot and an order
  line's price must say what was true at commit, not track later edits to their inputs.
- **Mutable inputs to immutable records are snapshotted at commit**, like a price onto an order line
  or extract potential onto `recipe_ingredients`. The output (OG, FG, ABV) is computed from them and
  never stored.
- **Row-local arithmetic lives in one registry-layer pure function, not SQL**, when only registered
  queries read it and the UI needs it live before commit. The recipe editor previews OG, FG and ABV as
  the grain bill is typed. A view earns its place only when SQL itself needs the value: joins, filters,
  RLS or ledger-scale aggregation. Two implementations of one formula drift apart.

## Revision 2 decisions (2026-09-02)

§16 of the design doc holds the shape and the reason for brands, formats, bins, channels, the
packaging BOM, tap events and POS reconciliation. The reasons below are not repeated there. Revision 2
came from drawing the QuickBooks and Square screens accurately, which exposed what was wrong in ours.

**Whole-keg depletion, fractional reporting.** A tapped keg does not become 124 pints of inventory:
nothing is created, the keg is consumed. `inventory_movements.qty` is `numeric(12,2)`, so a 1/124 pour
rounds to 0.01 and over-depletes a keg by 24%. The ledger stays exact and fractions belong in the
report. Neither does both alone.

**Tap lines are enrichment, never a dependency.** Nothing downstream validates them, Square has no
concept of them, and a bartender changes them for optics. As a bin they would be a stale foreign key.
As free text they are an honest note.

**Push, not pull, for tap events.** The command API already has `request_id` idempotency and rate
limiting, so a push is one new command. A pull needs a scheduler, credential storage and an adapter, to
poll for something that happens when a person changes a keg. A push can go silently stale. That
costs something since 2026-12-25: a keg nobody closed stays in stock, and a count that leaves fewer
kegs than are on tap is refused (§16.15).

**Detect drift, do not prevent it.** QuickBooks has no read-only invoice and no setting that makes
one. Re-pushing over an accountant's correction would be hostile, and needs their token anyway. The
columns and the read-side check are §16.11.

**A role in the enum is not a permission boundary.** `taproom` did not ship until its policies existed
(`2026-09-08-mgr-taproom-role-rls.md`).

**Chat is a projection, with a narrow service exception.** Provider credentials and Chat SDK state
cannot be exposed through tenant RLS, so they live in `chat_sdk` under a dedicated login. The service
role may maintain integration state. It may not create an MGR user session or run a domain command, so
Slack operational forms stay **Open in MGR**.

**Notification retries have three identities because they solve three problems.** Callback IDs dedupe
provider delivery. Semantic occurrence and destination keys dedupe projection work. The actor/request
ledger dedupes authenticated settings writes. Collapsing them would trust a provider callback as an MGR
actor, or make ordinary commands depend on provider state. Disconnect stops local delivery first.
Credential deletion may retry later, and serialization keeps that cleanup from deleting a newer
credential.

## Program labels

Comments in migrations, code and tests cite "Program N", a numbered part of the first backend build.
Programs 12 to 14 still have a file in `../plans/`. The other plans are in git history at `95a3db23c`.

| Program | Name |
|---|---|
| 0 | Harness |
| 1 | Ordering pilot |
| 2 | Locations, bins and stock transfers |
| 3 | Catalog identity (brands, formats, price tiers) |
| 4 | Sale channels. Task 2 is the commands that edit the channel list |
| 4b | Pricing grid and naming standard |
| 5 | Production and packaging |
| 6 | Purchasing |
| 7 | Taproom kegs (not the tap board) |
| 8 | Delivery routes |
| 9 | Compliance registry and filings |
| 10 | Explorer parity (tasks below) |
| 11 | Provisioning, invites and import |
| 12 | Taproom counts, variance and tap board |
| 13 | QuickBooks: invoices out, payments back |
| 14 | Square point of sale, menus and mappings |
| 15 | Composer preview and offline outbox |
| 16 | Chat settings and Slack actions |

Program 10 tasks that code cites: 2 Beer, Work and More landings; 3 `search_entities`; 4 Me, Settings and
`update_brewery`; 5 team role change and revoke; 6 first-run checklist; 8 invoice questions.

## Invoice payments recorded in MGR (2026-10-22, #1045)

Owner decision. It reverses the design doc's open choice 5. An invoice QuickBooks never received had a
null balance, so it could never read Paid or Overdue. A null QuickBooks balance is still never read as
zero, as paid, or as an inferred amount owed.

`docs/plans/invoice-local-payments.md` owns the rules: which invoices the ledger owns, voids as reversal
rows, why `paid_at` is stored although it could be derived, and why a push of an invoice with local
payments is refused.
