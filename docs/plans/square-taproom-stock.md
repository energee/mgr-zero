# Taproom stock and Square

Status: Phases 1a and 1b approved by the owner, 2026-12-25. Phases 2 and 3 are
not approved yet.

Source: owner conversation 2026-12-25. Code facts are from `origin/dev`
e79d35d76. Live facts were read from Production the same day. The plan was
reviewed twice against the code; the confirmed findings are included.

Builds on `docs/plans/square-packaged-menu.md` (publishing, shipped) and
schema design §16.13–16.15 (taps, POS reconciliation, counts).

## Why

The owner wants two things:

1. Square shows what is really available to sell.
2. Square sales show where draft beer goes, and take beer out of stock.

Today neither happens. Square is not connected, and nothing on the tap board
changes stock.

## Decided with the owner (2026-12-25)

- **4-packs leave stock as they sell.** Each Square sale takes 1/6 of a case.
- **A keg leaves stock whole, when it kicks.** Staff mark the kick in MGR.
- **Pours never change stock.** They feed an estimate of what is left.
- **The count corrects the rest.**
- **Square shows a number for 4-packs, and on or off for draft.**
- **Tapping a keg moves it.** At Lawrenceville, MGR takes it from warehouse
  stock. Staff log cases when they restock. Beer for Zelienople is a transfer.
- **In Square, pours are one item per beer. The 4-pack is its own item**,
  because it is reported as off-premise and taxed differently.
- **Half pours have their own ounces per tier.**
- **Draft reports cover three questions:** waste per keg, how fast beers sell,
  and when to restock.
- **Stock moves and kicks ship first.** They need no Square connection.
- **Bartenders get MGR logins with the Taproom role.** They mark taps and kicks.
  Warehouse logs restocked cases.
- **A keg on tap is not available to wholesale.**
- **No beer is served straight from a tank.** Every draft beer has a keg to kick.

This replaces the 2026-09-02 rule in schema design §16.15, that only the count
removes taproom beer. Two of its reasons still hold and shape this plan. The
ledger stores two decimals, so a pint cannot be a movement. An estimate must
not reach a TTB report.

## Approaches considered

| Approach | Trade-off |
| --- | --- |
| **Cans per sale, kegs whole on kick (chosen)** | Every removal is a real event in a unit the ledger can hold. Someone must mark each kick. |
| Everything from sales | Nobody marks kicks. Foam, tasters and unrung pours leave stock too high. The ledger and the count both need finer units. |
| Estimate only | Smallest change. Stock is right only after a count. |

## Before any code: December 31 and January

These steps use what MGR has today. Admin or Warehouse does them.

**December 31**

1. Count on paper: Lawrenceville warehouse, Lawrenceville taproom, and
   Zelienople. Write the beer, package and lot. Count each keg on tap as one
   whole keg, however little is left. Leave out guest kegs.
2. In MGR, use Move stock to put the taproom's beer in the Lawrenceville
   Taproom bin. Use a stock transfer for Zelienople's beer. If MGR has too
   little to move, move what it has and fix the rest in step 3.
3. Correct what still differs with Record movement, type Adjustment. Enter it
   on December 31. A later entry needs the "Counted on" date, which reaches
   Production with release #2447.

**From January 1 until Phase 1a ships**

4. Log every case and keg carried into the Lawrenceville taproom with Move
   stock.
5. At Lawrenceville, record each emptied keg with Record movement: type
   Depletion, Taproom channel, one keg. Change the bin to the Taproom bin and
   choose the lot. The form starts on the bin holding the most, which is usually
   the warehouse.
6. Once a week, and on the last day of the quarter, count the cases in the
   Lawrenceville Taproom bin. Record what sold the same way.
7. **Do not use Weekly count at Lawrenceville.** It lists the warehouse too, and
   records every shortage as beer sold in the taproom. Zelienople can use it.

A Depletion entered by mistake can be reversed only after #2447 is on
Production. Until then, note it and reverse it later.

## Phase 1a — Kicks and counts remove the right beer

This is the part TTB needs. It is one new migration.

**A location can name its taproom bin.** Lawrenceville is both warehouse and
taproom, so MGR must know which beer is the taproom's. Zelienople is only a
taproom. It names no bin, and all its stock counts as taproom stock.

**Kick or swap.**

| Remaining | Stock |
| --- | --- |
| Empty | One whole keg of that beer and size leaves as a taproom sale. |
| About 25%, 50%, 75% left, or Full | Nothing leaves. The keg is back in the cooler and can be tapped again. |

- The keg comes from the taproom bin, oldest lot first. If that bin has none, it
  comes from another bin at the location, because someone forgot to log the
  move. It never takes a keg picked for an open order or transfer, or one that
  another tap holds.
- If there is no such keg, the kick still closes the tap. It removes nothing and
  says so.
- A guest keg never changes stock.
- Remaining starts at Empty for "Kicked empty". Changing to any other reason
  clears it and requires an explicit observation before saving.
- A keg that is dumped is closed with its truthful remaining fill, then recorded as destroyed.

**A mistaken kick.** Admin or Warehouse uses Reverse movement, which already
handles a hand-entered depletion. The kick is written the same way, with no
source document and the note "Kicked, Tap 2".

**The count lists only the taproom bin**, when one is named. Weekly count is
then safe at Lawrenceville, and January steps 5 to 7 end.

**The count and a late kick should not remove the same keg.** The count screen
lists the kegs on tap and asks staff to kick any that are empty first. As a
backstop, MGR refuses a count that leaves less stock than the kegs on tap. If
MGR already had less than that recorded, the count may keep the recorded number.
A count correction is checked against today's stock and today's taps.

### Tasks

Every task starts with its named failing test.

1. **Name the bin.** Column `bins.for_taproom`, at most one per location, and a
   new command `set_taproom_bin`. `update_location` stays as it is. Deleting a
   named bin is refused. (The first draft put a bin ID on `locations`. That adds
   a second link between the two tables, which breaks Search.)
   Test: `tests/bins.test.ts` — another location's bin is refused.
2. **Kick removes the keg.** `private.close_tap` writes the depletion under the
   ledger lock. `kick_keg` and `swap_keg` keep their signatures.
   Test: `tests/tap-intervals.test.ts` — empty removes one; quarter and half
   remove none; a retry removes none again; guest removes none; an older lot in
   the warehouse stays; a picked keg stays; no stock closes the tap and says so;
   a reversal puts the keg back.
3. **The count uses the bin and respects taps.** Change
   `private.taproom_count_snapshot`, `record_taproom_count` and
   `correct_taproom_count`.
   Test: `tests/taproom-count.test.ts` — warehouse stock is not listed; one on
   tap and none counted is refused; two on tap with one recorded, counted as
   one, saves; count three with two on tap, kick one, then correcting to one is
   refused.
4. **Screens.** The location page picks the taproom bin. The tap board says what
   each choice does to stock. The count lists the kegs on tap. Remaining starts
   blank as described.
   Test: `tests/tap-board-state.test.ts`, then `/browse` on phone and desktop.
5. **Docs.** Staff guide Taproom section, command descriptions and reversal
   notes, `bun run docs:api`, and schema design §16.15 marked as replaced.

**Order.** 1, then 2 and 3 in either order, then 4 and 5.

**Overlap.** #2419 and #2420 change the same count function and form. Land or
close them first.

**Going live.** Invite the bartenders with the Taproom role. Nobody on Production
has it yet. Then record every keg on tap in MGR. Before naming the Lawrenceville
bin, move every keg already on tap into it.

## Phase 1b — Tapping moves the keg

If the taproom bin holds no spare keg of that beer, tapping moves one from
another bin at the same location, oldest lot first. It never takes a keg picked
for an open order or transfer. If there is none, the tap says "not in taproom stock",
as today.

**A keg on tap is not available to wholesale.** Available becomes stock, minus
open orders and standing allocations, minus our own kegs on tap. A location's kegs on tap never take away
more than it has in stock, so a keg tapped before its paperwork takes away
nothing until that stock is recorded. Staff can still confirm an order that goes
below zero, with the same warning as today.

(The approved draft left out every keg marked "not in taproom stock". Then stock
recorded late would put a keg that is on tap up for sale.)

A location cannot stop being a taproom while a keg is on tap there. Otherwise that
keg would stay out of what can be sold, on a tap board nobody can open.

### Tasks

1. **Tap moves the keg.** Take the finished-goods part of `move_stock_bin` into
   one private function, and call it from both places. A swap must not reuse the
   keg it just took off.
   Test: `tests/tap-intervals.test.ts` — a spare in the bin is used first; else
   one moves; a picked keg stays; a swap at Half still moves a new keg.
2. **Available leaves out kegs on tap.** Two places work this out: the `atp` view
   for staff, and `portal_availability` for customers. Change both. It follows
   task 1, which makes the "not in taproom stock" mark exact.
   Test: `tests/commands-orders.test.ts` and `tests/commands-portal.test.ts` —
   two kegs with one on tap reads as one available; the kick leaves it at one; a
   keg on tap at a location with no stock changes nothing until stock arrives.
3. **Restock.** Tap board and Weekly count link to the location's Move stock form,
   for Admin and Warehouse. Finished goods, SKU detail and Shortfalls say how many
   kegs are on tap, so their figures still add up.
4. **Docs**, as in Phase 1a.

## Phase 2 — Square

### Build before the first connection

- **Permissions.** Ask for the inventory permissions in the first consent, so
  nobody approves twice. The permission list is fixed in code and in SQL, so
  this needs a migration.
- **Import start date.** The first import starts at the opening stock, not in
  1970.
- **Linking.** One action links every size of an existing item, for pours and
  for 4-packs. Today it links one pour size. A preview shows the name, price and
  availability changes, and nothing is sent until someone approves.
- **New items copy a model.** The owner picks one pour item and one 4-pack item.
  MGR copies product type, taxes, categories, reporting category and the alcohol
  flag. Today MGR sends none of the last four, and Square never lets the product
  type change. If the model is missing, MGR stops instead of making the item.
- **Release #2447** must be on Production. It fixes orders with no version
  number and the volume of a Four Pack.

Then connect, map both locations, set prices, record what is on tap, link the
items, and import. Last, save one count at each taproom while the register is
closed. That count gives Square its first 4-pack number and starts 4-pack
removals. Before it, MGR sends no number and removes nothing.

Before connecting the live account, pass the sandbox checks in #311. This phase
gets its own task list once Phase 1a ships.

### How it works

**One background job.** It imports sales, removes 4-packs from stock, and updates
Square, every few minutes. It acts for the admin who connected Square, and stops
with a visible warning if that person loses the role. It must not depend on
Square's webhooks: Square's docs disagree on whether register sales send them.
The scheduler is a hosting change, so it needs the owner's approval.

**A tap never waits for Square.** The job compares the menu with what it last
sent and updates only the beers that changed. A kicked beer leaves Square within
minutes.

**Draft is on or off.** A beer shows while one of its kegs is on tap. The website
feed uses the same rule. A kick hides the item and does not archive it.

**4-packs leave stock.** For each taproom, MGR takes the 4-packs sold since the
latest count and the 4-packs already removed since that count. It removes the
difference.

- One database function locks the ledger, reads both numbers, then writes. Two
  runs cannot remove the same 4-pack.
- Oldest lot first, never below zero. A shortfall is listed as a problem.
- Each removal covers one sale day and is dated that day. If that period is
  filed, it is dated the day it is recorded.
- MGR works in whole 4-packs. It turns a lot's cases into 4-packs, subtracts,
  and writes the case amount that leaves the rounded result. Rounding then never
  builds up.
- A refund adds nothing back. It offsets the next sale. If the 4-pack goes back
  on the shelf and no sale follows before the count, a count above recorded
  stock flags the extra for Warehouse without adding it to stock.

**The count accepts cases plus loose 4-packs.** Ask the owner again before building
this: on 2026-12-26 they kept counts in whole cases, with an opened case counted as
one (`docs/plans/square-packaged-menu.md`). It must ship before the first 4-pack is
removed. Today the count refuses to run on part of a case. The count and the menu
both round to the nearest whole 4-pack. The menu rounds down today, which would hide
one.

**Square shows 4-packs left.** Square subtracts its own sales. MGR sends each
restock once, as an adjustment, and only if it came after the latest count. Each
saved count sends the real counted number, which also clears any drift. MGR never
sends a calculated total. Square's docs warn that it can erase sales made
offline.

**Variance includes kicks and 4-pack sales.** Otherwise every one looks like
missing beer.

**One owner for the taproom bin.** The Square menu reads the location's taproom
bin, or all its stock when no bin is named. `pos_menus.bin_id` goes away.

### Prove on the real register before turning it on

- Hide a beer that is on an open tab, close the tab, then show it again. Check
  the tab total and the button layout.
- Whether a half pour is a size or a modifier. MGR ignores modifiers today, so a
  modifier would count as a full pour.
- How comps, tasters, flights and "buy one, get one" cans appear.
- Whether a refund imported before its sale is matched. Today it never is.
- Whether Square Online is in use. Those orders can stay open and be missed.

### Setup data

Add a Half pour size with ounces and a Taproom price to each tier. Only Glass
exists today, at 16 oz for Tiers 1–3 and 13 oz for Tiers 4–8. Set Case = 6 ×
Four Pack, which Production does not have yet.

## Phase 3 — Draft reports

- **Left in each keg**, on the tap board: how full it was when tapped, minus
  ounces sold since. Two kegs of one beer share its sales equally and say
  "estimated".
- **Waste per keg:** what was in it when tapped, minus what was left when it came
  off, minus ounces sold. A tap whose kick was reversed is left out.
- **How fast beers sell:** pours and barrels per week by beer and taproom, and
  days a keg lasts.
- **When to restock:** extend the existing Replenishment page with the recent
  pace, and make it read the taproom bin when one is named. Today Lawrenceville's
  warehouse stock hides an empty taproom.

These read records from the earlier phases. They add no stock writes.

## Known limits

- A kick counts on the day it is marked. A keg that empties on the last day of a
  quarter must be marked that day.
- If a keg empties and nobody marks it, a count that still leaves enough stock
  for the taps can remove it, and a late kick then removes another. Only the
  "kick empties first" prompt prevents this.
- If a keg comes off tap partly full and a new keg of the same beer is tapped
  later as a separate step, MGR may not move the new one. Move stock fixes it.
- A keg that comes off tap partly full counts as available to wholesale again.
- A keg tapped before MGR had any of that beer in stock still takes one out when
  it kicks, if one is free by then. That is right when the stock was only
  entered late. If that keg was never going to be in stock, reverse the kick.
- A picked keg is free again once its order is cancelled or shipped without it,
  or its line is removed, even before Put back. Nothing needs it any more, and it
  may be the very keg that was tapped.

## Not included

- Pours as stock movements.
- A count of pours left in Square. It needs a beta Square feature on a paid
  plan.
- Square webhooks.
- Four Pack SKUs. The 2026-10-21 decision stands: the Case holds the stock.
