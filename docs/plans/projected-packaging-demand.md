# Projected packaging material demand on Planning (#869)

Status: Phases A (orders) and B (batches) approved by the owner on 2026-10-16
and shipped in `20261017143500_projected_packaging_demand.sql`. How it reads on
screen: `content/docs/staff-guide.mdx` (Planning).

## Why

Open packaging runs were the only packaging demand source on Planning. Orders
and planned batches could leave long-lead labels invisible until their runs were
scheduled. Projection adds those quantities without creating packaging runs,
reservations or stock.

## Approved decisions

- **D1. Package split.** `skus.batch_share` is the optional fraction of a batch's
  planned volume normally packaged into that SKU, from 0.0001 to 1. All shares of
  one brand, inactive SKUs included, total at most 1 and need not reach 1. Only
  active SKUs with a share project batch units. A trigger that locks the brand
  row enforces the total, even for writes outside the command.
- **D2. Expected packaging date.** A batch projection's demand date is
  `coalesce(brewed_on, planned_on) + breweries.days_to_package` (default 14, 1 to 120).
- **D3. Replacement, not addition.** Batch units are
  `floor(round(planned_bbl * batch_share / bbl_per_unit, 3))`. Rounding first
  keeps a 10 bbl batch at 60 sixtels rather than 59 when each is stored as
  0.16666667 bbl. Closed and cancelled batches never project.
  Any non-cancelled packaging run on the batch, directly
  or through its source tank, removes the **whole** batch projection, even a
  partial run. A closed run keeps suppressing it. Cancelling the last linked run
  restores it.
- **D3, orders.** A SKU's order shortfall is the smaller of its negative ATP and
  its open order allocations, less open run units and projected batch units.
  Finished goods and planned supply therefore remove demand instead of adding a
  second copy. Taproom standing allocations hold stock ahead of orders but never
  project alone: on hand 100, standing 50, orders 80 projects 30; on hand 0,
  standing 50, orders 10 projects 10, not 60.
- **D4. One row per material.** `required` includes firm and projected demand, and
  `projected` is the projected part. The row's needed-by is the first demand date
  whose running requirement exceeds on hand plus on order. Undated ingredients
  pending use supply first; a fully covered material keeps its first demand date.
  Both firm and projected demand draft identically to a purchase order. A
  material with no supplier, or past its buy-by date, cannot be drafted.
  A beer's label is the exception: it is ordered from scheduled runs only
  (`docs/plans/label-orders.md`).
- **D5. Order demand date** is the earliest requested ship date among the SKU's open
  order allocations, or today when none has a date.

## Rules that hold

- `projected_batch_packaging_units` owns the batch formula once. Material demand
  and order netting both read it. Its "packaged" test
  is repeated for releases in `private.batch_packaged`, `private.release_state`
  and the view `release_batch_skus`, so change all four together.
- `order_packaging_shortfall_rows()` is security definer because Brewers read
  Planning but not orders. It returns only brewery, SKU, quantity and date, and
  filters on the caller's staff breweries. Never add a customer, price, order or
  note to it.

## Known gap (approved)

An unlinked run with no source tank names no batch, so it replaces no batch
projection. Picking its source tank links it. Subtracting by matching SKU was
rejected as a guess.
