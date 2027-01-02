# Release pools, customer ceilings, weekly digest and suggested orders

Status: shipped in #1903 (merged 2026-11-22), all five stages:
1 pools split by ship date, 2 ceilings, 3 weekly digest, 4 suggested orders, 5 shares earned from stock
(`20261119160000_release_pool_ceilings.sql`, `20261119170000_release_digest.sql`,
`20261119180000_pallet_rules.sql`, `20261121120000_release_review_fixes.sql`).
Builds on Phase A of `docs/plans/portal-release-windows.md` and replaces its
Phase B. Settings and their defaults: `content/docs/staff-guide.mdx#release-settings`.

## Goal

Twelve distributors order on their own timeline, get enough beer from what is
available, and are rewarded for ordering early. Staff press Release once per
batch; nothing else is routine work.

## Owner decisions (2026-11-19)

1. A batch release is **one number**: barrels open to wholesale. It defaults to
   75% of the planned batch. Every package of the beer draws from that pool.
2. Taprooms and a safety buffer come out of the barrels that are **not**
   released. There is no separate taproom set-aside.
3. A cart **splits by ship date** at submit: stock ships now, and each ship date
   becomes its own order. Beer waits for a later date only when the buyer
   chooses it: stock with a pre-order (2026-11-20), or an earlier pre-order with
   a later one (2026-11-21).
4. A customer can have a **ceiling**: a percentage of each pool. Ceilings are
   limits, not reservations. A customer who does not order holds no beer.
5. Ceilings **lift 14 days before ship**. Ordering closes 7 days before ship.
   Both are brewery settings, counted back from the ship date.
6. One **weekly digest** email replaces per-beer emails. Each portal user of a
   customer gets one.
7. The portal can **suggest an order** from a customer's buying habits. The
   buyer always reviews and submits it.
8. Ceilings can be **calculated from recent purchases**, with stock purchases
   counting for more, so clearing stock earns a larger share of new releases.
9. Staff still confirm orders. Automatic confirmation is deferred.

Code and tests cite the stages: 1 pool and split by ship date, 2 ceilings,
3 weekly digest, 4 suggested orders, 5 shares earned from stock.

Each stage is off, or behaves as before, until its setting is filled in: a batch
with no pool (`batches.wholesale_bbl` null) keeps unit quantities, a customer
with no share has no ceiling, a blank digest day sends nothing, and a blank
history window calculates nothing.

## Rules, and where each one lives

| Rule | Owner |
| --- | --- |
| Units left on a release: the smaller of its own limit and what the pool still holds, in that package. A batch release's quantity may be null (only the pool limits it); a stock release needs one | `private.release_state` |
| A stock release past its order-by date gives its beer back, so reopening it must fit the free stock, as making it larger must | `public.update_release` |
| An order cannot take a batch past its pool, counted across all its lines | `private.assert_portal_offers` |
| On Pre-order a beer is listed once for each batch and ship date. Its limit line counts all batch beer in earlier orders and only still-capped batch beer within its own joined order. An emptied source date keeps its valid Ship with target, including chained joins | `toShopViewProps` in `lib/mgr/shop-view.ts` |
| Automatic additions conservatively leave room for all selected batch lines, including lifted beer and later orders, to avoid using a later order's allowance. They may add less than the per-order limit line permits | `fitSuggestions`, `fillPallet` in `lib/mgr/shop-view.ts` |
| A customer's ceiling: the typed share, else the calculated one, else none | `private.release_shares` |
| Before the lift date, a customer's barrels on a batch stay within their ceiling. It lifts per release, on that release's own ship date | `private.assert_portal_offers` |
| Staff-entered orders are not held to ceilings | `submit_order` checks offers only for buyers |
| The pool cannot go below confirmed barrels or above the planned batch. Lowered under what is ordered, Confirm order flags **Over pool** | `private.set_batch_pool`, `lib/mgr/confirm-order-view.ts` |
| One order per ship date, unless the buyer joins them | `shipGroups` in `lib/mgr/shop-view.ts`, applied by the portal cart |
| Pre-order dates are alternatives. Each date's suggested packages jointly fit the shared batch after cart selections. Cart edits refresh suggestions; stale results cannot restore a button. No exact pool barrels are disclosed | `private.suggested_order` through cart-aware `portal_suggested_order`; portal cart refresh |
| Weekly email suggestions fit together across New this week batch/date groups only. An older package in a fresh group participates; older groups in other sections spend neither the suggestion pool nor its ceiling | `release_digest_rows` scopes `private.suggested_order` candidates to visible fresh groups; `buildReleaseDigests` holds those groups to the ceiling |
| Suggestions and layer rounding stay within availability and the buyer's ceiling. Combined carts and submissions still check the shared batch | `private.suggested_order` (availability), `heldToLimits` in `lib/mgr/release-view.ts` (ceiling), `private.assert_portal_offers` (submission) |
| What a batch can be released as: every active packaged SKU of its brand, with no batch package share needed | view `release_batch_skus` |

Barrel differences are compared at three decimals, in the database and on screen,
because a sixtel is stored as 0.16666667 bbl. Ten barrels sell 60 sixtels, not 59.
Package fitting floors the unrounded ratio, then tests only the next whole
package against the same barrel-difference rule as checkout. An excess of exactly
0.0005 bbl does not fit. Zero or negative remaining barrels yield no packages.
Testing one candidate avoids turning the barrel tolerance into many tiny packages.
Planning's material-demand projection remains a separate estimate with its
documented package-ratio rounding (`projected-packaging-demand.md`); it reserves
no beer and does not decide what buyers can order.

Every path that draws on a pool locks the batch before its releases, so concurrent
orders cannot oversell it. A path that also locks the SKU locks it first.

**Calculated share.** Barrels on the customer's confirmed, picked and shipped
wholesale orders in the window, where a line bought from stock counts
`release_stock_multiplier` times, over the same total for everyone. It is kept
between 5% and `release_max_share_pct`. The 5% floor is fixed, so a small buyer's
share never rounds down to nothing. A customer with no purchases in the window
has no calculated ceiling, so a new customer is uncapped until a share is typed
on their page.

**Suggested quantity** (revised 2026-11-19 and 2026-11-20). An average of the
customer's last six order lines from the past 180 days, in which the latest
counts most and each one before it half as much. It uses lines of the same style
and package, or of the package alone when the style has no history. It is less
what they already ordered on that release and capped at what is left. The portal
rounds a ship date up to full layers of a package when that adds no more than a
fifth, then holds it to the ceiling. Past order sizes are not used: an imported
order sometimes merges several can weeks, so only per-beer quantities are
trusted.

## Pallets (2026-11-20, from the owner's stacking notes)

Pallet advice guides and never blocks. `lib/mgr/pallet-fit.ts` owns the math.

- A pallet is two keg layers at most, and layers of cases wherever height is
  left, up to a height and a weight. The numbers are `breweries.pallet_rules`
  (`set_pallet_rules`): `maxLb` (2,500), `maxHeightIn` (60, from the floor),
  `palletHeightIn` (5.5) and `kegLayers`, the ways one keg layer loads as a
  count per keg size.
- A layer is as tall as `formats.height_in`; a keg layer is as tall as its
  tallest keg.
- Kegs load in the fewest layers the rows allow. A size no row names loads by
  its `pallet_fit`. With no rows, a layer of one size holds its `pallet_fit`, and
  a shared one counts each keg by `formats.pallet_fit_mixed`.
- A unit weighs its beer plus `formats.packaging_lb`. The beer is the format's
  barrels times the batch's weight per barrel from its latest gravity reading
  (`private.batch_lb_per_bbl`), or 261.3 lb at 1.010 when there is none.
- `sale_channels.pallets` turns the advice off for a channel whose orders do not
  ship on pallets.
- **Fill the pallet** (`fillPallet`) tops up only the beers already in that ship
  date's order.

## Deferred, and what would bring each back

| Deferred | Add it when |
| --- | --- |
| Orders that fit confirm automatically | Confirming by hand is the weekly bottleneck |
| A per-customer hold allowance | More than one customer needs beer held, and re-dating one order by hand is not enough |
| "Lift limits now" on a release | Beer sits unsold behind ceilings before the lift date |
| Adding to a customer's existing order for the same ship date | Customers place several orders per ship date |
| Reserved amounts per customer | A customer keeps missing out despite ceilings |
| Storage charge, early-order discount | The softer incentives do not move pickups |
| "Your order is ready" email on ship day | Distributors ask for it |

## Risks

- **Short yield.** The pool is planned barrels, not packaged barrels. The 25%
  that is not released is the buffer. Staff lower the pool, or trim at confirm,
  when a batch packages short by more than that.
- **Digest reaches real inboxes.** Do not set a digest day on a database with
  real customer logins until the copy is approved. Runbook:
  `docs/operations/order-email-worker.md`.
- **Partial submit.** A cart with three ship dates makes three requests. If the
  second fails, the first order exists and the rest stay in the cart with the
  error shown.
