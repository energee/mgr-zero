# MGR — Locations, bins, and internal stock transfers

Date: 2026-09-06
Status: shipped, all three phases. The `taproom_pars` re-key on bin is not built.
Migrations, commands and tests cite the decision numbers below, so keep them.
Reverses decision #6 of `2026-08-31-mgr-schema-design.md` ("materials have no
locations") and amends its §16.6 (bins).

## What "where" means

Before this, only finished goods knew where they were. "36 kegs here, 40 in
storage" could not be recorded. All three ledgers (`inventory_movements`,
`material_movements`, `keg_events`) now name a location and a bin.

| Level | Grain | Moving between them |
| --- | --- | --- |
| **Location** | a building | a `stock_transfer`; may become a route stop |
| **Bin** | a shelf, rack, corner within one building | a relabel; never a delivery |

Ted's rule: *"if a transfer between 2 bins happens in one location, it would not
require a delivery."*

## Decision 1 — `bins`, and the invariant that keeps them honest

- Offsite storage is a location, not a flag, because you drive to it. That is why
  `location_kind` gained `'storage'`. Since `20260913140000_location_multi_use.sql`
  a location holds a set of uses (`locations.uses`), not one kind. Ask
  `'taproom' = any(uses)`.
- **A ledger row's bin must belong to that row's location.** Every ledger enforces
  it with the composite key `(bin_id, location_id, brewery_id) references bins`,
  not with application code.
- `create_location` seeds `Walk-in`, `Cold` and `Dry` in the same transaction. They
  are ordinary bins: rename or delete them. No row is a "default".
- `delete_bin` refuses four things:
  - the last bin of a location. It checks under a row lock on the location, so two
    concurrent deletes cannot empty it;
  - a bin that ever recorded stock, even at net zero. The ledgers are append-only
    and still reference the bin. Rename it instead;
  - a bin a POS menu uses. The menu would cascade away with it (#421);
  - the location's taproom bin, while the location is a taproom. Admin picks
    another taproom bin first.
- A new or renamed bin may not match another at the location by case or outer
  spaces (#1265). The RPC checks this. There is no unique index on `lower(name)`,
  because older `Dry`/`dry` pairs must survive.
- `bins` has no `kind`, capacity, dimensions or pick order. A bin is a name for a
  place. Add more when something reads it: an enum is easy to add and painful to
  rename.

## Decision 2 — location on all three ledgers

- `location_id` and `bin_id` are `NOT NULL` on all three. A nullable location would
  mean "somewhere", and every on-hand query would need a null branch.
- `keg_events.location_id` is the location a `shipped` keg left from, and the one a
  `returned` keg came back into.
- On-hand indexes end in `bin_id`, so per-bin on-hand is an index prefix (§16.6).
- Bin-grain views (`bin_on_hand`, `material_bin_on_hand`, `keg_bin_totals`) sit
  beside the older views, whose grain did not change.
- `record_movement` requires a bin. There is no default at the boundary.
- An order shipment or credit return that names no source falls back to
  `private.first_bin(location)`: untracked stock in the alphabetically first bin,
  `Cold` for a fresh location. It orders by name because the seeded trio shares one
  `created_at`.

## Decision 3 — `stock_transfers`, not a third order kind

Kegs and materials must ride a driver's route like finished goods. Internal moves
get their own document, `stock_transfers` with `stock_transfer_lines`.

**Rejected: a third `order_kind` with material and keg order lines.** An order is a
priced customer document. Pricing, invoicing, allocation, ATP and TTB volume all
assume a line resolves to a SKU. Malt has no price list and an empty keg has no ATP.

- `orders.kind = 'taproom_transfer'` stays as the order-driven finished-goods path to
  a taproom. `movement_type` `'location_transfer'` keeps the two sources apart in the
  ledger.
- `check (to_location_id <> from_location_id)` makes every transfer cross-location.
- A line names exactly one of SKU, material or keg pool.
- Line bins must match the header's locations. A trigger
  (`private.stock_transfer_line_bins`) enforces it, because the locations are on the
  header.
- Creating a transfer submits it. There is no draft step
  (`20261020233000_stock_transfer_no_draft.sql`); the enum's `draft` value is unused.
- A pick posts nothing and reserves nothing. `receive_stock_transfer` posts both
  halves, negative at the source and positive at the destination, in one RPC.
- An unreceived transfer can be cancelled with a reason, unless it is an open route
  stop. A received one cannot be undone: send the stock back with a new transfer.
- **A transfer is volume-neutral and never a TTB removal.** Stock changes place, not
  ownership, and the paired rows net to zero bbl.
- `keg_events.qty` is always positive and its `reason` carries the direction.
  Material sign is checked against its type. That is why both have separate out and
  in values.

## Decision 4 — deliveries carry either kind of document

A stop is a customer shipment or a stock transfer, and one route can mix them.
`check (num_nonnulls(shipment_id, stock_transfer_id) = 1)` replaces the old
`not null` on `shipment_id`, so every delivery still points at exactly one document.

## Decision 5 — bin moves are not transfers

`move_stock_bin` writes the paired ledger rows with one `location_id` and two bins.
It has no document, number, status or route. It refuses bins in different locations,
and `create_stock_transfer` refuses the same location, so neither can stand in for
the other.

## Open

- **`taproom_pars` re-key on bin (§16.6) is deferred.** Pars stay on
  `(location_id, sku_id)`. It belongs with pars work: `set_taproom_par` takes a bin,
  `taproom_replenishment` joins through it, and the replenishment page picks one.
- **Another brewery's empties held in your building** have no clean home. A `leased`
  pool with that brewery as the vendor works but reads oddly, since nothing is leased
  to you.
- One-way kegs stay off the keg fleet. A returnable keg is an asset with a deposit
  liability; a one-way keg is COGS and is counted as a material.
