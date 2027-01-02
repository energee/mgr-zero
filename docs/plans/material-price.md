# Material price and recipe cost

Status: built in PR #1930 (2026-11-28).

**Why:** recipe cost read only the last purchase-order receipt. Lolev's history was
imported without purchase orders, so none of its recipes had a cost.

## Decisions

- A material holds an optional typed price for one purchase unit:
  `materials.purchase_unit_cost_cents`.
- An ingredient costs its last receipt cost once the material has been received.
  Otherwise it costs the typed price divided by the purchase-unit factor.
  `material_unit_costs` owns this rule.
- Recipe cost is worked out on read and never stored. A price edit or a new receipt
  changes every recipe cost at once.
- A recipe has no cost while any ingredient has neither price, and the Brand page never
  bands on a partial sum. The recipe page shows the priced part, marks each unpriced row
  and says "at least".
- `material_last_cost` and inventory value are what was paid, so they never read a typed
  price. Finished-goods cost does not either, with one exception: a beer's label that has
  no receipt cost uses its typed price (`docs/plans/label-orders.md`).

## Two sums, one price rule

`recipe_version_costs` sums saved per-barrel amounts times unit costs for the Brand
page through `get_brand_recipe_cost`. `recipeCostTable` (`lib/mgr/recipe-cost-view.ts`)
uses rates on an unsized sheet. With a batch size it scales each line from its original
total and volume or its rate, then rounds the amount to four decimals before costing.
It divides the batch cost by the batch size for the per-barrel cost before rounding money.
`get_recipe` returns no cost.

## Known limits

- A typed price cannot be cleared, only changed. `upsert_material` keeps the saved price
  when none is sent, as it does for Sold by.
- Water salts are not costed. They are `recipe_water_additions`, not recipe ingredients.
- An earlier copy read from As brewed shows no cost, because cost and stock are today's.
- A contract price is not a cost source.
- The editor reads prices and stock when the page opens. A change made elsewhere shows
  after a reload.
