# Pricing grid and naming standard (decided 2026-09-07)

Status: shipped (Program 4b). Supersedes §16.4 of
`2026-08-31-mgr-schema-design.md` (price lists, format defaults, SKU overrides);
§16.3 (sale channels) stands. Why a price group exists, why it sits on the brand
and how its cost ceiling suggests it: `2026-09-07-mgr-price-groups.md`.

## The model

A brewery's price sheet is one spreadsheet:

| group | retail: glass, pack | resale: half, sixtel, case | wholesale: half, sixtel, case |
| --- | --- | --- | --- |
| 1 | $7, $14 | $189, $76, $65 | $132, $53, $46 |
| 8 | $11, $29 | $500, $200, $135 | $350, $140, $95 |

Rows are **price groups**, column groups are **sale channels**, columns are
**formats**. A beer sits on one group. A customer sits on one channel. The price
of any SKU for any customer is one lookup:

```
price = channel_prices[ customer.sale_channel ][ brand.price_group ][ sku.format ]
```

There is no per-customer price, no per-SKU override ("the barrel-aged one" is a
higher group) and no brewery default. The one exception is the taproom register:
`pos_menu_lines.price_override_cents` changes one beer's price on one Square menu.
It is a register price, not a grid cell, and no order reads it.

## Rules that hold

- An empty cell, or a brand with no group, means unpriced: `sku_prices` has no
  row and an order for that SKU is refused. Zero is a valid price.
- An order copies the customer's sale channel at creation. It prices its lines
  and posts its removals on that channel. Pricing and shipping never look a
  channel up by the name Wholesale, so it can be renamed.
- A taproom transfer has no customer. It takes the channel whose `system_code` is
  `taproom`, else the first by name, and its lines cost 0.
- An order line captures its price when it is saved. Saving a draft captures
  current prices again. After submit, an existing line keeps its price and only an
  added line takes the current one. Confirming changes no price. Credit memos use
  the invoice's prices.
- `sale_channels`, `price_groups` and `channel_prices` have no customer read
  policy. Buyers read `portal_sku_prices`, which covers their own channel only
  (#793).
- A pour is a format owned by one price group (`formats.price_group_id`, #612). A
  packaged format belongs to the brewery. The grid gives same-named pours one
  column.
- A channel, group or format with a filled cell cannot be deleted.
- `price_group_barcodes` is a separate table because a UPC does not vary by
  channel (`docs/plans/price-group-barcodes.md`).

## Naming standard

One word per concept, everywhere: SQL, RPC parameters, command names and
inputs, page and form props, and the guides.

| Concept | Name | Never |
| --- | --- | --- |
| Where a sale happens and its default tax | **sale channel** (`sale_channels`, `sale_channel_id`, `saleChannelId`) | channel alone in identifiers; "sales channel" |
| A row of the price grid a beer sits on | **price group** (`price_groups`, `price_group_id`, `priceGroupId`) | price tier, price list, "tier" in any form (price-groups spec D8), group alone |
| The package or pour a price is quoted for | **format** | package, size |
| One cell of the grid | **channel price** (`channel_prices`, `set_channel_price`, `clear_channel_price`) | price list item, format price, override |
| What a customer pays | resolved through `sku_prices`; "price" in copy | "customer price list" |

- A name containing "price" holds or resolves a price. A name that classifies a
  beer is named for the beer. `price_group` is the exception by design: it is the
  row of the price grid, and the beer points at it.
- The nav label and page title at `/pricing` are **Price groups**. The word "list"
  does not appear in a pricing sentence.

## Decisions and their cost

- **Rejected: keeping `price_lists` (#189's first table shape).** It left the
  customer assigned to a group while the brand also carried one.
- **The group lives on the brand**, not the SKU. Every format of a beer follows
  one row. Cost if wrong: a brewery that wants its cans on a different group than
  its kegs needs a second brand, or a schema change to `skus.price_group_id`.
- **No per-SKU override.** Cost if wrong: one-off pricing needs a new group.
- **Two wholesale accounts at different prices are two channels.** Cost if
  wrong: channel-level sales reports split. Add nothing until asked.
- **Customers require a channel.** The new-customer form preselects the channel
  named Wholesale, else the first one. An imported customer names its channel in
  the required `saleChannelId` cell. A taproom sale has no customer and posts to
  the channel the movement names.
