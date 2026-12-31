# Program 12 — taproom counts, variance and tap board

Status: shipped. Code: `lib/commands/taproom.ts` and `app/(app)/taproom/`.
Design reasons are in schema design §16.8 and §16.13–16.16. The taproom role is in
`../specs/2026-09-08-mgr-taproom-role-rls.md`. Printing, count correction, batch
completion and loss review are in
`../specs/2026-09-09-program12-completion-and-count-correction.md`. That spec replaced
the caller-supplied completion loss first sketched here.

## Weekly count

- The count is the inventory source. Point-of-sale data only gives the expected figure
  and never posts. On the tap board, closing our own keg at Empty posts
  one depletion, and tapping one can move a keg into the taproom bin (schema design §16.15).
- A count that matches stock still saves its header and every line. It writes no
  movement, and needs no Taproom channel or POS connection.
- `get_taproom_count({ countId })` returns the saved count, its prior count, every
  observation and the frozen BBL of each linked movement.
- `get_taproom_count_snapshot({ locationId })` returns every current movement bucket whose recorded stock is not zero, in the taproom bin or, when none is named, at the location, with safe bin/SKU labels, today's brewery-local date, prior count identity, and a revision binding relevant movement IDs and prior count. SQL aggregation reads beyond API row limits. No raw lots or printed lot codes are exposed.
- `record_taproom_count` is open to Admin, Warehouse and Taproom. Quantities are whole
  packaged units remaining. A partly full keg counts as one until it is gone. Fill chips
  never enter the ledger.
- `qty_before` is current ledger stock, not POS expected consumption.
- A null lot means untracked stock. It never means first-in-first-out or a total across lots.
- Each shortage posts against exactly its own bin, SKU and lot. **Sold** (the default)
  posts `depletion` on the Taproom channel with its tax frozen and no destination state.
  **Destroyed** posts `destruction` with no channel, tax or destination.
- The Taproom channel is found by `sale_channels.system_code = 'taproom'`, never by its
  editable name.
- The whole count is refused, with nothing saved, when a bucket is missing, extra or
  repeated, a quantity is over stock or not whole, the snapshot is stale, the location was
  already counted that day, or the date is not today in the brewery's time zone.
- Order of work: check the role, claim or replay the request, lock the location's count,
  lock the brewery's inventory ledger, then validate and write. A replay returns before
  the stale and same-day checks.
- A generic adjustment never corrects a count.

## Pours

- A pour is a row in `formats` with a name, ounces and a price group. Every beer on the
  group shares it. There is no second table for pours and no fixed keg ratio (§16.2; the
  price group replaced the brand on 2026-09-27, #612).
- Pour names are unique per price group. Package names are unique per brewery.
- A pour cannot be a SKU, a component or a bill-of-materials parent.
- Admin and Sales edit pours on the price group. Taproom only reads them.

## Variance

- Variance is expected consumption minus actual consumption, per brand. It is reported and
  never posted. The full rules are in schema design §16.15.
- Actual consumption comes from the count's own movements, not from adding up remaining stock.
- The window is 4 or 12 weeks and holds only whole periods between two counts. The first
  count has no period.
- Without POS data the report is empty. Counts still post.

## Tap board

- Why a swap is one RPC, and how a second swap is refused: schema design §16.13. A
  successful exact replay returns before that check.
- An own keg is `{ skuId }`. A guest keg is `{ label, nominalBbl }`. A swap with no incoming
  keg repeats the outgoing own SKU. A guest swap must name the keg.
- Opening fill is 0.25, 0.5, 0.6 or 1. Closing fill is 0, 0.25, 0.5, 0.75 or 1.
- The server decides `not_in_inventory`.
- `list_tap_history` returns the latest 50 closed intervals.

## Reversing a hand-entered movement

- `reverse_inventory_movement` (Admin, Warehouse) adds the exact opposite quantity with
  `compensates_id`. The original row is unchanged and can be reversed once.
- It covers only entries no document owns: `adjustment`, `loss`, and since 2026-12-24
  `depletion`, `destruction`, `sample` and `festival_removal`.
- A shipment's `sale_removal` goes back through **Return and credit**.
- Tax reports include the original and the reversal as signed amounts.
