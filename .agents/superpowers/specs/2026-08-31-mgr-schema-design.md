# MGR — Baseline Schema Design (all ten slices)

Date: 2026-08-31
Status: §1–§15 approved 2026-08-31 (with `brewer` added); implemented as
`supabase/migrations/00001_baseline.sql`. §16 (revision 2, designed 2026-09-02)
is implemented in `00001_baseline.sql` and later migrations; each §16
subsection carries its own status. Sections above that §16 supersedes say so
inline. A **SCHEMA-GATE** below is historical unless the code still gates it.
**Read status from code.** Whether a table, command or gate exists is read from
`supabase/migrations`, `lib/commands/registry.ts` (and the `lib/commands/*`
files it loads) and `components/mgr/screens.tsx`; this document records
decisions and their reasons. Landed pre-#285: the baseline is no longer edited
in place; a schema change is a new timestamped migration plus
`bun run migrations:lock`.
Phase-2 deltas from the reviewed draft are marked **(impl)**.
Inputs: `2026-08-31-mgr-schema-decisions.md` (decisions + conventions),
`2026-08-30-mgr-slice1-core-orders-design.md` (product), `brewing-domain.md` (units), and the
slice-1A migrations this baseline replaced (semantics that the 29 existing tests pin).

## 0. Conventions (stated once, applied to every table below)

Per-table entries only list what deviates from or adds to this section.

**Columns.** Every tenant table: `id uuid primary key default gen_random_uuid()`,
`brewery_id uuid not null references breweries(id)`, `created_at timestamptz not null
default now()`. Money `int` cents; volumes/quantities `numeric`; dates `date`; instants
`timestamptz`; US states 2-letter `text` with `check (state ~ '^[A-Z]{2}$')`.

**Composite tenant FKs.** Every tenant table gets `unique (id, brewery_id)`. Every
cross-table reference is `foreign key (x_id, brewery_id) references x (id, brewery_id)`.
Written as `→ table` below. Rows referencing a different brewery are structurally impossible.

**Ledgers (append-only).** `inventory_movements`, `material_movements`, `keg_events`,
`transfers`, `volume_adjustments`: `revoke update, delete from authenticated, anon`;
RLS `staff_read` (select) + `staff_insert` (insert, `is_staff_of(brewery_id) and
created_by = auth.uid()`). A declared compensating command corrects a ledger entry with a
reversal row; there is no generic Undo. Domain rows point *at* their ledger row
(`movement_id unique`), never the reverse, so a ledger row is never edited to attach
context. Compound writes use their domain compensation instead (shipment → return and
credit memo).

**Immutable definitions.** `recipe_versions`, `recipe_ingredients`: same revoke; a change
is a new version.

**Derived values are triggers or views.** `bbl` on FG movements, document numbers, PO
receipt status, lot requirement, allocation `ref` validity. On-hand, ATP, occupancy
volume, keg balances, deposit balances, contract balances, invoice totals, requirements —
views (`security_invoker = true`). No column exists that a human must remember to update.

**Status columns** exist only where a command owns every transition and tests cover them:
`orders.status`, `allocations.status`, `purchase_orders.status` (trigger-assisted), and
`invoices.qbo_sync_status`. No new priority, loading, or generic workflow status is stored;
urgency and every other state are timestamps (`closed_at`, `delivered_at`) or derived.

**RLS policy templates.**
- `P-staff`: `staff_all for all using (is_staff_of(brewery_id))`.
- `P-ledger`: `staff_read` select + `staff_insert` (see Ledgers).
- `P-customer`: portal customers `select` where the row's `customer_id in (select
  my_customer_ids())`.
- `P-admin`: `admin_all for all using (has_staff_role(brewery_id, array['admin']::staff_role[]))`.
Default is `P-staff`. Customer-facing tables list `P-customer` explicitly.

**Document numbers.** `brewery_counters (brewery_id, key text, next bigint, pk
(brewery_id, key))` + `next_no(brewery uuid, key text) returns bigint` (security definer,
`insert … on conflict do update set next = next + 1 returning`). `before insert` triggers set
`orders.order_no`, `invoices.invoice_no`, `purchase_orders.po_no`, `batches.batch_no`,
`packaging_runs.run_no` when null. Per-brewery, gap-free within a transaction.

**Indexes.** Every FK column gets an index unless it is the leading column of the PK or of
a listed unique. Every list view has a covering index listed under `idx`.

**Extensions.** `btree_gist` (vessel occupancy exclusion).

**Membership helpers:** `my_brewery_ids()`, `my_customer_ids()`, `is_staff_of(b)`,
`staff_roles(b)` and `has_staff_role(b, roles)`. The staff helpers use the member's
role array; no scalar `staff_role(uuid)` helper remains. **(impl)** Every function
sets `search_path = ''` and schema-qualifies its references (decisions doc, iron rule 5 follow-on).

**Units (impl, per `brewing-domain.md`):** volume bbl, temperature °F, gravity °Plato,
money cents.

## 1. Enums

| Enum | Values | Notes |
|---|---|---|
| `staff_role` | `admin, sales, warehouse, brewer` | `brewer` added at review **· `taproom` added by §16.13** |
| `customer_type` | `distributor, retailer, brewery, other` | unchanged |
| `package_type` | `keg, can, bottle` | unchanged |
| `keg_size` | `half_bbl, quarter_bbl, sixth_bbl, fifty_l, thirty_l, twenty_l` | physical set; safe as enum |
| `keg_container_source` | `owned_fleet, per_fill_rental, one_way_material` | slice 5 decision |
| `location_kind` | `warehouse, taproom, storage` | `storage` added 2026-09-06 |
| `movement_type` | `opening_balance, production_in, adjustment, sale_removal, taproom_transfer, depletion, return_in, destruction, loss, sample, festival_removal` | unchanged |
| `sale_channel` | `wholesale, taproom, dtc, export` | unchanged |
| `allocation_source` / `allocation_status` | unchanged | |
| `order_kind` | `wholesale, taproom_transfer` | |
| `order_status` | `draft, submitted, confirmed, picked, shipped, cancelled` | `invoiced`/`paid` derive from invoices (§14) |
| `invoice_kind` | `invoice, credit_memo` | |
| `invoice_line_kind` | `sku, keg_deposit, keg_deposit_refund, adjustment, one_way_keg_fee` | deposits are a line type, not SKU price; `one_way_keg_fee`: the fee per one-way keg shipped; a negative line credits it only on a refused-delivery credit memo (`20261105165337`) |
| `qbo_sync_status` | `pending, pushed, push_failed, not_synced` | `not_synced`: a historical invoice (record_historical_order, before books_opened_on), never pushed |
| `material_category` | `malt, hop, yeast, adjunct, chemical, packaging, other` | |
| `uom` | `lb, kg, oz, g, each, l, gal, ml` | mass↔mass and vol↔vol convert by constant; each↔mass is per-material |
| `material_movement_type` | `opening_balance, receipt, consumption, return_to_stock, loss, adjustment, count_adjustment` | |
| `po_status` | `draft, sent, partially_received, received, cancelled` | |
| `ingredient_stage` | `mash, boil, whirlpool, fermentation, dry_hop, packaging, other` | |
| `vessel_kind` | `fermenter, brite, barrel, kettle, other` | |
| `volume_adjustment_reason` | `loss, dump, gain, measurement` | |
| `keg_pool_kind` | `owned, leased, pay_per_fill` | |
| `keg_event_reason` | `acquired, retired, shipped, returned, lost, found` | |
| `approval_kind` | `cola, formula` | |

## 2. Core (tenancy)

### `breweries` — unchanged
`name, ttb_registry_no, timezone default 'America/New_York', settings jsonb
default '{}'`. State license numbers live in `brewery_state_licenses`;
`pa_license_no` was dropped (#1517, `20261029001000_ship_to_label_unique_drop_pa_license.sql`). Premises = brewery (one per). RLS: `staff_read` select `is_staff_of(id)`;
`admin_update` update `has_staff_role(id, array['admin']::staff_role[])`. No `unique(id, brewery_id)` (it is the root).
The one-way keg fee moved to `sale_channels.one_way_keg_fee_cents` (§16.3,
`20261117190000_channel_one_way_keg_fee.sql`).

### `brewery_users` — multiple staff roles (#797)
pk `(brewery_id, user_id)`, `roles staff_role[] not null check (cardinality(roles) > 0)`.
Roles are a one-dimensional, null-free, unique array sorted in enum order:
`admin, sales, warehouse, brewer, taproom`. There is no scalar role column or
primary role. `staff_roles(b)` returns the array, or null for a non-member;
`has_staff_role(b, roles)` checks overlap and returns false for a non-member.
`assert_staff(p_brewery, p_roles)` checks the same overlap. Allowed lists include
Admin wherever Admin has access; the helper does not add it implicitly.

One person sells and brews. Their permissions and navigation are the union of
their held roles. A single-role restriction applies only if every held role is
restricted, so Taproom + Brewer retains Brewer's Search and quiet-hour access.
Admin includes every staff permission and can be stored alongside other roles.
`update_staff_role` accepts a nonempty `roles` array. Invitations still grant
one scalar role, and an admin can add more afterward in Team member.
Last admin means the last member whose array contains Admin: removing Admin
is a demotion even when another role remains. It is refused for the last admin.
Portal customer membership stays in `customer_users`, separate from staff roles.
An array avoids a junction table and join with no additional behavior.
The brewery-bound command context cannot bootstrap these two rows, and the listed
policies expose no client insert path. Provisioning shipped as the pre-tenant
`provision_brewery` command (`lib/commands/tenancy.ts`), which calls a
service-role-only `security definer` RPC
(`supabase/migrations/20260924140000_provision_brewery_service_gate.sql`) that
creates the brewery and its first admin.

### `customers` — unchanged + composite parent key
Adds `unique (id, brewery_id)`; `price_list_id` composite FK → `price_lists` (added after
`price_lists`). `unique (brewery_id, name)`. Staff-only base-table reads;
buyers read `portal_customers` identity (`id`, `brewery_id`, `name`,
`sale_channel_id`) through a function scoped to `my_customer_ids()` (#793).
`country text not null default 'US'`: an ISO 3166-1 alpha-2 code, validated
against `COUNTRY_CODES` (`lib/mgr/enums.ts`) by zod and by shape in SQL.
`state` is nullable: `customers_state_by_country` requires a two-letter state
for a US customer and none for any other country. `alias text` (optional,
non-blank): a staff-only informal name, like `brands.alias`; staff search
matches it and the customer list shows "Name · Alias"; buyers never read it
(`portal_customers` carries no alias) (`20261016100500_customer_country_alias.sql`).

### `customer_users` — unchanged
### `ship_tos` — unchanged, but `customer_id` becomes composite → `customers`
`country text not null default 'US'` (ISO alpha-2, as on `customers`).
`ship_tos_state_by_country`: a US ship-to has a two-letter `state`, any other
country has none. `address1`, `city` and `zip` are nullable; zod requires them
only for a US address, so outside the US only the label is required
(`20261016100500_customer_country_alias.sql`). Adds `unique (id, customer_id, brewery_id)` so orders can pin a
ship-to to its customer. idx `(customer_id)`. RLS: `staff_all`, `customer_own` select.
`is_default boolean not null default false`; a partial unique index on
`(brewery_id, customer_id) where is_default` permits at most one default.
`ship_tos_customer_label_key` on `(brewery_id, customer_id, lower(btrim(label)))`
gives each of a customer's ship-tos its own label (#1487).
`upsert_ship_to` locks the customer before switching defaults and rejects address
reassignment. Omitted default choice preserves an existing address; new addresses
default to false. Defaults initialize new order forms only.

### `brewery_counters` — new (see §0)
RLS enabled, no policies for `authenticated` — only touched through `next_no()`
(security definer).

## 3. Catalog

### `products` — unchanged **· superseded by §16.1 (`brands`)**
`name, style, abv numeric(4,2), ttb_tax_class text default 'beer'`. unique `(brewery_id,
name)` (decisions doc lists it; the current index is non-unique — tightening is intended).

### `skus` — carried forward + keg/UPC fields **· revised by §16.2 (`format_id`)**
Existing: `product_id → products, name, package_type, units_per_case, bbl_per_unit
numeric(12,8) > 0, qbo_item_id, active`. New:
- `upc text` — barcode; unique `(brewery_id, upc)` where not null.
- `keg_size keg_size`, `container_source keg_container_source`, `keg_pool_id → keg_pools`.
- check **(impl)**: `package_type <> 'keg'` ⇒ `keg_size` and `container_source` are null; kegs
  may leave them unset until slice 5 (the slice-1A tests create bare keg SKUs).
  `container_source in ('owned_fleet','per_fill_rental')` ⇔ `keg_pool_id is not null`.
  One-way kegs need no pool: they are a `sku_bom` line.
- unique `(product_id, name)`; idx `(brewery_id, product_id)`.
RLS: `staff_read`; buyers read `portal_sku_prices`, with no customer policy on
the base table (#788).

### `price_lists` — + `unique (brewery_id, name)`
### `price_list_items` — + `srp_cents int check (>= 0)` (suggested retail, nullable) **· superseded by `2026-09-07-mgr-pricing-grid-naming.md` (`channel_prices`)**
pk `(price_list_id, sku_id)`, both composite. RLS: `staff_all`, `customer_own_prices`.

### `sku_bom` — new (slice 5 packaging BOM) **· superseded by §16.12 (`format_bom`)**
`sku_id → skus, material_id → materials, qty_per_unit numeric check (> 0)` (in the
material's `base_uom`, per single SKU unit). pk `(sku_id, material_id)`. idx `(material_id)`.

## 4. FG ledger

### `locations` — gains a `storage` kind and a `bins` child (2026-09-06)

`bins (id, brewery_id, location_id, name, for_taproom, created_at)`, `unique (location_id, name)`, seeded Walk-in / Cold / Dry by `create_location`; `delete_bin` keeps at least one and refuses a bin with ledger history. Ledgers reference `(bin_id, location_id, brewery_id)` so a bin is structurally one of its location's.
### `inventory_movements` — unchanged semantics; `lot_id` becomes a real FK
All existing columns, `removal_shape` check, `bbl` trigger, revoke, indexes, and
policies carried forward verbatim. `lot_id → lots` composite FK added after `lots` exists
(nullable). `ref uuid` stays (order id / pos sale id / run id; typed context lives on the
domain row's `movement_id`).
`dest_country text` (ISO alpha-2, nullable): the destination of an export sale
removal outside the US. `removal_shape` makes a `sale_removal` name exactly one
of `dest_state` and `dest_country`, a country only when `tax_treatment =
'export'`, and no other movement type a country. `ship_order_impl` writes it
from the ship-to's country and refuses a non-export order to a foreign ship-to
(`20261016100600_export_destination.sql`).
`occurred_on date not null` is the frozen brewery-local effective date. A before-insert
trigger defaults it to the local date of `created_at`; `close_packaging_run` sets it
to Packaged on, `ship_order` to Shipped on, and `record_inventory_movement` to an
adjustment's Counted on. Reports bucket by it. Existing rows retain their insert-time local
date, so historical reports do not move. Later timezone changes do not re-bucket them.

**FG correction identity (resolved):** `inventory_movements.compensates_id`
links a compensating row to its original (a composite FK, unique per original).
`reverse_inventory_movement` reverses one standalone `adjustment`, `loss`,
`depletion`, `destruction`, `sample` or `festival_removal` with an exact linked
opposite entry, which reports count on the day it is saved; see
`2026-09-09-program12-completion-and-count-correction.md`. Compound movements
and counts keep their own correction owner. **SCHEMA-GATE remains** for a
generic reversal of `sale_removal`, `opening_balance`, `production_in` and
`return_in`: those still need legal sign/type rules and report-generator
semantics before any command reverses them.

### `lots` — new (slice 5)
`packaging_run_id → packaging_runs unique not null` (1:1), `product_id → products`,
`code text`, `packaged_on date not null`, `best_by date`. unique `(brewery_id, code)`.
Recall = `inventory_movements where lot_id = …`. FK added after `packaging_runs`.

### `allocations` — unchanged columns; `ref` gains a trigger
`ref uuid` is polymorphic (`order_line_id` | `location_id`), which the existing test uses.
Rather than rename, `before insert or update` trigger `validate_allocation_ref()` asserts
the referenced `order_lines`/`locations` row exists in the same `brewery_id`. idx
`(brewery_id, sku_id) where status='open'` unchanged; add `(ref)`.

### `taproom_pars` — unchanged

**Taproom count observations (shipped):** `taproom_counts` (the count
occurrence) and `taproom_count_lines` (per-SKU `qty_before` and `qty_counted`,
linked to any resulting movement) are in `00001_baseline.sql`. The registered commands
are `get_taproom_count_snapshot`, `get_taproom_count`, `list_taproom_counts`,
`record_taproom_count` and `correct_taproom_count` (`lib/commands/taproom.ts`).
The design is in `2026-09-08-mgr-taproom-role-rls.md` and
`2026-09-09-program12-completion-and-count-correction.md`. Shortages post
exact-lot depletion whether or not Square is connected (§16.15).

### Views
- `on_hand` sums the ledger by SKU/location. `atp` subtracts all open reservations
  from global SKU on-hand, including reserved SKUs with no movement history (zero on-hand).
- `taproom_replenishment` — taproom on-hand vs `taproom_pars`, `suggested_qty = greatest(par − on_hand, 0)`.
- `lot_on_hand` — `sum(qty)` by `(brewery_id, lot_id, sku_id, location_id)`.

## 5. Orders, shipments, invoices

### `orders`
`order_no bigint` (trigger), `kind order_kind default 'wholesale'`, `status order_status
default 'draft'`, `customer_id → customers`, `ship_to_id` (FK `(ship_to_id, customer_id,
brewery_id) → ship_tos (id, customer_id, brewery_id)` so a ship-to always belongs to the
order's customer), `from_location_id → locations not null` (where removals post),
`to_location_id → locations`, `price_list_id → price_lists` (snapshot of the list used),
`requested_ship_date date`, `po_number text`, `note text`, `created_by`, `shipped_at`,
`pickup boolean not null default false` (wholesale only, `orders_pickup_wholesale`):
the customer collects it, so its shipment is never routed and `ship_order`
refuses `on_delivery` invoicing for it; it still names a ship-to for TTB
(`20261016100200_pickup_orders.sql`).
- check: `kind='wholesale'` ⇒ `customer_id, ship_to_id not null and to_location_id is null`;
  `kind='taproom_transfer'` ⇒ `to_location_id not null and customer_id, ship_to_id null`.
- unique `(brewery_id, order_no)`. idx `(brewery_id, status, requested_ship_date)`,
  `(customer_id, created_at desc)`.
- RLS: staff lifecycle paths and customer reads remain separate. Buyers read
  `portal_orders`; the base table has no customer policy (#788). Customer writes
  happen only inside the definer `portal_create_order` / `update_draft_order` /
  `submit_order` RPCs, which assert the caller's customer membership and act
  only on that customer's wholesale order; app roles hold no table DML.

**Portal fulfillment source:** `breweries.portal_fulfillment_location_id` is a
brewery-scoped `(location_id, brewery_id)` FK. Admin-only
`set_portal_fulfillment_source` accepts only a same-brewery warehouse.
`portal_create_order` and `portal_update_draft_order` derive that source at
execution time and fail closed when it is unset or invalid; they never choose a
first warehouse. Customers need no direct read of the source location: the
definer RPC resolves it server-side.

### `order_lines`
`order_id → orders, sku_id → skus, qty_ordered numeric > 0, qty_picked numeric >= 0,
qty_shipped numeric >= 0 check (<= qty_ordered), unit_price_cents int >= 0` (snapshot),
`short_reason text`, `one_way_fee_cents int check (null or > 0)`: the order's
channel one-way keg fee, stamped by an insert trigger when a one-way keg line is
saved (a draft save re-inserts its lines) and fixed once submitted, null
otherwise or at $0; both invoice writers read it,
so a later fee change does not move the line or the invoice
(`20261117190000_channel_one_way_keg_fee.sql`).
unique `(order_id, sku_id)`. idx `(sku_id)`. RLS: no
customer policy; buyers read lines inlined in `portal_orders` (#788); customer
line replacement happens only through the definer portal/draft RPCs on a draft
order. Remainder after ship is
always cancelled (decision): no backorder columns.

### `shipments`
`order_id → orders unique` (one shipment per order; short-ship cancels the remainder),
`shipped_at timestamptz not null default now()`, `carrier text`, `tracking text`,
`created_by`. Ship command writes `sale_removal`/`taproom_transfer` movements with
`ref = order_id`, fulfils/releases allocations, and advances the order in the same
transaction. Ordinary shipping also creates the invoice. Self-delivery defers that
invoice until `confirm_delivery`; it does not defer or repeat shipment/removal effects. Route
stops reference shipments (§13). RLS: `staff_all`; `P-customer` select via the order.

**Implemented invoice timing:** `shipments.invoice_timing` persists the reviewed
`now` or `on_delivery` intent at ship time. `confirm_delivery` creates an invoice
only for a shipment carrying `on_delivery`; it never repeats stock movements.
Never infer timing from `carrier`, `tracking`, or later route membership.
This is a fulfillment mode, not a workflow status.

### `invoices`
`invoice_no bigint` (trigger), `kind invoice_kind`, `customer_id → customers`,
`shipment_id → shipments unique` (null for credit memos), `issued_on date`, `due_on date`,
with an insert trigger freezing customer terms at issue date + 0/15/30 days unless
an explicit due date is supplied. Credit memos have no inferred due date. Historical
null dates use current customer terms because issue-time terms were not stored.
`qbo_invoice_id text`, `qbo_sync_status default 'pending'`, `qbo_sync_error text`,
`qbo_idempotency_key uuid not null default gen_random_uuid() unique`,
`qbo_tax_cents int`, `qbo_total_cents int`, `qbo_balance_cents int`, `paid_at timestamptz`
(all five QBO fields written only by the sync job; tax is QBO's — decision). For an
invoice whose balance MGR's ledger owns, `paid_at` is also written by
`record_invoice_payment` (paid in full) and `void_invoice_payment` (back below the
total); see `invoice_payments` below (#1045). unique
`(brewery_id, invoice_no)`. idx `(customer_id, issued_on desc)`, `(brewery_id,
qbo_sync_status) where qbo_sync_status <> 'pushed'`. RLS: `staff_all`; `P-customer` select.
`qbo_idempotency_key` is the stable external request identity, not durable intent storage.
QBO create remains blocked until its slice defines how the exact outbound payload is saved
before POST and replayed with this same key; this pass deliberately adds no storage shape.

### `invoice_lines`
`invoice_id → invoices, kind invoice_line_kind, sku_id → skus, order_line_id →
order_lines, keg_pool_id → keg_pools, keg_size, description text not null, qty numeric
not null <> 0, unit_price_cents int not null, amount_cents int generated always as
(round(qty * unit_price_cents))`.
- check: `kind='sku'` ⇒ `sku_id not null`; `kind in ('keg_deposit','keg_deposit_refund')`
  ⇒ `keg_pool_id and keg_size not null`; refunds have `qty < 0`.
- idx `(invoice_id)`, `(keg_pool_id) where keg_pool_id is not null`.

### `invoice_payments` — ledger (#1045, 2026-10-22)
Payments received outside QuickBooks, for an invoice QuickBooks never received.
`invoice_id → invoices, amount_cents int not null > 0, received_on date not null,
method text not null check (in 'cash','check','ach','other')` (mirrored by
`PAYMENT_METHODS`; no enum type), `reference text` (null, or 1–200 non-blank
characters), `recorded_by → auth.users not null, recorded_at timestamptz`.
idx `(brewery_id, invoice_id)`. Written only by `record_invoice_payment` (Admin, Sales).
Plan: `docs/plans/invoice-local-payments.md`.

### `invoice_payment_voids` — ledger (#1045, 2026-10-22)
One row per voided payment: `payment_id → invoice_payments, reason text not null`
(1–500 non-blank characters), `voided_by → auth.users not null, voided_at timestamptz`.
unique `(brewery_id, payment_id)`: a payment is voided at most once. Written only by
`void_invoice_payment` (Admin, Sales). A payment is voided when a void row names it;
the payment row is never changed, as `inventory_movements.compensates_id` points at
the row it reverses.

Both tables: append-only. The `immutable_history` trigger
(`private.preserve_invoice_payment_history`, a copy of
`preserve_reporting_basis_history`) refuses every update and delete. Grants:
`authenticated` select only; `service_role` none. RLS: `staff_read` select for
Admin, Sales and Warehouse, the roles of `get_invoice` and `list_invoices`.
Those reads take each invoice's pending and successful QuickBooks pushes from
`invoice_push_facts(p_brewery, p_invoices)` (security definer, the same three
roles): `qbo_pushes` is readable by Admin and Sales only, and Warehouse must not
read a pending or earlier-pushed invoice as ledger-owned.

`service_role` cannot select `invoice_totals` since #1045: the view is
`security_invoker` and reads `invoice_payments`. No service path reads it.

### Views
- `invoice_totals` — `subtotal_cents = sum(amount_cents)` per invoice, plus the QBO columns,
  plus `local_paid_cents` (unvoided `invoice_payments`; `collected_cents` stays QBO cash only).
- `keg_deposit_balances` — per `(customer_id, keg_pool_id, keg_size)`: sum of deposit
  lines − refunds, in cents and in kegs.

## 6. Integrations

### `qbo_connections`
connection `id`, pk `brewery_id`, `realm_id text not null`,
`access_expires_at`, `refresh_expires_at`, `connected_by`, `updated_at`,
`qbo_one_way_fee_item_id text` (the QuickBooks item one-way keg fee lines push
to; a push with a fee line and no mapping is refused); no
credential columns. RLS: integration operators (`admin`/`sales`) may read their
brewery's non-secret metadata. `connect_qbo` owns OAuth completion/upsert through
the narrow integration-client exception; `get_qbo_connection` returns
health/realm/timestamps only. Invoice mapping/push is unavailable until that
health read is connected.

### `pos_connections`
`provider text not null default 'square' check provider='square'`, `merchant_id`,
`expires_at`, `connected_by`, `updated_at`; no credential columns. One Square
connection is allowed per `(brewery_id, provider)`. RLS: integration-operator
metadata read.

`private.integration_tokens` owns `access_token` and `refresh_token`, keyed by
`(brewery_id, provider)` and bound to the concrete public `connection_id`, with
RLS/no browser grants in an unexposed schema. Deletes always purge credentials;
guarded updates purge only when the brewery key or external identity actually
changes (QBO `id`/realm, Square `id`/provider/merchant), so no-op metadata updates
retain the current token row. Empty-search-path service-role RPCs recheck the
actor's current `admin`/`sales` membership and the exact connection in the same
token statement; the RLS-checking server boundary is their only application caller.

### `pos_locations`
`connection_id → pos_connections, external_location_id text, location_id → locations`.
pk `(connection_id, external_location_id)`.

### `pos_item_mappings` · variation-level, expected-only (§16.15/16.16)
`connection_id → pos_connections, external_item_id text, external_item_name text`,
plus exactly one of a brand-owned poured `format_id`, a packaged `sku_id`, or
human-set `ignored = true`. Primary key `(connection_id, external_item_id)`.
Unmapped means no row; there is no fractional packaged-SKU depletion ratio.

### `pos_sales`
Immutable raw facts: connection, required order ID and order-line UID, optional
catalog variation ID and external location ID, original `sold_at`, positive
quantity, gross cents, ingestion time, and source version. Unique
`(connection_id, external_order_id, external_line_id)`; a new version is not
another additive sale. Update/delete/truncate are denied even to the service
role. There is no movement link or unposted index. Program 14 owns ingestion,
explicit revisions/returns and durable sync; none is available yet.

### `pos_sale_expectations` and `pos_sales_coverage`
One immutable serving interpretation per sale, with tenant-safe references to
location, brand, format and optional packaged SKU; frozen serving ounces and
expected BBL. The private ungranted reconciliation helper resolves and locks the
current mapping/volume once. Coverage separately records complete or incomplete
source/location observation windows, including explicit complete empty windows.
See §16.15 for period selection, gaps, exclusions and remap limitations.

### View `pos_unmapped_items`
Distinct `(brewery_id, connection_id, external_item_id)` from raw sales without a
mapping. A human-ignored mapping is not unmapped.

## 7. Materials and purchasing

### `vendors`
`name text, contact_name, email, phone, address text, payment_terms text default 'net30',
lead_time_days int >= 0, qbo_vendor_id text, active bool default true`. unique `(brewery_id, name)`.
Lead time is the vendor's, not the material's (2026-09-07 purchasing spec §3): the
observed `ordered_on → received_on` dates are keyed by the PO's vendor.

### `materials`
`name, category material_category, base_uom uom, purchase_uom uom, purchase_uom_factor
numeric > 0 default 1` (base units per purchase unit: a 50 lb bag = `each`→`lb`, 50),
`lot_tracked bool default false`, `default_vendor_id → vendors`,
`reorder_point numeric` (base uom), `active bool`,
`extract_potential numeric` (SG-style, 1.037 = 37 PPG; recipe gravity reads it),
`alpha_acid numeric(5,2) check (> 0 and <= 30)` (percent, as on the bag; recipe
IBU reads it), `pack_name text` (the word one purchase unit is sold by, checked
against bag, sack, box, bottle, pitch, pail, drum, tote; null reads the pack as
its size). unique `(brewery_id, name)`.

### `material_lots`
`material_id → materials, lot_code text, vendor_id → vendors, received_on date, best_by
date`. unique `(material_id, lot_code)`; `unique (id, material_id, brewery_id)` so a
movement's lot must belong to its material.

### `material_movements` — ledger
`material_id, location_id → locations not null, bin_id → bins (composite) not null` (2026-09-06), `lot_id, qty numeric <> 0` (base uom, signed), `type
material_movement_type, unit_cost_cents int` (receipts only), `note, created_by`.
- FK `(material_id, brewery_id) → materials`; FK `(lot_id, material_id, brewery_id) →
  material_lots (id, material_id, brewery_id)`.
- Lot rule (decision): `before insert` trigger `enforce_material_lot()` — if
  `materials.lot_tracked` then `lot_id` must be not null for every type except
  `opening_balance`; if not `lot_tracked` then `lot_id` must be null. Receipts on tracked
  materials name the lot they create (`receipt_lines` creates the lot first, same
  transaction). Tested by writing to the live DB.
- Sign check by type: `receipt, opening_balance, return_to_stock ⇒ qty > 0`;
  `consumption, loss ⇒ qty < 0`; `adjustment, count_adjustment` either.
- idx `(brewery_id, material_id)`, `(brewery_id, material_id, lot_id) where lot_id is not
  null`, `(brewery_id, created_at)`.

### `material_contracts`
`vendor_id → vendors, material_id → materials, contract_no text, qty_committed numeric
> 0` (purchase uom), `unit_cost_cents int, starts_on date, ends_on date`. idx
`(material_id)`.

### `purchase_orders`

`closed_at`, `closed_by`, and `close_reason` record cancellation or short closure together. Cancellation uses `cancelled`; short closure uses `received`. A closed header makes every line's `qty_open` zero without altering counted receipts or stock. Receipt corrections retain the closed status.
`po_no bigint` (trigger), `vendor_id → vendors, status po_status default 'draft',
ordered_on date, expected_on date, note, created_by`. unique `(brewery_id, po_no)`. idx
`(brewery_id, status, expected_on)`. `received`/`partially_received` are set by the
`receipt_lines` trigger (compare `sum(qty_counted)` to `qty_ordered` per line);
`draft/sent/cancelled` by commands.

### `purchase_order_lines`
`po_id → purchase_orders, material_id → materials, qty_ordered numeric > 0` (purchase
uom), `unit_cost_cents numeric` (cents; a fraction of a cent allowed), `contract_id → material_contracts` (drawdown),
`expected_lot_code text`, `seq bigint identity`. idx `(po_id)`, `(material_id)`, `(contract_id)`.
- `seq` is the order the lines were entered in: the database numbers each row at
  insert and readers order by it. `receipt_lines` and `stock_transfer_lines` carry
  the same column for the same reason.
- `expected_lot_code` is the lot the vendor named when the order was placed — a
  contracted hop lot or crop year — and is advisory only. It creates no
  `material_lots` row and posts nothing. Receiving prefills its lot input from it,
  but what the receiver reads off the arriving package is what creates the lot.
  Null whenever the vendor did not name one, and meaningless on a material that is
  not `lot_tracked`. The line is the only home for it: `material_contracts` carries
  no lot code, because the ordinary order is placed against no contract at all, and
  a vendor may name a lot without one. A contracted line is typed like any other,
  so nothing has to reconcile a line against a lot held somewhere else.

### `receipts`
`po_id → purchase_orders, received_on date, received_by, note`. idx `(po_id)`.

### `receipt_lines`
`receipt_id → receipts, po_line_id → purchase_order_lines, qty_expected numeric >= 0,
qty_counted numeric >= 0, variance numeric generated (qty_counted − qty_expected),
lot_id → material_lots, movement_id → material_movements unique, seq bigint identity`
(entry order, as on `purchase_order_lines`). Only counted qty
posts: the receive command inserts the movement with `qty = qty_counted *
purchase_uom_factor` and links it; `after insert` trigger updates PO status. Discrepancy
view = `variance <> 0`. idx `(po_line_id)`.
- Lot substitution is reported, never blocked: a receipt whose lot differs from the
  line's `expected_lot_code` is still a valid receipt. The two are compared
  normalized (case-folded, non-alphanumerics stripped) so `2026-cit-77` and
  `2026 CIT 77` are one lot and only a genuine substitution reads as one. That
  normalization is one shared function called by the receive RPC and by every read
  that reports a substitution, never re-derived in SQL or on a client: a second
  copy written as `lower(trim(…))` puts punctuation back to reading as a
  substitution, which is the whole failure this rule exists to prevent. Both codes
  are stored exactly as typed; normalizing is for comparison, never for what is
  written.

### `material_counts` / `material_count_lines`
Counts: `location_id, bin_id` (a count is taken at one bin; on hand is compared and adjusted there), `counted_on date, counted_by, note`. Lines: `count_id, material_id, lot_id
(composite as above), qty_expected numeric` (snapshot at count), `qty_counted numeric >=
0, movement_id → material_movements unique` (the `count_adjustment`, null when no
variance; a shortage split across lots is one line per lot). idx `(count_id)`, `(material_id)`.

### Views
- `material_on_hand` — `sum(qty)` by `(brewery_id, material_id)`; `material_lot_on_hand`
  by lot (FIFO assist: order by `received_on`).
- `material_on_order` — open PO lines: `qty_ordered * factor − received` per material.
- `material_last_cost` — latest receipt `unit_cost_cents` per material.
- `contract_balances` — committed − ordered against the contract.
- `material_requirements` — union of planned batch needs (recipe × `planned_bbl`, for
  batches with `brewed_on is null`), the brew-day ingredients of turns with ingredients
  pending (recipe × that turn's `initial_bbl`), and planned packaging needs (`packaging_run_outputs.
  qty_planned × sku_bom`, for runs with `closed_at is null`); `short = required − on_hand
  − on_order`.

## 8. Recipes

### `recipes`
`product_id → products` (nullable — dev before a product exists), `name text`, `note`.
unique `(brewery_id, name)`.

### `recipe_versions` — immutable
`recipe_id → recipes, version int, target_og_plato numeric(5,2), target_fg_plato numeric(5,2),
target_abv numeric(4,2), target_ibu numeric(5,1), boil_minutes int, note text,
created_by`, `batch_bbl numeric(10,3) check (> 0)` (the batch this version is
written for; null means none, and ingredient amounts stay per bbl either way).
unique `(recipe_id, version)`. Revoke update/delete.

### `recipe_ingredients` — immutable
`recipe_version_id → recipe_versions, material_id → materials, per_bbl_qty numeric > 0`
(base uom per bbl; scaled at brew time), `stage ingredient_stage, timing_minutes int,
sort int`, `extract_snapshot numeric` and `alpha_snapshot numeric(5,2)` (the
material's `extract_potential` and `alpha_acid` when the version was saved, so a
material edit moves no saved version's gravity or IBU). idx `(recipe_version_id)`,
`(material_id)`. Revoke update/delete.

### View `recipe_version_costs` — `sum(per_bbl_qty × cost)` per bbl, where cost is `material_last_cost`, else the typed `materials.purchase_unit_cost_cents / purchase_uom_factor` (`docs/plans/material-price.md`).

## 9. Production (batches + cellar)

### `vessels`
`name, kind vessel_kind, capacity_bbl numeric > 0, active bool`. **No status column**
(decision). `active = false` is a retired vessel: `delete_vessel` retires one with
occupancy history instead of deleting it, and no new occupancy may open in it. Name is
unique `(brewery_id, name) where active`, so a retired name is free again.

### `batches`
`batch_no bigint` (trigger), `intended_brand_id → brands` nullable, `recipe_version_id →
recipe_versions, planned_on date not null, planned_bbl numeric > 0, brewed_on date,
closed_at timestamptz, completion_adjustment_id → volume_adjustments nullable unique,
note, created_by`. State is derived: planned (`brewed_on null`),
active (open occupancy), closed. unique `(brewery_id, batch_no)`. idx `(brewery_id,
planned_on)`, `(intended_brand_id)`.

### `vessel_occupancies`
`vessel_id → vessels, batch_id → batches, started_at timestamptz not null, ended_at
timestamptz, initial_bbl numeric >= 0` (wort/beer put in directly; 0 when filled by
transfer). Exclusion: `exclude using gist (vessel_id with =, tstzrange(started_at,
ended_at) with &&)` — one open occupancy per vessel; blends are transfers *into* an
occupancy, so the trail is in `transfers`. Lot trace reports member batches and stored transfer facts, not proportional shares. `private.lot_lineage` walks incoming transfers before the packaging run closes, tightening the cutoff to each upstream outgoing transfer time. `trace_lot_sources` and the forward `trace_batch_lots` recall lookup share that walk; later arrivals are excluded. idx `(batch_id)`, `(brewery_id) where ended_at
is null`.

### `transfers` — ledger
`from_occupancy_id → vessel_occupancies, to_occupancy_id → vessel_occupancies, bbl
numeric > 0, loss_bbl numeric >= 0 default 0, at timestamptz, note, created_by`. check
`from <> to`. The transfer's contemporaneous loss is represented once, as a generic
`volume_adjustments` loss row (`affects_occupancy`) on the source occupancy; `loss_bbl`
is always 0 (#485, so the loss can be reattributed and the report has one source). A transfer to an empty
vessel first creates its target occupancy with `initial_bbl = 0` in the same function;
after appending the transfer, that function sets the source occupancy's `ended_at` only
when its derived remainder is zero. A transfer into an existing compatible occupancy
reuses it. These dependent rows are one RPC; no vessel status column or ledger mutation
is involved. idx on both occupancy columns.

### `volume_adjustments` — ledger
`occupancy_id → vessel_occupancies, bbl unconstrained numeric` with finite, nonzero and
at-most-eight-decimal checks, `reason volume_adjustment_reason`, nullable
`removal_class cellar_removal_class`, frozen `tax_treatment` / `dest_state`,
`affects_occupancy bool`, at, nullable `occurred_on date`, note, created_by. The removal
reports date a row by `occurred_on`, or by the day it was recorded when that is null.
`complete_batch` and `record_cellar_loss` set `occurred_on` when the completion or
remaining transfer loss is dated on an earlier day. Existing negative loss and dump rows map
to loss and destruction; signed gain/measurement rows remain unclassified. Sample
requires a two-letter state, Taproom freezes tax from the tenant channel whose immutable
`system_code='taproom'`, and loss/destruction carry neither.

`complete_batch` is implemented as one Admin/Brewer RPC. Its shared calculation covers
every occupancy whose stored batch identity matches, cross-batch transfer boundaries,
signed physical gain/measurement adjustments, classified cellar removals (transfer
losses among them), and frozen positive production movements from closed runs. It refuses missing,
unbrewed or already-completed batches, missing occupancy, nonpositive baselines, open
packaging runs and negative residuals (and, per #808, beer still in open tanks unless the
caller confirms the named volume). It closes all still-open scoped occupancies at one
valid timestamp (now, or the last instant of an earlier day given as `p_on`) and appends one nonphysical generic-loss root only when the residual is
at least `greatest(0.05, baseline * 0.005)`. A deferred same-tenant reciprocal constraint
proves that root is referenced by exactly one completed batch and belongs to that batch's
occupancy scope. Nonphysical rows do not change `occupancy_volumes`; all other adjustment
rows do. No update/delete or application/service insert is permitted.

`volume_adjustment_reclassifications` is the append-only allocation ledger: tenant,
source completion adjustment, positive finite at-most-eight-decimal BBL, target class,
frozen tax/state, actor, and audit time. A source may have several partial allocations.
Each allocation owns exactly two nonphysical `volume_adjustments` through
`reclassification_id` plus `reverse | replacement`: an equal positive generic-loss
reversal and negative target replacement. Immediate tenant-safe foreign keys and a
deferred reciprocal graph check prove the root, source occupancy, brewery, signs,
amount, class, tax, state, and exactly-two-leg shape. The same graph limits total
allocations to the root. Neither application nor service roles can mutate either
append-only table directly.

### `fermentation_readings`
`batch_id → batches (required), occupancy_id (optional), at timestamptz, temp_f
numeric(5,1), ph numeric(4,2), gravity_plato numeric(5,2), note, created_by`. Manual
entry only (decision). A set occupancy must hold the batch: composite FK
`(occupancy_id, batch_id, brewery_id) → vessel_occupancies (id, batch_id, brewery_id)`.
A batch-only reading is imported history or a reading with no tank; live readings
always name the tank, so "reading due" stays per tank. idx `(occupancy_id, at)`,
`(batch_id, at)`. Staff only. A reading is corrected only by a void (below). `brew_records.occupancy_id` is
optional on the same composite FK; only `record_historical_batch` writes a tankless
record (`20261014100300_history_without_tanks.sql`).

### `fermentation_reading_voids`
One row per voided reading: the reading's own id and columns, plus `reason text not
null` (≤ 500 characters), `voided_by, voided_at`. `void_fermentation_reading` MOVES
the row here from `fermentation_readings`, so no reader of that table can count a
voided reading by forgetting a filter. A replacement is a new
`fermentation_readings` row at the same time and tank, which is how a completed
batch is corrected. Never changed after that. Only the reading log
(`list_fermentation_readings({ voided: true })`) reads it. Select for staff; no
other grant.

### `batch_additions`
`batch_id → batches, occupancy_id → vessel_occupancies, recipe_ingredient_id →
recipe_ingredients, stage ingredient_stage, at timestamptz, movement_id →
material_movements unique not null`. Trigger asserts the movement `type =
'consumption'`. idx `(batch_id)`.

### View `occupancy_volumes`
`initial_bbl + transfers_in − transfers_out + adjustments (transfer losses among them) − bbl_drawn
by closed packaging runs` per occupancy, where only adjustments with
`affects_occupancy=true` change physical volume; `vessel_contents` joins open occupancies to
vessels (this replaces a vessel status column).

## 10. Packaging

### `packaging_runs`
`run_no bigint` (trigger), `occupancy_id → vessel_occupancies not null` (exactly one —
decision), `planned_on date not null, started_at, closed_at, bbl_drawn numeric >= 0`
(recorded at close), `note, created_by`. State derived from timestamps. unique
`(brewery_id, run_no)`. idx `(brewery_id, planned_on)`, `(occupancy_id)`. Close command,
in one transaction: sets `closed_at, bbl_drawn`; inserts the `lots` row; inserts
`production_in` movements per output (with `lot_id`); inserts consumption/return/loss
material movements. Owned-keg fills are FG inventory, not keg events (§12).
`schedule_packaging_run` creates the run plus all planned output rows in one
function; the client never inserts the parent and planned outputs separately. `batch_id → batches`
(optional) names the batch of a tankless historical run: a started or closed run needs
`occupancy_id` **or** `batch_id`. Only `record_historical_packaging_run` sets it, for a
historical batch before `books_opened_on`: a closed run, outputs with `qty_actual` and no
`movement_id`, and a lot, with no stock (`20261014100400_historical_packaging.sql`). Lot
trace falls back to it when the run has no tank.

### `packaging_run_outputs`
`unit_cost_cents numeric >= 0` is nullable and frozen at packaging close per run/SKU. Null means uncosted; old runs are not backfilled. Ingredient costs use consumed lot receipts (ordered by `material_receipt_costs`, which `material_last_cost` also reads) and the batch knockout volume summed from current brew-record revisions; standard BOM costs exclude packaging loss. `sku_inventory_value` is a security-invoker current-stock valuation view per SKU, and `inventory_value` sums it to one row per brewery. Admin/Sales command permission hides value in other role screens; staff table/view access is unchanged.
`run_id → packaging_runs, sku_id → skus, qty_planned numeric >= 0, qty_actual numeric
>= 0, movement_id → inventory_movements unique`. unique `(run_id, sku_id)`. Yield view
below.

### `packaging_run_consumptions`
`run_id → packaging_runs, movement_id → material_movements unique not null`. The
movement's `type` says consumed / `return_to_stock` / `loss`. idx `(run_id)`.

### Views
- `packaging_run_requirements` — per open run × `sku_bom`: `required, on_hand, on_order,
  short`. The pre-run checklist.
- `packaging_run_yields` — `bbl_packaged = sum(linked output inventory movements.bbl)` for closed runs only,
  `loss_bbl = bbl_drawn − bbl_packaged`. These committed movement volumes stay frozen
  when a format changes; open-run requirements still use the current plan.

## 11. Compliance

### `product_approvals`
`product_id → products, kind approval_kind, ttb_id text not null, approved_on date,
expires_on date, note`. unique `(product_id, kind, ttb_id)`.

### `state_registrations`
`product_id → products, state, registration_no text, approved_on, expires_on`. unique
`(product_id, state)`.

### `brewery_state_licenses`
`state, kind text not null` ('supplier', 'dtc', …), `license_no text, expires_on, note`.
unique `(brewery_id, state, kind)`. Destination-state supplier registrations (OH, WI …).

### `report_filings`
`jurisdiction text not null` (`'TTB'`, `'US-PA'`, `'US-OH'` — check `^[A-Z-]+$`),
`period_start date, period_end date, figures jsonb not null, filed_at timestamptz,
filed_by, note`. unique `(brewery_id, jurisdiction, period_start, period_end)`. The
ledger stays recomputable; this is the snapshot that was actually filed (decision).
Report generators are code, not schema; CBMA rates are code (§14).
Finished-goods figures bucket by `inventory_movements.occurred_on`; cellar removals
still bucket by `volume_adjustments.created_at`. `file_compliance_report` takes the
cellar workflow lock, serializing filing with packaging closes.
Generated figures keep `removals` as the one additive filing total and expose
`cellarRemovals` only as an explanatory breakdown. Signed reclassification legs post in
their actual creation period. A nonzero direct-cellar Taproom amount files once, as a
removal under its frozen Taproom tax treatment (#816);
existing `report_filings.figures` snapshots remain immutable.

### Reporting-basis correction history
`reporting_basis_corrections` stores the immutable old/new nullable books-opened
dates, `corrected_by`, `corrected_at`, and reason. Admin alone calls
`correct_reporting_basis` after filing, with the expected current basis and a
request ID. It shares the filing/setter cellar gate, then freezes the inventory
ledger while comparing each filed period's before/after report figures.
`report_basis_amendments` links every changed or newly invalidated filed period
to that correction, retaining its before/after figures. Composite tenant FKs
prevent cross-brewery links. Both tables are append-only with Admin/Sales reads;
their presence derives the permanent **Needs amendment** flag. Original filed
snapshots never change, and external amended filings are not transmitted by MGR.


## 12. Kegs (owned / leased / pay-per-fill fleets)

### `keg_pools`
`name, kind keg_pool_kind, vendor_id → vendors, per_fill_cents int, deposit_cents int
not null default 0, contract_note text, active bool`. check: `kind = 'owned'` ⇔
`vendor_id is null`; `kind = 'pay_per_fill'` ⇒ `per_fill_cents not null`. unique
`(brewery_id, name)`.

### `keg_events` — ledger (counts, not serials)
`pool_id → keg_pools, keg_size keg_size, location_id → locations not null, bin_id → bins
(composite) not null` (2026-09-06), `qty int > 0, reason keg_event_reason,
customer_id → customers, shipment_id → shipments, at timestamptz, note, created_by`.
- check: `shipped, returned ⇒ customer_id not null`; `acquired, retired ⇒ customer_id
  null`; `lost, found` either (lost at a customer vs. at the brewery).
- idx `(brewery_id, pool_id, keg_size, location_id, bin_id)`, `(customer_id) where customer_id is not null`,
  `(shipment_id)`.
Fill = FG `production_in` of a keg SKU; empty-at-brewery is derived, never stored:
`fleet_total − at_customers − filled_on_hand`.
**Physical keg events (owner amendment 2026-10-11, #815).**
`ship_order` posts Shipped events for returnable keg lines. Full kegs returned with
beer post Returned at the beer's return bin. Both events link to the shipment. Internal shipped order-event payload freezes
`keg_shells` per order line: SKU, physical pool, size, and shipped quantity.
Returns use that snapshot rather than mutable SKU configuration or financial
deposit lines. Buyer event projections continue to exclude payload.
Deposit-only refunds and later empty pickups remain separate records; later
empties use `record_keg_event`. Historical shipments without automatic Shipped
shells post no automatic Returned event. Automatic shipping may overdraw shells,
which warns on Shipment done and flags the pool/size/location on Keg fleet. The
shipped payload saves each shortfall as `{ pool, keg_size, location, short }`;
Keg fleet reads the same shape from the `keg_location_shortages` view.
Manual events, transfers, and bin moves retain their negative-balance guards.

### Views
- `keg_fleet_totals` — per `(pool, size)`: `acquired − retired − lost + found`.
- `keg_customer_balances` — per `(customer, pool, size)`: `shipped − returned − lost@customer`.
- `keg_loss_rates` — lost / shipped per pool over trailing 12 months.
- `keg_location_shortages` — per `(pool, size, location)` whose bins net below zero in `keg_bin_on_hand`; Keg fleet flags each.

## 13. Deliveries (self-distribution)

### `routes`
`name text, delivery_date date not null, driver_user_id uuid references auth.users,
vehicle text, departed_at, returned_at, note`. idx `(brewery_id, delivery_date)`.

### `deliveries`
`route_id → routes, shipment_id → shipments unique, stop_no int, delivered_at
timestamptz, signed_by text, note`. unique `(route_id, stop_no)`. Truck load is derived
from the route's shipments' order lines (`route_loads`); load checkmarks are transient UI,
with no persisted loaded, priority, or delivery status. `confirm_delivery` sets `delivered_at`
and `signed_by` and creates the invoice in one function. It references the shipment that
the earlier ship command already created and never ships, changes the order, or writes
removal rows again. It must also reject a shipment that lacks the persisted
invoice-on-delivery intent from §5. RLS: `staff_all`; `P-customer` select via the
shipment's order.

## 14. Open choices (decisions doc silent; conservative option taken)

1. ~~`staff_role` stays `admin, sales, warehouse`~~ — resolved: `brewer` added.
2. **`order_status`** stops at `shipped`; "invoiced"/"paid" are read from `invoices`
   (`shipment_id`, `paid_at`) — resolved 2026-08-31: product spec updated to match.
3. **Keg deposits** are `invoice_lines` (`keg_deposit` / `keg_deposit_refund`) with
   `keg_pool_id + keg_size`, not order lines; balance is a view. Alternative was a
   `keg_deposits` ledger.
4. **QBO/Square tokens** live only in unexposed `private.integration_tokens`, keyed
   by brewery/provider and bound to a concrete connection identity. Deletes and
   actual identity/tenant-key changes purge credentials; no-op metadata updates
   retain them. Public connection tables retain non-secret metadata for
   `admin`/`sales`; service-only RPCs recheck current membership and connection
   identity, and are reachable only through the RLS-checking server token boundary.
   Future sync modules use that boundary and never receive a service-client eslint
   allowlist.
5. ~~**Payments** have no table; `invoices.paid_at / qbo_balance_cents` from QBO is enough
   while QBO is the book of record.~~ **Reversed 2026-10-22** (#1045, owner decision):
   an invoice QuickBooks never received takes payments in `invoice_payments`, corrected
   by `invoice_payment_voids` (§5); see `docs/plans/invoice-local-payments.md`.
6. ~~**Materials have no locations**; one store per brewery. `material_movements` gains a
   `location_id` later if multi-site materials appear.~~ **Reversed 2026-09-06:** materials
   are per location and bin; see `2026-09-06-mgr-locations-bins-transfers-design.md`.
7. **`transfers` and `volume_adjustments` are append-only** like the named ledgers —
   they are volume ledgers in all but name.
8. **One open occupancy per vessel** (exclusion constraint); blending is a transfer into
   the surviving occupancy, so a batch's lineage is the `transfers` chain.
9. **Planning / slice 8** adds no tables: demand = open orders + pars; supply =
   `batches.planned_on` + `packaging_runs.planned_on`; shortfalls are views.
10. **CBMA rate table and report generators** are code, not tables.
11. **`allocations.ref`** stays polymorphic (existing test inserts it) and is validated
    by trigger instead of being split into two FK columns.
12. **`pos_sales`** is an immutable ledger of external facts: no update or delete.
    Reconciled expectations are separate and never post inventory (§16.15).
13. **Portal write policies** on `orders`/`order_lines` are limited to `draft`/`submitted`
    wholesale orders; staff advance everything else.
14. **`uom` is an enum** with conversion by constant inside a family; cross-family
    (`each`↔`lb`) is `materials.purchase_uom_factor`. No conversion table.

## 15. Table count

Core 6 · Catalog 5 · FG 5 · Orders 5 · Integrations 5 · Materials 11 · Recipes 3 ·
Production 7 · Packaging 3 · Compliance 4 · Kegs 2 · Deliveries 2 = **58 tables**,
~18 views, 5 append-only ledgers, 2 immutable definition tables.

## 16. Revision 2 — brands, formats, bins, channels (designed 2026-09-02)

**Implemented in `00001_baseline.sql` and later migrations; per-subsection
status below.** Shipped: 16.1–16.3, 16.6, 16.8, 16.10–16.15. Superseded: 16.4
(by `2026-09-07-mgr-pricing-grid-naming.md`). Partial: 16.7. The migrations are
the status authority; this section records the decisions.

Conventions of §0 apply unchanged: composite `(id, brewery_id)` parents, RLS on
every table, `security_invoker` views, pinned `search_path`.

### 16.1 `products` → `brands`

A **brand** is the sellable identity — "Kestrel", "Tidewater". A **batch** is a
production instance — "Kestrel 3". They were conflated because a batch usually
becomes one brand, but a blend of two batches may ship as a third brand, and a
batch's identity is not knowable at brew time.

Rename `products` → `brands` and every `product_id` → `brand_id` (`skus`,
`lots`, recipes, compliance). No column semantics change for those. Do it as a
rename, not an alias — two names for one table is how drift starts.

`brands.alias text` (optional, non-blank): a staff-only informal name beside the
brand name, such as a series number ("Copper Kite", alias "Field Notes #14"). Staff
search matches it, and staff pickers and Catalog rows show "Name · Alias". It is
never on the portal, Square, the public menu, or SKU names: brands has no
customer policy, and those surfaces read `brands.name`. `upsert_brand` replaces
it like every field. `recipes.brand_id` changes after creation through
`set_recipe_brand`; batches keep the `intended_brand_id` they copied
(`20261014100500_brand_alias.sql`).

**`batches` is the one exception.** Its column becomes `intended_brand_id` and
loses `NOT NULL`, because the semantics genuinely change — see §16.9.

`brand` is preferred over `product` because TTB label approval is granted
against a brand, it is what gets renamed when batches blend, and it does not
collide with `sku` in conversation. `label` was rejected: it collides with
packaging materials (`material_category = 'packaging'`).

### 16.2 `formats` — new

The sellable shape: glass, four-pack, case, sixtel, half. Today these facts are
restated on every SKU row (`package_type`, `keg_size`, `units_per_case`,
`bbl_per_unit`), so 20 brands × 5 formats is 100 rows each re-typing
`bbl_per_unit` — which §0 calls the basis of all TTB math. One typo is one
brand's excise numbers wrong.

```
formats (
  id, brewery_id, name,
  basis format_basis not null,              -- 'packaged' | 'poured': does it hold stock
  brand_id uuid, ounces numeric,            -- required only for poured (§16.16); positive finite ounces
  package_type package_type,                -- container; null for poured
  keg_size keg_size,
  units_per_case int,
  bbl_per_unit numeric(12,8)                -- atomic formats only; composed ones derive it (§16.2a)
)
```

- **packaged** — its own inventory unit. What `packaging_runs` output, what a
  bin holds, what a SKU is.
- **poured** — never held. The brand owns its name and ounce size (§16.16).
  Package facts are null; names are unique per brand rather than brewery.
  Its ratio is derived from whichever keg of that brand is open, not stored
  against a fixed package format. This is what a Square *variation* is, which is why
  `skus.square_item_id` alone cannot map a sale (see §16.5).

New enum: `format_basis as enum ('packaged','poured')`.

`skus` becomes the unique `(brand_id, format_id)` association. Its display name derives
from the brand and format; it retains its stable ID, active state, UPC and provider
mappings, but stops carrying its own package facts or `bbl_per_unit`. The trigger
`enforce_bbl_integrity()` reads it through the format. **Safe for history** —
`inventory_movements.bbl` is frozen at write time, so correcting a format later
cannot move past movements. Closed packaging yield reads those linked frozen output
movements, not today’s format volume. Correcting a definition affects future
calculations and open plans; recorded material consumption is likewise unchanged.

Atomic-format volume entry accepts a per-instance subset of `oz`, `gal`, `bbl`, `mL`
and `L`; the command converts the entered value to canonical bbl before writing.
Composed-format volume is derived and read-only. There is no SKU volume override: a
different physical volume is a different format.

### 16.2a `format_components` — composition (decided 2026-09-02)

Packaged formats compose. A four-pack is four cans plus a PakTech; a 16oz
case is six four-packs plus a case tray. Poured formats never participate in
`format_components`: each brand owns its pour names and ounce sizes (§16.16).
A pour's ratio derives from whichever keg of that brand is open.

```
format_components (parent_format_id, child_format_id, qty numeric(12,6))
```

The packaging BOM (`format_bom`, with its `on_break` disposition) is in §16.12.

**`bbl_per_unit` is strictly derived.** Only *atomic* formats — a 16oz can, a
half bbl keg — carry a typed volume; anything composed computes it from its
children. This removes a whole class of typo from the number the design doc
calls the basis of all TTB math, and it is stronger than merely moving
`bbl_per_unit` off the SKU (§16.2). A composed format cannot be created before
its children exist, which is the intended constraint.

**Repack (§16.10) becomes validated rather than asserted.** Composition already
knows that breaking one case yields exactly six four-packs, so the app offers
the repack instead of asking someone to enter both halves and hoping they
balance. **One level only** — case → four-packs, never case → cans in a step.
That keeps material accounting honest: breaking a case releases the case tray
and nothing else, because PakTechs are only released when a four-pack is broken.

**Materials on break.** Each BOM line carries `on_break`, so a PakTech defaults
to `consumed` and a case tray to `return_to_stock`; the repack sheet shows the
default and allows a per-repack override. A question asked once, not every time
— a brewery breaking twenty cases a week would click through a mandatory prompt
without reading it. `material_movement_type` already has both `consumption` and
`return_to_stock`, so no enum change is needed. The whole repack is one RPC
sharing one `ref`, so beer and materials cannot disagree.

**Build-direction repack is out of scope** — assembling four-packs from loose
cans in inventory is YAGNI; packaging runs already produce composed formats with
their own BOM. Partial material recovery (a tray damaged on break) is likewise
left out; the cycle count handles it.

**DECIDED:** a format is fully sized (`case · 24×16oz`), not shape-only (`case`).
Different volume or packaging means a different format.

### 16.3 `sale_channels` — see `docs/plans/sale-channels-customizable.md` (#42, merged)

**Superseded by #42, which is merged and is the authority for channel identity
and assignment** (the tax-treatment addition below stays here). This section
originally proposed `sale_channels (… is_removal, ttb_category)`, moving removal
classification from the `removal_shape` CHECK onto the channel row. That was
wrong and #42 is right: `brewing-domain.md` classifies removals by *type* —
"samples, donations, festival pours, destructions and losses are distinct
removal types with distinct tax treatment; classify at the ledger" — so channel
columns would have duplicated what `movement_type` already carries, and
duplicated classification is how two sources drift apart. #42 had already
rejected a `requires_dest_state` column for the same underlying reason.

Take #42's shape as given: brewery-scoped table modelled on `locations`, the
`channel = 'taproom'` literal dropped from the depletion CHECK,
`on delete restrict` so "removable only if unused" is enforced by Postgres, and
a trigger on `breweries` insert seeding the four defaults.

Two things #42 leaves to slice 7, which belong here:

**POS channel assignment.** `pos_locations.sale_channel_id` with an optional
per-item override, per #42's own table of where a movement gets its channel.

**Tax treatment (decided 2026-09-02).** With four fixed channels, `export`
implicitly meant an untaxpaid removal. Once a brewery names its own channels,
nothing distinguishes an export channel from a taxpaid one — `movement_type` is
`sale_removal` for both. So the channel carries a **default tax treatment**
(`taxable`), and a customer may override or inherit it:

```
sale_channels + tax_treatment      not null default 'taxable'
customers     + tax_treatment      null = inherit from the channel
inventory_movements + tax_treatment  resolved and frozen at write time
```

`sale_channels.one_way_keg_fee_cents int not null default 0 check (>= 0)` is the
flat fee each one-way keg on the channel's wholesale orders carries instead of
a deposit; 0 adds no fee line. Set through `upsert_sale_channel` (admin). It
replaced the brewery-wide fee; at the move only `export` channels took the old
fee, since the taproom builds it into its price
(`20261117190000_channel_one_way_keg_fee.sql`).

**The resolved value is stored on the movement, never looked up at report
time.** `brewing-domain.md` requires that a filed month is never rewritten by a
later change; a live lookup would mean editing a customer in March silently
restates January's excise. This is the same discipline the schema already
applies to `bbl`, frozen by trigger on insert. Resolution order is customer
override → channel default; a movement with no customer (a taproom depletion)
takes the channel default.

**Value set (decided 2026-09-02): the full TTB vocabulary** of removals without
payment of tax — `taxable`, `export`, `vessel_supplies`, `research`,
`transfer_in_bond` — rather than starting with `export` alone.

### 16.4 Price tiers scoped to a channel; formats priced

**Superseded by `2026-09-07-mgr-pricing-grid-naming.md`** (Program 4b). That
spec drops `price_list_formats` and the per-SKU override; the shape below was
never built and its OPEN question is closed there.

`price_lists` are already tiers and `customers.price_list_id` already assigns
them. Two gaps: a tier has no channel, and `price_list_items` is keyed
`(price_list_id, sku_id)` so a taproom pour — which is not a SKU — cannot be
priced at all.

```
price_lists    + channel_id
price_list_formats (price_list_id, format_id, unit_price_cents)     -- tier default
price_list_items   (price_list_id, sku_id,  unit_price_cents, srp_cents)  -- brand × format override
```

Format-level price with a per-SKU override collapses most data entry — "all
halves are $185, except the barrel-aged one" — and matches how a wholesale sheet
reads.

**OPEN:** whether format-level pricing is the default and SKU the override, or
the reverse.

### 16.5 `pos_item_mappings` — variation level

`pos_item_mappings (connection_id, external_item_id) → sku_id + qty_per_sale`
maps an *item*. A live Square library shows items carry no price and no
quantity; **variations** do. A pint and a crowler off one keg are two variations
of one item, so the current key collapses them into one depletion number.

Add `external_variation_id` to the key and let `qty_per_sale` derive from the
poured format rather than being hand-entered.

### 16.6 `bins` — new, one per location minimum (decided 2026-09-02)

**Amended 2026-09-06 (implemented in Program 2):** a seeded trio (Walk-in, Cold,
Dry) with a minimum-of-one rule in `delete_bin`, not an undeletable default row;
no `kind` column until §16.7 reads one; the `taproom_pars` re-key is deferred.

**Every location gets a default bin**, created with it and named for it. `bin_id`
is therefore `NOT NULL` everywhere it appears — movements, pars, menus — and
there is no nullable branch anywhere downstream. A brewery that never subdivides
sees one bin it can ignore; one that does adds bins beside the default.

This supersedes the earlier "nullable, required once a location has bins"
proposal. That version was correct but bought a permanent "or null" in every
on-hand, availability and par query to avoid one setup artifact. Trading a bin
nobody asked for against deleting a class of null-handling is worth it.

`taproom_pars` re-keys on bin for the same reason: "keep 4 cases in the to-go
fridge" becomes expressible, and a brewery that does not care sets it on the
default bin.

Physical subdivisions of a location: cooler, walk-in, to-go fridge. Menus read
them, so availability is derived from stock rather than hand-flipped.

```
bins (id, brewery_id, location_id, name, kind, unique (location_id, name))
inventory_movements + bin_id not null
```

`movements_onhand_idx` extends to `(brewery_id, sku_id, location_id, bin_id)`
so bin on-hand is an index prefix, not a filter over the location; no second
index.
It also carries `include (qty)` (#794), so ledger sums can be index-only
scans; `allocations_open_idx` carries `qty` the same way.

**Not tap lines.** Tap assignment is hand-maintained state that nothing
downstream validates and that a bartender changes for optics; modelling it as a
bin would create twelve setup rows per bar and a foreign key that silently goes
stale. See §16.8.

### 16.7 `pos_menus` — new

A menu is a binding, not a price list: `bin × location × channel × destination`.
Its lines are the formats available from what is physically in that bin, priced
through the channel's tier. The menu authors nothing.

```
pos_menus (id, brewery_id, connection_id, location_id, bin_id, channel_id, price_list_id)
```

**Destinations are plural.** Square is one; QuickBooks is another; the brewery's
own website is a third. Building a bespoke web feed instead would produce three
different answers to "what are we selling right now". A published menu is also
the ownership boundary: MGR's catalog holds test batches and unannounced beer,
so a public site must consume a menu, never the catalog.

### 16.8 `tap_intervals` — optional tap state

Two events bracket an interval. Closing an own keg at Empty posts one depletion;
nothing else does, and physical counts correct the rest (§16.15). Program 12 implements the §16.13/§16.16 contract:

```
tap_intervals (
  id, brewery_id, location_id, tap_number, sku_id, label, nominal_bbl,
  opening_fill, opened_at, opened_by,
  closing_fill, closed_at, closed_by, close_reason, not_in_inventory
)
```

Location and optional SKU have composite tenant FKs. Numbers are optional and
nonunique. Own SKUs must use a packaged keg format; nominal BBL is frozen from
that format under a catalog lock at opening. Guests require a label and positive
finite nominal BBL with no fake SKU. Guests and own kegs without positive stock
are flagged not in inventory. Opening chips are .25/.5/.6/1; closing chips are
0/.25/.5. Fill remains a coarse report estimate. No lot/bin identity or printed
lot lookup is added. Open queries aggregate all intervals without an API row cap;
closed history is bounded to 50 intervals with actor IDs and times.

Future yield uses frozen nominal BBL and fill estimates; it requires POS serving
volume and is not supplied by the interval API.

**Fill levels are estimates for a report, never ledger quantities.** They must
never reach `inventory_movements`, because `bbl` feeds excise math and a rough
eyeball has no business in a federal filing. A yield derived from a non-default
fill renders as *estimated*.

Fill fractions and serving sizes are never ledger quantities: a count posts whole
units, and a kick at Empty posts exactly one keg (§16.15). Serving volume derives from each brand-owned pour's numeric
`ounces`; its ratio to an open keg derives from that keg's nominal volume,
not from `format_components.qty` (§16.16).

Attribution when two kegs of one SKU are open: split proportionally, and label
the number as split. `tap_label` does not improve attribution — Square has no
concept of a line — it enables *diagnosis*, by grouping yields across many kegs
to find a bad line.

### 16.9 `batches.product_id` → `intended_brand_id`, nullable

Identity is optional at brew and required at packaging. The gate already exists:
`lots.brand_id` is `NOT NULL`, so packaging cannot produce a finished good
without an identity. `batches.product_id NOT NULL` was enforcing nothing the lot
did not already enforce — it only forced the decision earlier than the business
makes it.

Referenced by exactly one index and no function, view or TypeScript. Keep it as
*intent* rather than dropping it: planning wants "this is meant to be Kestrel",
and the gap between intent and outcome becomes queryable.

Batches then need their own `code`, because "Kestrel 3" is today derived from the
brand and that derivation breaks the moment a batch ships as something else.

### 16.10 `repack` — new movement type

Breaking bulk is a real conversion: a sealed case and six loose four-packs are
different things to a picker. `adjustment` cannot express it — it has no way to
pair the two halves, so a break reads as an unexplained loss and an unexplained
gain.

A repack is a paired, **bbl-conserving** movement: `−1 case`, `+6 four-packs`,
same location and bin, sharing a `ref`. TTB never sees a repack; nothing left
the brewery.

**Conservation is by construction, not by coincidence.** Rounding each leg
independently does not cancel: a 24×16oz case is 3/31 bbl → `0.09677419` at
`numeric(12,8)`, a four-pack is 1/62 → `0.01612903`, and −1×case + 6×four-pack
leaves `−0.00000001`. So the outbound leg's `bbl` is derived from the inbound
leg's frozen total — §16.2a composition already gives the ratio — rather than
recomputed from `bbl_per_unit`. The constraint then carries a tolerance,
`abs(sum(bbl)) < 0.000001` over a `ref`, to catch a hand-entered repack without
rejecting a legitimate one.

Breakage stays named: `−1 case, +5 four-packs, +1 loss`, so the repack invariant
stays absolute.

**Superseded in part by §16.2a:** composition now derives the other side of a
repack, so this is validated rather than asserted, and it is one level only.
Materials released or consumed on a break follow each BOM line's `on_break`.

Line cleaning likewise wants a named `loss` reason, or it lands in yield
variance and makes every keg look slightly bad. (Decided 2026-10-11, #814: line
cleaning and dumped kegs are marked **destroyed** on the Taproom count and post a
`destruction` movement, not a new `loss` reason.)

### 16.11 Invoice drift — `qbo_sync_token`, `qbo_remote_state`

QuickBooks has no read-only invoice. Once pushed, an accountant can edit, void
or delete it and no API setting prevents that, so MGR detects rather than
prevents. `SyncToken` increments on every modification and already rides the
response the sync job reads for balance — drift costs one column and no extra
call.

```
invoices + qbo_sync_token text
         + qbo_remote_state  ('live' | 'voided' | 'deleted')  default 'live'
```

**A voided invoice is not a paid invoice.** Voiding zeroes the amounts, so any
logic inferring paid from `qbo_balance_cents = 0` books cancelled revenue as
collected.

**The guarantee lives on the read side, not in a CHECK (decided 2026-09-02).** An
earlier draft proposed `check (paid_at is null or qbo_remote_state = 'live')`.
That constraint prevents the very drift it exists to detect: push → paid → an
accountant voids it in QuickBooks, and the sync job's `set qbo_remote_state =
'voided'` now violates the check unless it first nulls `paid_at` — exactly the
rule the constraint claimed to abolish, and a contradiction of
`2026-08-31-mgr-schema-decisions.md`'s *detect drift, do not prevent it*.
Paid-then-voided is real history and must stay representable. Instead, nothing
infers paid from balance: collected revenue reads
`qbo_remote_state = 'live' and qbo_balance_cents = 0`, expressed once in the
reporting view so no call site can forget it.

These columns shipped in `20260910120847_deploy_current_schema.sql`;
`tests/qbo-state.test.ts` covers the partial, paid, reopened and voided states.

Also rename `qbo_idempotency_key` in spirit: Intuit's mechanism is a `requestid`
query parameter, not a body field. The column name is MGR-side and may stay, but
the docs should stop calling it an idempotency key.

### 16.12 `sku_bom` → `format_bom` (decided 2026-09-02)

**The packaging BOM belongs to the format, not the SKU.** A case box, a divider,
a can end and a keg cap are properties of the shape, identical across every
brand packaged in it. Keying the BOM per SKU means re-entering the same bill for
every brand, which is the same duplication `formats` exists to remove.

```
format_bom (format_id, material_id, qty_per_unit,   -- was sku_bom (sku_id, ...)
            on_break format_material_disposition not null)
```

New enum: `format_material_disposition as enum ('consumed','return_to_stock')` —
what happens to the material when a composed unit is broken open (§16.10).

**Brand-specific print:** labels, printed cans and keg collars that change the BOM
make a distinct format. There is no SKU BOM override. This creates more format rows,
but keeps one format equal to one physical package definition and prevents hidden
exceptions from changing material consumption.

`packaging_run_consumptions` already records what was actually consumed, so
history is unaffected either way — the BOM is a plan, not a fact of record.

### 16.13 Tap events: swap is the primitive (decided 2026-09-02)

A bartender changing a keg performs **one** act, but a kick-then-tap model asks
for two records. The gap between them is where data goes missing, and it is
worst exactly when it matters — a follow keg of the same beer, where nothing
looks wrong afterwards.

So the primitive is the swap:

| Command | Effect |
| --- | --- |
| `tap_keg` | opens an interval |
| `swap_keg` | closes A and opens B **in one RPC**, defaulting to the same SKU |
| `kick_keg` | closes A with a reason; tap goes empty |

`swap_keg` being one transaction is the same discipline as the keg-return RPC:
an interval can never be left open by a half-finished swap.

**This is also why tap lines were the wrong model.** The follow-keg ambiguity is
not about where a keg is plugged in — it is about whether the handoff was
recorded atomically. Model the swap and the ambiguity disappears with zero
knowledge of physical lines.

Two kegs of one SKU open at once still happens (two taps of the flagship).
Sales split proportionally across open intervals, and any per-keg yield derived
from an overlap is labelled *split*, never presented as measured.

**Two writers, one truth.** MGR stores tap state; the brewery website drives it
through `tap_keg` / `swap_keg` / `kick_keg` and reads `list_open_taps`. The
website is a client, not a second store, so nothing can diverge — unlike
`tap_label` (§16.8), where two systems would each keep their own copy. MGR's own
tap board issues the same commands.

**`taproom` role — new.** `staff_role` gains `taproom`. It is the first role that
maps to a shift rather than a function: a bartender needs the tap board and POS
reconciliation and nothing else.

**The enum value alone does not narrow anything.** §0's `P-staff` template is
role-agnostic — `staff_all for all using (is_staff_of(brewery_id))` — so a
`taproom` user added today inherits full staff read *and write* on customers,
price lists, invoices, production and compliance. Narrowing that surface needs
per-role policies which are **not designed yet** and are not in §16.17's build
order. Do not ship the role without them; see §16.16 item 3.
**Shipped:** the per-role policies are in `2026-09-08-mgr-taproom-role-rls.md`,
and `staff_role` includes `taproom` in `00001_baseline.sql`.

**Tapping a keg that is not in taproom stock is allowed.** The interval is
flagged `not_in_inventory`. No special ledger rule is needed — tapping posts
nothing either way (§16.15) — so the flag exists solely to exclude the keg from
variance, since it was never counted into taproom stock. (Not built: a yield
number needs the later POS reporting contract, §16.16.)

**Concurrency.** The realistic failure is not two simultaneous clicks; it is a
duplicate action from uncertainty — the website posts a swap, the bartender does
not see it land, and swaps again on the board a minute later, producing two
intervals or a phantom keg. Two guards:

1. **Compare-and-swap.** The command carries the open interval's id and the RPC
   requires `closed_at is null`. The second call fails with copy a human can act
   on: *"Hazy IPA was already swapped out at 7:42pm."* No infrastructure, and it
   makes the duplicate impossible rather than merely visible.
2. **Recent tap events on the board** — last few actions with who and when. This
   does not prevent anything; it is the correction path.

**As shipped:** the table is `tap_intervals` (`keg_taps` in the wording below).
Realtime, the POS-derived remaining percentage and yield are not built;
`list_open_taps` supplies no POS yield or remaining-volume estimate, and
remaining fill is three coarse chips (§16.16 item 4).

**Live updates.** Subscribe to `keg_taps` filtered by brewery via Supabase
Realtime, on the tap board page only, unsubscribed on navigate away. RLS applies
to the subscription. One socket per open page in one taproom is single-digit
connections. A 30-second poll of `list_open_taps` is an adequate fallback — the
data changes a handful of times a day. Realtime is a nicety here; guard 1 is what
prevents the bug, so if Realtime ever becomes a burden it can be deleted with
nothing else breaking. Do not build a general realtime layer for it.

**Tap board.** One row per open keg, showing what is on, since when, and an
estimated remaining percentage derived from POS sales against nominal volume,
with `Swap` and `Kicked` actions. The estimate is what makes the screen worth
opening — a screen that only takes data from people gets ignored; one that says
what is about to run out gets used. Frame drawn in the wireframes.

### 16.14 POS reconciliation: partial contribution, archived in Square (decided 2026-09-02)

**What an unmapped item actually costs.** Under §16.15 POS never posts to the
ledger, so an unmapped item is not an inventory error — the count already caught
the beer leaving. It is a *measurement* error: fifteen pints sold under an item
MGR cannot translate leave expected consumption fifteen pints short, and the
variance report shows fifteen pints of loss that never happened. A mapping gap
and theft look identical. Keeping the variance number honest is the only reason
this list exists.

That also gives the discriminator: an item matters **if and only if it draws
from a keg**. A pretzel sold two hundred times moves no beer and cannot affect
variance at any volume.

**A mapped line contributes its expected consumption even if another line on the
same sale is unmapped.** Three pints and an unmapped pretzel: the pints count
toward expected, the pretzel does not hold the sale. Partial contribution keeps
the variance figure as good as the mapping allows instead of discarding a whole
sale.

**Nothing is auto-ignored by provenance.** Classifying by *where an item came
from* re-creates the failure it is meant to solve: a beer typed straight into
Square by a bartender is “created in Square” and would be filed away unread,
which is the genuinely-unmapped beer hiding in the list all over again. Two
human-driven escape hatches instead, neither of which can hide a beer by
accident:

1. **Archive it in Square (decided 2026-09-02).** For an item that should no
   longer sell at all — a guest tap that is gone, a one-off, a retired beer —
   retire it where it lives, through the same Square Catalog write MGR already
   uses to hide a SKU that has come out of inventory. MGR reads Square's archive
   state and never lists an archived item, so Square stays the source of truth
   for its own catalog and no MGR-side mirror can drift. The unmapped list
   offers the action directly; a taproom archiving in Square by hand gets the
   same result with no MGR involvement.
2. **Ignore, set by a person.** For an item that is legitimately sold forever
   and is simply not beer — food, merch — one click, permanent. `ignored` is
   therefore a statement that *someone looked at it*, never an inference.

The list is sorted by sales volume, so the item costing the most variance is at
the top and the forty pretzels are cleared once at connect.

`pos_unmapped_items` keys on variation and means *needs attention*, not
*everything Square sells that is not ours*.

**Open:** confirm the Square Catalog field for archive/hide against the live API
before building — the same call §16.7's publish path needs.

### 16.15 The count posts depletion; POS is the variance check (decided 2026-09-02)

**Partly replaced 2026-12-25** by `docs/plans/square-taproom-stock.md`. Closing
an own keg at Empty now posts one `depletion` on the `taproom` channel, so
consequence 2 below no longer holds for a kick. The count corrects the rest.
`bins.for_taproom` marks the bin the count covers, at most one per location;
with none marked it covers every bin.

**This inverts a rule drawn in the wireframes** — the POS frames say "when Square
is connected the weekly count posts no depletion, it is a variance check against
POS". The opposite is correct and those frames need amending.

| | Source | Posts to the ledger |
| --- | --- | --- |
| **Actual** | physical count | yes — `depletion`, channel `taproom` |
| **Expected** | POS sales × serving size | no |
| **Variance** | expected − actual | nothing; it is a report |

**POS is not the source of truth for inventory.** It is the tool for seeing
expected consumption against actual, and the gap is the product: bad pours,
theft, staff drinks, comps (taxpaid, decided in #814); line cleaning and dumps
marked destroyed on the count sit beside the gap, not in it. That number only exists because both
halves are kept, and it is what a taproom manager will act on.

**A keg moving warehouse → taproom is not a removal.** It stays on the books as
taproom stock until a count says it is gone. `taproom_transfer` keeps
`channel null`, unchanged. This keeps taproom on-hand a real number, which bins
and menu availability need anyway, and a month-end count yields the month's
removal cleanly — satisfying the domain rule that a removal belongs to the month
the beer left.

**Implemented print projection (Program 12 T4a).**
`get_taproom_print_labels(brewery, location, revision)` is the sole narrow lot-code
boundary for Admin, Warehouse, and Taproom count work. It obtains one current
`private.taproom_count_snapshot`, refuses a different exact revision, assigns
worksheet ordinality across that complete snapshot, then returns only positive
buckets in the same order. The fields are limited to the worksheet row, safe
bin/SKU/brand/package labels, tracked lot UUID and code (or untracked), and
quantity. It exposes no history or other lot metadata, adds no `lots` SELECT
grant, and never claims a command request.

Three consequences worth stating:

1. **`inventory_movements.qty` does not need widening.** The `numeric(12,2)`
   rounding problem only existed if fractional pours became movements. Counts
   are in kegs and cases. Earlier text in §16.8 arguing for whole-keg depletion
   to dodge the rounding still holds for its own reason, but the rounding itself
   is now moot.
2. **Tap and kick have no ledger effect whatsoever.** They open and close an
   interval and nothing else, so a mis-tap corrupts nothing and both the website
   and MGR can write them freely. This is the property that makes two writers
   safe (§16.13).
3. **A keg tapped that is not in taproom stock** needs no special ledger rule —
   depletion never came from tapping in the first place. The
   `not_in_inventory` flag remains useful only for excluding it from variance.

**Implemented comparison contract (Program 12 Task 2).** `get_taproom_variance`
selects whole completed count pairs by the ending count's brewery-local date,
from today minus 4/12 × 7 days plus one through today. Exact sale bounds are
`(prior.observed_at, current.observed_at]`; first counts remain visible as
missing-baseline observations and cannot supply comparable variance. A period
may start before the nominal window, which is exposed explicitly.

**Implemented latest-count correction (Program 12 T4b).** `observed_at` is the
immutable physical observation boundary while `created_at` remains audit time.
Admin may append one replacement for the latest uncorrected mistaken-low root;
effective count reads, next-count baseline, and variance resolve that replacement
without rewriting the original or a filed report. The complete schema, graph,
ledger, replay, and role rules live in
`2026-09-09-program12-completion-and-count-correction.md` §B.

`pos_sales` retains immutable connection/order/line identity, catalog variation
identity separately, and source version. Versions are not additive facts;
revisions and returns require Program 14's explicit correction owner. The
existing `pos_item_mappings` chooses a brand-owned pour format, a packaged SKU,
or a human-set ignored state. Private first reconciliation freezes resolved
location, brand, format, serving ounces and expected BBL in
`pos_sale_expectations` (quantity × ounces / 3968); edits affect only newly
reconciled facts. Packaged sales freeze the authoritative packaged volume.
There is no public fixture mutation API and no POS movement linkage.

`pos_sales_coverage` records source/location `(start,end]` observation windows
and whether the observation completed. Complete windows may join to cover a
period, and every mapped source at that MGR location must cover it. Missing or
incomplete coverage cannot prove zero sales. Mapped lines still contribute;
coverage and unmapped line counts accompany the comparison. Once coverage uses a
source/location mapping, that tuple cannot be reassigned in place; Program 14
must define an explicit remap/correction contract. Unpaired and
uncovered empty periods have null expected, not zero. Actual comes only from
linked count-line depletion BBL, never current serving/package sizes.

Poured sales split equally among same-brand/location intervals active at each
sale timestamp, `[opened_at,closed_at)`, including absent-stock intervals in
the denominator before their expected share is excluded. Overlap is labelled
split/estimated. Brand actual remains count-owned because counts have no
interval identity. Missing intervals retain visible unattributed expected
volume. Guest labels carry no POS identity, so numeric guest yield remains
absent; matching names is not attribution. Packaged sales need no tap split.
The report is a current read projection: later reconciled facts can change
expected and variance in closed periods, never observations or inventory.
Provider ingestion and the live variance page remain separate tasks.

**Yield (§16.8) is unaffected**: it was always a report over POS data against
nominal volume, never a ledger write.

### 16.16 Open questions

**Resolved 2026-09-02:** BOM belongs to the format (§16.12); every location has
a default bin and `bin_id` is `NOT NULL` (§16.6); a COLA attaches to a **brand**,
so `product_approvals` becomes `brand_approvals` keyed by `brand_id` — a blend
shipping as a new brand needs its own approval, which is correct because it is a
different label; swap is the tap primitive and `staff_role` gains `taproom`
(§16.13); partial contribution, and unmapped items archived in Square or ignored
by a person rather than by provenance (§16.14); the paid/voided guarantee moves
to the read side instead of a CHECK (§16.11).

**Resolved 2026-09-07 (Ted, in review of Program 12's open questions):**

1. Tiers are priced on the pricing grid — shipped as Program 4b per
   `2026-09-07-mgr-pricing-grid-naming.md`, which superseded §16.4's
   format-with-SKU-override shape.
2. A poured format belongs to a **brand**, not the brewery: each brand lists
   its poured formats as a name and a size in ounces (a pint, a taster). A
   pour is a ratio back to whichever keg of that brand is open at that
   location, so bin-derived availability is per brand rather than per keg
   size. The existing `formats` table stores these brand-owned rows with
   `basis = 'poured'`, a same-tenant `brand_id`, `name`, and positive finite
   `ounces`; package facts stay null. Poured names are unique per brand,
   packaged names per brewery. Packaged formats have neither brand nor ounces.
   The existing `upsert_format` and `list_formats` operations own both kinds;
   there is no second pour identity table or fixed packaged-format ratio.
3. The `taproom` role **ships with per-role RLS**. A per-role policy spec —
   which tables a bartender reads, which they write, and how `P-staff`
   splits — is written and reviewed before Program 12 starts; TODO.md
   carries it as its own item between Programs 7 and 12.
4. Remaining fill is three chips — Empty, about ¼, about ½ — as Kick keg and
   Swap keg already draw. No weighing; a report estimate stays coarse.

Guest kegs (§16.13): `tap_intervals` stores a free-text `label` and positive
finite `nominal_bbl` with no fake SKU. Program 12 provides guest tap/kick/swap
through the command API; the board UI stays gated until implemented. Yield
requires the later POS reporting contract.

Nothing in §16.16 is open.

### 16.17 Build order when this is migrated

Historical: this order was followed. `brands` rename → `formats` + `skus.format_id` + `format_bom` → `bins` → `sale_channels`
(per #42's plan, plus tax treatment — needs movement tests green) → price tiers → `pos_menus` →
`tap_intervals` → `repack` → invoice drift. The `taproom` role shipped with its
per-role RLS (`2026-09-08-mgr-taproom-role-rls.md`).

## 17. Chat notification state (implemented 2026-09-07)

Provider-neutral tenant state lives in `chat_installations`, `chat_user_links`,
`notification_destinations`, `notification_preferences`,
`notification_occurrences`, `notification_deliveries`,
`chat_callback_receipts`, and `chat_action_intents`. Every tenant row carries
`brewery_id`, tenant-safe foreign keys, RLS, and bounded grants. Installation,
link, destination, preference, occurrence, delivery, receipt, and action-intent
states are checked enums. One live installation per brewery/provider, one
active workspace mapping, and semantic occurrence/delivery unique keys make
repeated scans converge. Delivery leases use `queued`, `leased`, `retrying`,
`sent`, `updated`, `suppressed`, and `terminal`; callback work uses `pending`,
`processing`, `processed`, `ignored`, and `failed`.

The morning and midday digest windows are fixed in brewery local time. The
brewery fermentation-reading cadence defaults to 24 hours and may be set from
1–168 hours. Quiet hours delay personal delivery while Today remains current;
personal preferences survive linking and unlinking. Public and externally
shared channels are excluded: the sole shared destination is a currently
private, internal, active channel where the bot is a member.

Chat SDK subscriptions, locks, cache, lists, and queues live in the separate
`chat_sdk` schema. Its tables are owned by `mgr_chat_sdk`; the schema grants
that role `USAGE` and `CREATE`. A dedicated `mgr_chat_runtime` login inherits
only that role and uses `search_path = chat_sdk`; it has no public tenant-data
grants. Scheduled service RPCs may maintain integration metadata, lease delivery
work, and rebuild current projections. They cannot impersonate a user or execute
an MGR domain command. Authenticated settings writes use the same actor-bound
`private.command_requests` ledger as all normal commands; provider callback,
semantic notification, and SDK-state dedupe remain separate.

The chat tables and grants in §17 are implemented in the baseline migration and
covered by the isolated Postgres schema, RLS, allowlist, and chat contract tests.

Taproom count shortages have one sold/default or destroyed disposition per bucket (#814). Sold keys are omitted at the command boundary to preserve legacy replay identity. Destruction has no channel/tax/state; only sold shortage lines are correctable.

### Batch completion in-tank acknowledgement

Completion previews name the current barrels in every open tank. When their total reaches max(0.05 bbl, 0.5% of the batch baseline), the preview sets `inTankRequiresConfirmation`. Completion then refuses unless `confirmInTankBbl` equals the previewed `inTankBbl`. The acknowledgement names the beer and tanks being written off as loss. If tank volume changes after review, completion refuses with the new figures; review and confirm again. Below-threshold residue needs no acknowledgement. Existing loss reconciliation and eight-decimal precision remain unchanged. Unknown-outcome retries keep the exact acknowledgement and request; this does not add reopening or undo.
