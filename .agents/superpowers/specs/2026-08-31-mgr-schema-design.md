# MGR — Schema design

Date: 2026-08-31.
Status: §1–§15 approved 2026-08-31 and shipped in `supabase/migrations/00001_baseline.sql`.
§16 (revision 2, designed 2026-09-02) shipped there and in later migrations, except where a
subsection says **Not built**.

**Read structure from code.** Columns, enums, views and grants are in `supabase/migrations` and
`lib/supabase/database.generated.ts`. Commands are in `lib/commands/registry.ts`. Tables by
domain are in `.agents/codemaps/data.md`. This document keeps what those do not show: the
reason for a shape, and the rules a column list hides. The original decision table is
`2026-08-31-mgr-schema-decisions.md`. Units, loss and tax rules are `brewing-domain.md`.

A **SCHEMA-GATE** marks work no command may do until its schema decision is made.

## 0. Conventions

RLS, grants, the `security definer` RPC rule and the policy helpers are owned by
`.agents/ARCHITECTURE.md`, iron rules 2–5. The policy templates first drafted here
(`P-staff`, `P-ledger`, `P-customer`, `P-admin`) are superseded: application roles hold no
table DML, and staff reads name their roles.

- **Composite tenant FKs.** Every tenant table has `unique (id, brewery_id)`. Every reference
  is `foreign key (x_id, brewery_id) references x (id, brewery_id)`. A row that points at
  another brewery is structurally impossible. Wider keys use the same trick: an order's ship-to
  is pinned to its customer, a movement's lot to its material, a ledger row's bin to its location.
- **Ledgers are append-only:** `inventory_movements`, `material_movements`, `keg_events`, `transfers` and
  `volume_adjustments`. A declared compensating command corrects an entry with a new row.
  There is no generic Undo. Domain rows point *at* their ledger row (`movement_id unique`),
  never the reverse, so a ledger row is never edited to attach context. A compound write has its
  own compensation (shipment → return and credit memo).
- **Immutable definitions.** `recipe_versions` and `recipe_ingredients` never change. A change is
  a new version.
- **Derived values are triggers or views.** No column exists that a person must remember to update.
- **Status columns exist only where a command owns every transition** and tests cover them. Every
  other state is a timestamp (`closed_at`, `delivered_at`) or derived. Urgency, priority and
  loading are never stored.
- **Document numbers** come from `brewery_counters` through `private.next_no`, per brewery and
  gap-free within a transaction. Triggers set them when null. Only that function touches the table.
- **Money** is integer cents. Material unit costs are the exception: a material or PO price may hold a
  fraction of a cent, and a contract price may not (`20261216024024`). **Volumes and quantities** are
  `numeric`. A state is a two-letter code; a country is ISO 3166-1 alpha-2.
- **Indexes.** Every FK column is indexed unless it leads a primary key or a listed unique.

## 1. Enums

Only the values with a reason behind them:

| Enum | Note |
|---|---|
| `staff_role` | `brewer` was added at review; `taproom` by §16.13 |
| `keg_size` | A physical set, so an enum is safe |
| `location_kind` | A location holds a *set* of these (`locations.uses`): one site can be a taproom, a warehouse and storage at once (`20260913140000`) |
| `order_status` | Stops at `shipped`. Invoiced and paid derive from invoices (§14) |
| `invoice_line_kind` | Deposits are a line type, not part of a SKU price. A negative `one_way_keg_fee` line credits the fee only on a refused-delivery credit memo (`20261105165337`) |
| `qbo_sync_status` | `not_synced` is a historical invoice (`record_historical_order`, before `books_opened_on`). It is never pushed |
| `uom` | Mass↔mass and volume↔volume convert by constant. Across families (`each`↔`lb`) the factor is the material's own |

`sale_channel` is no longer an enum (§16.3).

## 2. Core (tenancy)

- **`breweries`** is one premises. State licence numbers live in `brewery_state_licenses` (#1517).
- **`brewery_users.roles`** is a non-empty, unique array in enum order. There is no primary role.
  Permissions are the union of the held roles. An array avoids a junction table and a join with no
  added behavior. Owner decisions (2026-10-16, #797):
  - A restriction on one role applies only when every held role is restricted. Taproom + Brewer gets
    Search, quiet hours and lot labels, because Brewer has them (D6).
  - The last admin is the last member whose array contains Admin. Removing Admin is a demotion even if
    other roles remain, and the last admin cannot be demoted (D2).
  - Admin may be stored with other roles, and all are kept (D5).
  - An invitation grants one role. An admin adds more on Team member (D3).
  - Portal membership stays separate, in `customer_users`.
  - A SQL guard uses `private.assert_staff`, never a comparison such as `<> 'admin'`: a non-member's
    role is null, so the comparison does not raise.
- **`customers` and `ship_tos`:** a US row needs a two-letter state; any other country has none
  (`20261016100500`). A US ship-to needs only a label and a state, and any other only a label
  (`20261016101000`). `customers.alias` is staff-only; buyers never read it.
- **`ship_tos.is_default`** fills new order forms only, with at most one per customer. Omitting it
  on an edit keeps the current choice. A ship-to cannot move to another customer. A customer's
  ship-to labels are unique, ignoring case (#1487).

## 3. Catalog

Brands are §16.1, formats and SKUs §16.2, composition §16.2a, the packaging BOM §16.12.
Prices are `channel_prices`, in `2026-09-07-mgr-pricing-grid-naming.md`.

A SKU whose `container_source` is `owned_fleet` or `per_fill_rental` must name a keg pool, and no
other SKU may. A one-way keg needs no pool: it is a BOM line.

## 4. FG ledger

**Bins.** Every location has at least one (§16.6).

**`inventory_movements`**
- `bbl` is frozen by trigger at write time. `ref` is polymorphic; typed context lives on the
  domain row's `movement_id`.
- A `sale_removal` names exactly one of `dest_state` and `dest_country`. A country is allowed only
  with `tax_treatment = 'export'`, and no other type may carry one. `ship_order` refuses a
  non-export order to a foreign ship-to (`20261016100600`).
- `occurred_on` is the frozen brewery-local effective date. It is Packaged on, Shipped on or
  Counted on, else the local date of `created_at`. Reports bucket by it. A later timezone change
  does not move a row.

**Corrections.** `compensates_id` links a compensating row to its original, unique per original.
`reverse_inventory_movement` reverses one hand-entered `adjustment`, `loss`, `depletion`,
`destruction`, `sample` or `festival_removal`, a bin count's `adjustment`, or the `depletion` from a kicked keg. Reports count the
reversal on the day it is saved.
Compound movements and taproom counts keep their own correction owner: shipped returns, taproom count
corrections, and `packaging_output_corrections` for a closed run. **SCHEMA-GATE remains** for a
generic reversal of `sale_removal`, `opening_balance`, `production_in` and `return_in`. Those need
legal sign and type rules, and report semantics, first. See
`2026-09-09-program12-completion-and-count-correction.md`.

**`lots`** are 1:1 with packaging runs. Recall is the movements of one `lot_id`.

**`allocations.ref`** is an `order_line_id` or a `location_id`. A trigger checks the row exists in
the same brewery.

**Taproom counts** store the occurrence and every bucket whose recorded stock is not zero,
matching ones included. Shortages post
exact-lot depletion whether or not Square is connected (§16.15). Each short bucket has one
disposition, sold (the default) or destroyed (#814). A sold disposition is omitted at the command
boundary so legacy requests keep their replay hash. Destruction carries no channel, tax or state.
A destroyed line is not correctable; a sold or matching line is (§16.15).

**`atp`** subtracts open reservations and our own kegs on tap from global on-hand, including reserved
SKUs with no movement history (zero on hand). `on_tap` says how many kegs that is.

**`tapped_stock`** is one keg per own open tap, by SKU and location, never more than the location has on
hand. `atp` and `portal_availability` both subtract it.

## 5. Orders, shipments, invoices

**`orders`**
- A wholesale order has a customer and ship-to and no destination location. A taproom transfer is
  the reverse.
- `pickup` (wholesale only) means the customer collects. The shipment is never routed, and
  `ship_order` refuses `on_delivery` invoicing. It still names a ship-to, for TTB
  (`20261016100200`).
- Buyers write only through definer RPCs that check customer membership, and only on that
  customer's own order. They have no read policy on these tables, invoices, shipments or deliveries.
  They read `portal_*` projections (ARCHITECTURE iron rule 3).
- A portal order ships from `breweries.portal_fulfillment_location_id`, which only an admin sets.
  The RPC resolves it at execution and fails closed when it is unset or invalid. It never picks a
  first warehouse.

**`order_lines`** snapshot the unit price. `one_way_fee_cents` is the channel's one-way keg fee,
stamped when the line is saved and fixed once submitted. Both invoice writers read it, so a later
fee change moves neither the line nor the invoice (`20261117190000`). What does not ship is always
cancelled. There are no backorder columns.

**`shipments`** are one per order. Shipping posts the removals, settles allocations and advances the
order in one transaction. `invoice_timing` stores the reviewed `now` or `on_delivery` intent.
`confirm_delivery` creates an invoice only for `on_delivery`, and never repeats stock movements.
Never infer the timing from `carrier`, `tracking` or route membership.

**`invoices`**
- A trigger freezes the due date from the customer's terms at issue: 0, 15 or 30 days. Credit memos
  have no inferred due date. Older rows with a null due date use current terms, because terms at
  issue were not stored.
- The sync job alone writes the QuickBooks tax, total and balance. Tax is QuickBooks' to compute.
- `qbo_idempotency_key` is MGR's stable request identity. Intuit calls it `requestid`, a query
  parameter. `qbo_pushes` holds the exact outbound body.
- `qbo_pushes.never_sent` is true only while MGR knows it sent nothing for that push. An Admin may
  then start it over (`start_over_invoice_push`). `begin_qbo_push_send` clears it before a send.
- Deposits are `keg_deposit` and `keg_deposit_refund` lines naming the pool and size.

**`invoice_payments` and `invoice_payment_voids`** (#1045) are ledgers for an invoice QuickBooks
never received. A payment is voided when a void row names it. `invoice_push_facts` exists because
Warehouse reads invoices but not `qbo_pushes`, and must not read a pending or earlier-pushed invoice
as ledger-owned. `invoice_totals.collected_cents` stays QuickBooks cash only; `local_paid_cents` is
separate. That view is `security_invoker` over the payments, so `service_role` cannot read it.
Decisions: `docs/plans/invoice-local-payments.md`.

## 6. Integrations

- **Tokens** live only in `private.integration_tokens`, bound to one connection. A delete purges
  them. So does a change of brewery or external identity (realm or merchant). A no-op metadata
  update keeps them. The access boundary is ARCHITECTURE iron rule 4.
- **`pos_item_mappings`** is keyed by variation. It names exactly one of a poured `format_id`, a
  packaged `sku_id`, or a person-set `ignored`. Unmapped means no row.
- **`pos_sales`** is an immutable ledger of external facts. A new source version is a new fact, not
  another sale to add up. Update, delete and truncate are denied even to the service role. A sale
  never links to an inventory movement.
- **`pos_sale_expectations`** freezes one serving interpretation per sale: location, brand, format,
  ounces and expected barrels. `pos_sales_coverage` records complete and incomplete observation
  windows, including empty complete ones (§16.15).

## 7. Materials and purchasing

- **Lead time is the vendor's**, not the material's: the observed dates are keyed by the PO's vendor
  (`2026-09-07-mgr-purchasing-send-and-lead-times.md`).
- **`purchase_uom_factor`** is base units per purchase unit: a 50 lb bag is `each`→`lb`, 50.
- **Lot rule (trigger).** A lot-tracked material needs a lot on every movement except
  `opening_balance`. An untracked one must have none. A receipt creates its lot first, in the same
  transaction.
- **Materials are per location and bin** (reversed 2026-09-06, §14 item 6).
- **PO status:** receipts set `partially_received` and `received` from counted quantities. Commands
  set the rest. Closing a PO (cancelled, or short with `received`) makes every line's open quantity
  zero and leaves receipts and stock alone. A receipt correction keeps the closed status.
- **`expected_lot_code`** is the lot the vendor named on the order. It is advisory, creates no
  `material_lots` row and posts nothing. What the receiver reads off the package creates the lot.
  The PO line is its only home: `material_contracts` has none, because an ordinary order has no
  contract and a vendor may name a lot without one.
- **Lot substitution is reported, never blocked.** The two codes are compared case-folded with
  punctuation stripped, by one shared function. A second copy written as `lower(trim(…))` brings
  back false substitutions. Codes are stored exactly as typed.
- **`contract_balances`:** available = committed − received − on order. A draft or cancelled order holds
  nothing. A contract never gates ordering (purchasing spec §4).
- **`seq`** on PO, receipt and stock transfer lines is entry order. Readers order by it.
- **Only counted quantity posts** on a receipt.
- **Material counts** compare and adjust at one bin.
- **`material_requirements`** also counts the brew-day ingredients of turns whose use is pending.

## 8. Recipes

A recipe can exist before its brand. `batch_bbl` is the size a version is written for.
Each ingredient has a rate per barrel in the material's base unit. For a total or pack count,
`recipe_ingredients.basis` also keeps the original base quantity and volume. Scale from that
pair when present, otherwise from the rate. Round each line to four decimals before summing.
`extract_snapshot` and `alpha_snapshot` freeze the material's values when the version is saved,
so a material edit moves no saved version's gravity or IBU. Extract potential is SG-style (1.037 =
37 PPG); alpha acid is a percent. Efficiency and attenuation are fractions (0.75, not 75). Predicted OG,
FG and ABV are computed, never stored.

Mash and fermentation schedules, `mash_temp_f`, `water_profiles` and `recipe_water_additions` are in
`2026-09-07-mgr-recipe-builder.md`.

`recipe_version_costs` uses the last receipt cost, else the typed purchase price
(`docs/plans/material-price.md`).

## 9. Production (batches + cellar)

- **`vessels`** has no status column. `active = false` is a retired vessel: `delete_vessel` retires
  one that has history. A retired vessel holds no beer, and its name is free again.
- **`batches`** state is derived: planned, active, closed or cancelled. Only an unbrewed batch can be
  cancelled. A packaging run can be cancelled while nothing is recorded on it, started or not, and it
  keeps its `started_at` (`20261224096110`). Rescheduling still needs an unstarted run.
- **`vessel_occupancies`** allows one open stay per vessel (exclusion constraint). A blend is a
  transfer *into* the surviving stay, so lineage is the `transfers` chain. Trace rules are in
  `brewing-domain.md`, "Blended lot trace membership".
- **`transfers`** carry volume moved, never loss. A transfer's loss is one `volume_adjustments` row
  on the source stay, so it can be reattributed and the report has one source (#485). Moving into an
  empty vessel creates its stay with `initial_bbl = 0` in the same function. The source stay ends
  only when its remainder is zero.

### `volume_adjustments` — ledger

The removal reports date a row by `occurred_on`, or by the day it was recorded when that is null.
`complete_batch` and `record_cellar_loss` set `occurred_on` when the completion or
remaining transfer loss is dated on an earlier day. `reattribute_loss` sets it on both rows to the
loss's day, unless a report is filed for a period ending on or after that day. Existing negative
loss and dump rows map to loss and destruction. Signed gain and measurement rows stay unclassified.
A sample needs a state.
A Taproom removal freezes its tax treatment from the channel whose immutable
`system_code = 'taproom'`. Loss and destruction carry neither.

`complete_batch` closes every open tank of the batch at one time and reconciles what is left. It
appends one nonphysical loss row only when the residual reaches `greatest(0.05, baseline * 0.005)`.
A deferred constraint proves that row belongs to exactly one completed batch. It refuses an
unbrewed or completed batch, a missing stay, a negative baseline, an open packaging run, a
negative residual beyond the 0.0001 bbl format-rounding allowance, and unconfirmed beer still
in a tank (`brewing-domain.md`, "Loss accounting"). A smaller negative residual becomes zero;
the underlying baseline, packaged and attributed volumes stay exact.
Rows with `affects_occupancy = false` do not change tank volume.

`volume_adjustment_reclassifications` is the append-only allocation ledger. Each allocation owns
exactly two nonphysical rows: an equal positive loss reversal and a negative replacement. Allocations
never exceed the root loss. Constraint detail:
`2026-09-09-program12-completion-and-count-correction.md`.

### Readings and brew records

- `fermentation_readings` are manual entry only. The batch is required and the tank optional. A set
  tank must have held the batch. A tankless row is imported history or a reading with no tank; live
  readings always name the tank, so "reading due" stays per tank. Only `record_historical_batch`
  writes a tankless brew record.
- `void_fermentation_reading` *moves* the row to `fermentation_reading_voids`, so no reader can count
  a voided reading by forgetting a filter. A replacement is a new reading at the same time and tank.
  A completed batch is corrected this way.

## 10. Packaging

- A run always names its brand and draws from exactly one stay. The stay is required to start a run,
  not to plan one (`2026-09-05-mgr-packaging-source-planning.md`).
- Only `record_historical_packaging_run` writes a run with a batch and no tank. It is for a
  historical batch before `books_opened_on`: outputs and a lot, no stock. Lot trace falls back to
  the batch (`20261014100400`).
- `unit_cost_cents` is frozen at close per run and SKU. Null means uncosted; old runs are not
  backfilled. Ingredient cost uses consumed lot receipts and the knockout volume of current
  brew-record revisions. The standard BOM cost excludes packaging loss.
- Inventory value is hidden from roles other than Admin and Sales by command permission only. Staff
  can still read `sku_inventory_value`.
- Yield uses the frozen output movements, so a later format edit does not move it. Open-run
  requirements use the current plan.
- Filling an owned keg is finished-goods inventory, not a keg event (§12).

## 11. Compliance

- Approvals attach to a **brand** (`brand_approvals`). A blend sold as a new brand has a different
  label and needs its own approval.
- `report_filings` stores the figures actually filed; the ledger stays recomputable. Two filings for
  one jurisdiction may not overlap in dates. Filing takes the cellar workflow lock, which serializes
  it with packaging closes.
- Finished-goods figures bucket by `inventory_movements.occurred_on`. Cellar removals bucket by
  `volume_adjustments.occurred_on`, else the brewery-local day the row was recorded.
- `removals` is the one additive filing total. `cellarRemovals` only explains it. A direct-cellar
  Taproom amount files once, under its frozen tax treatment (#816).
- `correct_reporting_basis` is Admin-only after filing. It compares every filed period before and
  after, and `report_basis_amendments` links each one that changed. Those rows derive the permanent
  **Needs amendment** flag. MGR does not transmit amended filings.
- **Not built:** excise amounts and CBMA rates. When built they are code, not a table (§14).

## 12. Kegs (owned / leased / pay-per-fill fleets)

`keg_events` counts kegs; it does not track serials. A fill is finished-goods `production_in` of a
keg SKU. Empties at the brewery are derived: `fleet_total − at_customers − filled_on_hand`.

**Physical keg events (owner amendment 2026-10-11, #815).**
- `ship_order` posts Shipped for returnable keg lines. Full kegs that come back with beer post
  Returned at the beer's return bin, capped at the customer's recorded holding for that pool and size
  under the keg ledger lock (#2749). This cap never reduces the beer credit, deposit refund or beer stock.
- If a previously Lost shell is physically back in the bin but missing from its shell count after
  the beer return, staff record Found without a customer for that missing quantity. Found restores
  bin stock but does not reverse customer Lost history or clear a deposit mismatch after a refund.
- Full returnable kegs moved to another location, by a taproom transfer order or a stock transfer,
  post `transferred_out` and `transferred_in` for the quantity that moved (#2705,
  `private.move_keg_shells`).
- The shipped event freezes `keg_shells` per line. Returns use that snapshot, never the current SKU
  or the deposit lines. Buyer projections omit the payload.
- A deposit refund posts Returned in the same transaction only when the empties arrive with it
  (`20261030031035`). A refund alone posts no keg event. Later empties use
  `record_keg_event`. A shipment from before this change posts no automatic Returned.
- Shipping or transferring beer may overdraw shells, because the beer must still leave. Keg fleet and Keg
  report name the shortfall, and Shipment done warns of it for a wholesale shipment. Manual events, empty-keg transfers and bin moves
  still refuse a negative balance.

## 13. Deliveries (self-distribution)

A route stop delivers a shipment or a stock transfer, never both. Truck load is derived from the
stop's order lines. Load checkmarks are screen state; no loaded or priority status is stored.
`confirm_delivery` records the outcome and creates the invoice when the shipment carries
`on_delivery` (§5) and was not refused. It never ships, changes the order or writes removals again.

## 14. Open choices (settled)

The numbers are cited elsewhere.

1. `brewer` is a staff role.
2. `order_status` stops at `shipped`. Invoiced and paid are read from `invoices`.
3. Keg deposits are invoice lines, not a `keg_deposits` ledger. The balance is a view. An order's
   quoted deposits are held in `order_deposit_lines`.
4. QuickBooks and Square tokens are private (§6).
5. **Reversed 2026-10-22** (#1045, owner decision): "payments have no table". An invoice QuickBooks
   never received takes payments in `invoice_payments` (§5).
6. **Reversed 2026-09-06:** "materials have no locations". They are per location and bin
   (`2026-09-06-mgr-locations-bins-transfers-design.md`).
7. `transfers` and `volume_adjustments` are append-only like the named ledgers.
8. One open stay per vessel; blending is a transfer into the surviving stay.
9. Planning adds no tables. Demand is open orders and pars; supply is planned batches and runs;
   shortfalls are views.
10. The CBMA rate table and report generators are code, not tables.
11. `allocations.ref` stays polymorphic, validated by trigger, not split into two FK columns.
12. `pos_sales` is immutable. Reconciled expectations are separate and never post inventory.
13. Buyers change only their own wholesale order, through RPCs. Staff advance everything else.
14. `uom` is an enum with constant conversion inside a family. There is no conversion table.

## 15. Table count

The first design had 58 tables. For today's list read `lib/supabase/database.generated.ts`.

## 16. Revision 2 — brands, formats, bins, channels (designed 2026-09-02)

### 16.1 `products` → `brands`

A **brand** is the sellable identity ("Kestrel"). A **batch** is a production instance
("Kestrel 3"). A blend of two batches may ship as a third brand, and a batch's identity is not
knowable at brew time. `brand` won over `product` because TTB grants label approval against a brand,
a brand is what gets renamed when batches blend, and it does not collide with `sku` in speech.
`label` was rejected: it collides with packaging materials.

`brands.alias` is an optional informal name, such as a series number. Staff search and pickers show
"Name · Alias". Buyers see it under the brand name since 2026-11-18 (owner decision,
`20261119150200`). It does not change Square, the public menu or SKU names. Batches keep
the `intended_brand_id` they copied when `set_recipe_brand` changes a recipe's brand.

### 16.2 `formats`

A format is the sellable shape: four-pack, case, sixtel, half, pint. It owns `bbl_per_unit`, the
basis of all TTB math. Per SKU, 20 brands × 5 formats was 100 rows each retyping that number, and one
typo made one brand's excise wrong.

- **Packaged** formats hold stock. A run outputs them, a bin holds them, and a SKU is one brand in
  one packaged format. A format is fully sized (`case · 24×16oz`), not shape-only.
- **Poured** formats never hold stock. They have a name and ounces, and belong to a **price group**:
  every beer on the group shares its pours (`20260927110000`, which replaced brand-owned pours, §16.16
  item 2). A pour has no fixed package ratio. It draws from whichever keg of that brand is open.

`inventory_movements.bbl` is frozen, so a format edit never moves history. Planned outputs, repack and
pour math do read the format live, so volume, unit count and ounces lock once a format is in use
(#632). Volume is typed in oz, gal or bbl on an atomic format and stored as bbl. There is no SKU volume
override: a different physical volume is a different format.

### 16.2a `format_components` — composition (decided 2026-09-02)

A case is six four-packs plus a tray; a four-pack is four cans plus a PakTech. Pours never compose.

- **One level only.** Breaking a case releases the tray and nothing else, because PakTechs are
  released only when a four-pack is broken. That keeps material accounting honest.
- **Volume is derived from the children.** A composed format needs its children first, on purpose. One
  exception: a case typed before it was composed keeps its volume when it equals its contents' total
  within 0.000001 bbl (`20261022060000`).
- **`on_break`** on each BOM line says whether a material is `consumed` or goes back to stock. It is
  set once, not asked each time: a brewery that breaks twenty cases a week would click through a
  prompt unread.

**Not built:** assembling four-packs from loose cans (a packaging run already fills composed formats),
and partial material recovery on a break. The cycle count handles a damaged tray.

### 16.3 `sale_channels`

Channel identity and assignment are owned by `docs/plans/sale-channels-customizable.md` (#42).
Removals are classified by movement *type*, never by channel. A channel column would duplicate what
`movement_type` carries, and two sources drift. A Square sale needs no channel, because it posts nothing
(§16.15). A menu's channel only picks the prices it publishes (§16.7).

**Tax treatment (decided 2026-09-02).** Once a brewery names its own channels, nothing tells an
export channel from a taxpaid one. So a channel carries a default `tax_treatment`, and a customer may
override it. The order is customer, then channel. A movement with no customer takes the channel's.

**The resolved value is frozen on the movement, never looked up at report time.** With a live lookup,
editing a customer in March would restate January's excise. The values are the full TTB vocabulary of
removals without payment of tax: `taxable`, `export`, `vessel_supplies`, `research`,
`transfer_in_bond`.

`one_way_keg_fee_cents` is the flat fee per one-way keg on the channel's wholesale orders, in place
of a deposit; 0 adds no line. When it moved off the brewery only `export` channels took the old fee,
because the taproom builds it into its price (`20261117190000`).

### 16.4 Price tiers scoped to a channel

Superseded by `2026-09-07-mgr-pricing-grid-naming.md` and never built.

### 16.5 `pos_item_mappings` — variation level

The key includes the variation. In Square a pint and a crowler off one keg are two variations of one
item, and only variations carry a price or a size. There is no hand-entered quantity per sale.

### 16.6 `bins` (decided 2026-09-02, amended 2026-09-06)

`bin_id` is `NOT NULL` everywhere, and every location keeps at least one bin. A nullable bin would put
"or null" in every on-hand, availability and par query, forever, to avoid one setup row. A location
starts with Walk-in, Cold and Dry. The rules are in
`2026-09-06-mgr-locations-bins-transfers-design.md`. There is no bin `kind`. `for_taproom`
marks the bin that holds a taproom's beer, at most one per location (§16.15).
Re-keying `taproom_pars` on bin is deferred.

A bin is a physical place: cooler, walk-in, to-go fridge. Menus read them, so availability comes from
stock. **Not tap lines**: twelve rows per bar that nothing validates, behind a foreign key that goes
stale.

On-hand indexes end in `bin_id`, so per-bin on-hand is an index prefix. Their `include (qty)` rule
(#794) is in ARCHITECTURE "Schema conventions".

### 16.7 `pos_menus`

A menu is a binding, not a price list: a bin, a location, a channel and a Square location. Its lines
are what is in that bin, at the channel's price. A menu authors no stock, only an optional price
override and website publication per beer and pour.

**A public site consumes a menu, never the catalog.** The catalog holds test batches and unannounced
beer. A separate web feed would be another answer to "what are we selling right now". In Square, MGR may
only change items it published.

Since 2026-10-21 the menu sells a case as four-packs from Case stock, with no Four Pack SKU and no
repack (`docs/plans/square-packaged-menu.md`).

### 16.8 `tap_intervals`

Opening and closing a keg bracket an interval. Opening an own keg can move one into the taproom bin, and
closing one at Empty posts one depletion; nothing else posts (§16.15). Nominal barrels are frozen from the format at opening. A guest keg has a label and typed barrels, never a fake SKU. A guest, or
an own keg whose location had no free keg, is flagged `not_in_inventory`. Tap numbers are optional and may repeat. An
interval names no lot or bin.

**Fill levels are estimates for a report, never ledger quantities.** `bbl` feeds excise math, and an
eyeball figure has no place in a federal filing. Opening fill is .25, .5, .6 or 1. Closing fill is 0,
.25, .5, .75 or 1.

Two open kegs of one SKU split sales, and the number is labelled as split.

**Not built:** yield per keg. It would use frozen nominal barrels and fill, and render as *estimated*
when a fill is not the default. A free-text `tap_label` could group yields to find a bad line. It
would not improve attribution, because Square has no concept of a line.

### 16.9 `batches.intended_brand_id`, nullable

Identity is optional at brew and required at packaging. `lots.brand_id NOT NULL` already enforces the
real constraint; a required brand on the batch only forced the decision early. It is *intent*, kept
because planning wants it and because the gap between intent and outcome can be queried. A batch is
named by `batch_no`, never by its brand.

### 16.10 `repack`

Breaking bulk is a real conversion. As two `adjustment` rows it reads as an unexplained loss and an
unexplained gain. A repack is a pair in one bin and lot sharing a `ref`, and it conserves barrels. TTB
never sees it: nothing left the brewery.

- The child quantity must equal the parent quantity times the component quantity. Breakage is a
  separate `loss`, so the pair stays exact.
- Each leg's `bbl` is frozen on its own. The pair is refused when the two differ by 0.000001 bbl or more.
  The tolerance is for eight-decimal rounding: a case is 0.09677419 and six four-packs are 0.09677418.
- Materials follow each BOM line's `on_break`, in the same transaction. A lot-tracked packaging
  material is refused: a repack has no way to name its lot.

Line cleaning and dumped kegs are marked **destroyed** on the Taproom count and post `destruction`,
not a new `loss` reason (2026-10-11, #814).

### 16.11 Invoice drift — `qbo_sync_token`, `qbo_remote_state`

QuickBooks has no read-only invoice, so MGR detects an accountant's edit. It does not prevent it.
`SyncToken` rises on every change and already rides the response the sync reads.

**A voided invoice is not a paid invoice.** Voiding zeroes the balance, so nothing may infer paid from
a zero balance. The check for `qbo_remote_state = 'live'` lives on the read side, once, in
`invoice_totals`. A `check (paid_at is null or qbo_remote_state = 'live')` was rejected: after push →
paid → voided, the sync could not record the void without first erasing `paid_at`. Paid-then-voided is
real history.

### 16.12 `format_bom` (decided 2026-09-02)

**The packaging BOM belongs to the format, not the SKU.** A case box or a can end is the same for every
brand in that shape. There is no SKU BOM override. Print that changes the BOM, such as a printed can or
a keg collar, makes a distinct format.

**One exception: labels.** A beer's own label is `brands.label_material_id`, one per can, added to the
format's BOM at read time by `sku_packaging_materials` (`docs/plans/label-orders.md`).

The BOM is a plan. What was used is recorded per run.

### 16.13 Tap events: swap is the primitive (decided 2026-09-02)

Changing a keg is **one** act. A kick-then-tap model asks for two records, and the gap between them
loses data exactly when it matters: a follow keg of the same beer, where nothing looks wrong later. So
`swap_keg` closes one interval and opens the next in one RPC, defaulting to the same SKU. `tap_keg` and
`kick_keg` are the single halves.

**Two writers, one truth.** The brewery website drives the same three commands and reads
`list_open_taps`. It is a client, not a second store.

**Concurrency.** The likely failure is a second swap from someone who did not see the first land. The
command carries the open interval's id and requires `closed_at is null`. The second call fails and says
who closed it and when. Tap history is the correction path.

**A keg that is not in taproom stock may be tapped.** `not_in_inventory` says the location had no free
keg to move (§16.15). It keeps the keg out of variance.

**`taproom` role.** The first role that maps to a shift. An enum value alone narrows nothing, so it
shipped with per-role policies (`2026-09-08-mgr-taproom-role-rls.md`).

**Tap board freshness.** The board refetches every 30 seconds (`TAP_BOARD_POLL_MS`). Do not build a
realtime layer for it: the interval check is what prevents the bug. **Not built:** an estimate of the
percentage left in a keg.

### 16.14 POS reconciliation (decided 2026-09-02)

**An unmapped item is a measurement error, not an inventory error.** POS posts nothing (§16.15), so a
kick or the count already caught the beer leaving. If the count caught it, fifteen unmapped pints make
the variance report show fifteen pints of loss that never happened. A mapping gap and theft look
identical. An item matters only if it draws from a keg: a pretzel cannot affect variance.

- **A mapped line counts even if another line on the sale is unmapped.**
- **Nothing is ignored by where it came from.** A beer typed straight into Square by a bartender would
  be filed away unread. `ignored` means a person looked at it.
- MGR archives a Square item it owns (`is_archived`) when the item leaves its last location, and
  restores the same item. It never deletes one (owner, 2026-10-22).

The menu lists an unmapped variation only once it has sold at that location. **Not built:** archiving an
item MGR does not own from that list, or reading Square's archive state for it.

### 16.15 The count posts depletion; POS is the variance check (decided 2026-09-02)

| | Source | Posts to the ledger |
| --- | --- | --- |
| **Actual** | physical count | yes: `depletion` on the Taproom channel, or `destruction` with no channel for a line marked destroyed |
| **Expected** | POS sales × serving size | no |
| **Variance** | expected − actual | nothing; it is a report |

**Partly replaced 2026-12-25** by `docs/plans/square-taproom-stock.md`. Opening an own keg moves one
into the `for_taproom` bin when that bin has no spare. Closing one at Empty posts one whole-keg
`depletion` on the Taproom channel, and the count corrects the rest. With no bin marked, a tap moves
nothing and the count covers every bin.

POS is not the source of truth for inventory. The gap is the product: bad pours, theft, staff drinks,
comps (taxpaid, #814). Line cleaning and dumps marked destroyed sit beside the gap, not in it.

**A keg moving warehouse → taproom is not a removal.** It stays on the books as taproom stock until a
kick or a count says it is gone. That keeps taproom on-hand real, and a month-end count dates the removal
correctly.

- Counts are in whole packages, so `inventory_movements.qty` stays `numeric(12,2)`.
- A mis-tap can move a keg between two bins of one location, which **Move stock** undoes. A mistaken kick
  at Empty is reversed like a hand-entered depletion.

**Comparison rules** (`get_taproom_variance`)
- A period is a pair of completed counts, `(prior.observed_at, current.observed_at]`. A first count has
  no baseline. `observed_at` is the physical observation; `created_at` is audit time.
- Expected is quantity × ounces ÷ 3968, frozen at first reconciliation. A later edit affects only newly
  reconciled sales. A packaged sale freezes the packaged volume.
- Missing or incomplete coverage cannot prove zero sales. An uncovered or unpaired period has *null*
  expected, not zero. Every mapped source at the location must cover the period.
- Poured sales split equally across same-brand intervals active at the sale time. Intervals not in
  inventory count in the split, then their share is excluded.
- Actual comes from the count's depletion barrels, never from current sizes. It has no keg identity,
  and it leaves out kicked kegs until Phase 2 of that plan.
- A guest keg has no POS identity. Matching names is not attribution.
- Sales reconciled late can change expected for a closed period. They never change counts or inventory.
- An observed Square location is not remapped in place. `retire_pos_location_mapping` ends the old
  mapping and keeps its history (#1662).

**Correcting a count.** Admin may replace the latest count once, in either direction. A line can go from
zero up to its quantity before the count. Lowering it is refused once that stock has been used. The
original stays and linked entries preserve reporting (`20261030031130`; contract in
`2026-09-09-program12-completion-and-count-correction.md` §B).

**Lot codes for Taproom.** The Taproom role sees lot codes through two queries only.
`get_taproom_print_labels` returns current positive stock for one exact count revision, and no history.
`get_taproom_count` returns the lines of a saved count.

### 16.16 Open questions (resolved)

2026-09-02: the BOM belongs to the format (§16.12); every location has a bin (§16.6); a COLA attaches to a
brand (§11); swap is the tap primitive (§16.13); unmapped items are cleared by a person (§16.14); the
voided-invoice check is on the read side (§16.11).

2026-09-07 (Ted, reviewing Program 12):

1. Prices are set on the pricing grid (`2026-09-07-mgr-pricing-grid-naming.md`).
2. A pour belongs to a brand. **Replaced 2026-09-27:** it belongs to a price group (§16.2).
3. The `taproom` role ships with per-role RLS.
4. Remaining fill is three chips: Empty, about ¼, about ½. No weighing; a report estimate stays coarse.

### 16.17 Build order

Historical, and complete.

Migrations, code and tests cite the backend programs by number. `2026-08-31-mgr-schema-decisions.md`,
"Program labels", names each one.

## 17. Chat notification state (implemented 2026-09-07)

Surfaces, reasons and delivery rules are in `2026-09-01-mgr-chat-notifications-design.md`. Schema rules:

- Tenant state is in `chat_installations`, `chat_user_links`, `notification_destinations`,
  `notification_preferences`, `notification_occurrences`, `notification_deliveries`,
  `chat_callback_receipts` and `chat_action_intents`.
- One live installation per brewery and provider, and one brewery per live workspace. Occurrences and
  deliveries have unique semantic keys, so a repeated scan adds nothing.
- A delivery is `queued`, `leased`, `retrying`, `sent`, `updated`, `suppressed` or `terminal`. A callback
  is `pending`, `processing`, `processed`, `ignored` or `failed`.
- Chat SDK state (subscriptions, locks, cache, lists, queues) is in its own `chat_sdk` schema, owned by
  `mgr_chat_sdk`. The `mgr_chat_runtime` login inherits only that role and has no public tenant grants.
- Service RPCs maintain integration metadata, lease deliveries and rebuild projections. They cannot
  impersonate a user or run a domain command.
- Settings writes use the same `private.command_requests` ledger as every other command. Callback,
  notification and SDK dedupe stay separate from it.
