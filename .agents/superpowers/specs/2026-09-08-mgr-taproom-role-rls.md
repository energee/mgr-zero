# Taproom role: per-role RLS

Written 2026-09-08. Status: shipped. Ted approved the matrix on 2026-09-07
(schema design §16.16 item 3). Nothing here changed the other four roles.

A bartender works a shift, not a function. They see the beer on the wall and in the
cooler, count it, and change kegs. Nothing else.

An enum value is not a boundary. Every staff read policy once tested membership
alone, so a fifth role would have read customers, prices, invoices, purchasing,
production and compliance.

## The matrix

This is what the `taproom` role adds. A member with more roles gets the union, and a
restriction applies only to a taproom-only member (#797,
`2026-08-31-mgr-schema-design.md` §2).

| Surface | Read | Write | Rows |
| --- | --- | --- | --- |
| Tap board: `tap_intervals` | yes | `tap_keg`, `swap_keg`, `kick_keg` | whole brewery |
| Weekly count: `taproom_counts`, `taproom_count_lines` | yes, with the effective correction's receipt, author, time and reason | `record_taproom_count`; never the Admin-only `correct_taproom_count` | whole brewery |
| Lot codes | `get_taproom_print_labels`: current positive stock at one exact snapshot revision. `get_taproom_count`: the lines of a saved count | none | one taproom |
| `locations`, `bins`, `taproom_pars`, and the quantities in `on_hand` and `keg_bin_on_hand` | yes | none | locations whose `uses` include `taproom` |
| Beer on its way (#2525, owner-approved) | `taproom_on_order` only: one quantity per SKU and taproom, added up from open taproom orders and stock transfers. No direct read of either | none | locations whose `uses` include `taproom` |
| Catalog: `brands`, `formats`, `format_components`, `skus`, `keg_pools` | yes | none | whole brewery |
| COLA rows of `brand_approvals` | yes, like every staff role (#965, owner-approved); formula approvals stay Admin and Sales | none | whole brewery |
| POS mapping: `pos_locations`, `pos_item_mappings` | yes | none | whole brewery |
| Variance: `pos_sales`, `pos_sale_expectations`, `pos_sales_coverage` | draft and completed-period projections only; no direct table read | none | checked RPCs |
| Own account: `staff_brewery` (never raw `breweries`), `brewery_users`, chat links, notification preferences and personal destinations | yes | gravity unit, chat link and unlink, notification preferences and personal destination | own rows |
| Ask MGR and agent proposals | own or assigned | own conversations; approve or decline a proposal assigned to them, which runs with their own permissions | own rows |
| Everything else | no | no | none |

"Everything else" is literal. It includes customers, orders, money, purchasing,
materials, production, compliance, stock transfers, routes, `pos_menus`, raw
`inventory_movements`, raw `keg_events` and raw `lots`. A forbidden RPC returns
`42501`. A direct SELECT returns no rows, or `42501` where the table grants no SELECT.
`provision_brewery` runs before any tenant exists and is authorized separately.

## Rules that hold

- Quantities on hand come from definer projections that return totals only
  (`taproom_on_hand_rows`, `keg_bin_on_hand_rows`). They never widen the ledger
  policies. A taproom user has no movement history and no lot history.
- Opening an own keg through `tap_keg` or `swap_keg` can move one into the taproom bin.
  Closing one at Empty posts one `depletion` row through `kick_keg` or `swap_keg`. The
  weekly count posts its own (§16.15).
- A taproom-only member may mute reasons and pick one of their own verified, active
  personal destinations. They cannot set quiet hours or snooze, link an outside
  identity through that choice, or change a shared channel. No choice (NULL) keeps
  the normal routing.
- The policy form is in `.agents/ARCHITECTURE.md`: name `taproom` in the
  `my_staff_brewery_ids` role array, and filter location-bound tables by use. No
  policy calls `taproom_can` or `is_staff_of` per row.
- `is_staff_of` means the four original roles. Do not add `taproom` to it.
- **A new table must be classified.** `tests/rls-fixtures.ts` holds the read matrix,
  written by hand and not derived from any predicate, so drift fails
  `tests/rls-taproom.test.ts`. A table with no fixture row fails too. The same suite
  classifies every RPC. Change the policy, this matrix and that one together.

## Not designed

Every taproom user sees all of the brewery's taproom locations. Per-location staffing
would need a `location_id` on `brewery_users`.
