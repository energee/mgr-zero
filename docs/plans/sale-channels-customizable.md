# Customizable sale channels

Status: shipped in the baseline (#42; `00001_baseline.sql`, `sale_channels`).
Tax treatment on a channel:
`.agents/superpowers/specs/2026-08-31-mgr-schema-design.md` §16.3.

## Decisions

- **A per-brewery table, not an enum.** A brewery names its own channels. The old
  `sale_channel` enum was hardcoded in five places kept in sync by hand.
- **No removal classification on the channel.** Removals are classified by
  movement `type`. A `requires_dest_state` column was rejected because
  `dest_state` follows `type`, so the column would encode nothing the
  `removal_shape` check does not already enforce. A depletion may carry any
  channel; it is not pinned to Taproom.
- **"Removable only if unused" is enforced by Postgres.** Every reference is a
  composite foreign key without cascade, and the command turns `23503` into
  "channel is in use". The system Taproom channel (`system_code = 'taproom'`) is
  never deleted (`20261023170000_sale_channel_delete_rules.sql`).
- **A trigger on `breweries` insert seeds Wholesale, Taproom, DTC and Export.**
  A trigger, because brewery rows arrive from seed scripts, onboarding and every
  test fixture.
- **Names are never load-bearing.** Every channel can be renamed.

## Where a movement gets its channel

Every source of a movement names its own channel. MGR never infers one.

A brewery-wide default was rejected. Breweries ship under more than one channel
and may run a different one at each of two Square locations, so no single brewery
value can be correct. `breweries.default_sale_channel_id` and a channel picker on
`create_order` were planned and never built.

| Source | Its channel |
| --- | --- |
| Wholesale order | `orders.sale_channel_id`, `not null`, copied from the customer at creation. Shipping reads the order, never the order `kind` or a name lookup |
| Taproom count or taproom cellar removal | The system Taproom channel, found by `system_code` |
| Manual depletion | Picked in the form. No other manual type may carry one |
| Square sale | None. Square sales never post to the ledger (schema design §16.15). `pos_menus.sale_channel_id` only picks which prices a Square menu publishes |

`pos_locations.sale_channel_id` with a per-item override was planned for Square
and never built.
