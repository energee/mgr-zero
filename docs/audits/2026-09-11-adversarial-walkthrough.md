# Adversarial walkthrough — 2026-09-11

Status: finished (#319). The gaps below were checked against the code on 2026-12-25; the scenarios were not run again.
The other gaps the walkthrough named have since been built, or are tracked in the pilot gate.
The release gate is [`pilot-gate-status.md`](../operations/pilot-gate-status.md), not this file.

The walkthrough ran the 62 scenarios in `.agents/superpowers/specs/2026-09-04-adversarial-walkthrough-review.md`.
That file defines the IDs used here.
Result on that day: 30 proven, 27 partly exercised, 3 waiting on a policy decision, 2 not reviewed, 0 failures left open.
It fixed ten defects, each with a regression test.
It ran on a local stack with provider fixtures, so it proves nothing about live email, Slack, Square or QuickBooks.

## Still open

| ID | Gap | Where |
| --- | --- | --- |
| A04 | Switching brewery or customer account does not warn about a form with unsaved entries. | `switchBrewery` in `app/(auth)/actions.ts` |
| I08 | Replenishment suggests par minus on-hand and ignores transfer orders not yet shipped. Creating the order twice for the same gap makes two orders. The staff guide says so; the page does not. | `replenishment_suggestions` in `lib/commands/orders.ts` |
| O05 | An order with every line at 0 can ship. It becomes **shipped** with no invoice. The Ship page does not say this closes the order or that Cancel may be the right step, and its preview still says the invoice number is "assigned on commit". Only the receipt afterwards says "No invoice was created". | `lib/mgr/ship-view.ts`; `private.ship_order_impl` |
| O08 | A beer credit always writes a stock return. `return_shipment` can then post damaged beer to loss. A price-only credit, or a credit for beer that never came back, cannot be recorded. Product and Finance must decide whether to support one. | `create_credit_memo` and `return_shipment` in `lib/commands/orders.ts` |
| P04 | If a price, address, source or deposit changes after cart review, submit is refused and the buyer must review again. The message does not name what changed. | `portal_submit_quote` |
| R05 | A purchase receipt cannot record damaged quantity or what the supplier will do about it. A test pins the missing columns until this is designed. | `tests/purchasing.test.ts` |
| X10 | Confirming an order does not warn when a brand has no registration in the ship-to state. Ask MGR's Record movement proposal does; the Record movement form does not. | `app/(app)/orders/[id]/confirm/page.tsx` |

## Never checked by hand

- **O12** — a printed pick sheet with long names and several pages.
- **U05** — true 200% browser zoom. The run used a 720×450 canvas instead.
- **U06** — a screen reader on repeated quantity fields and inline errors. Pilot row V1 covers only `/work`.
- **A05** — access revoked while a page with typed input is open.
- **U01** — the rendered loading, unavailable, forbidden, not-found and server-error states, each with its next action.
- **U02** — double click, slow request, offline and reload during a save, and whether typed input survives. Only the backend replay is proven.
- **U07** — dates on a device whose timezone differs from the brewery's.

## Owner ruling

**I09** — the owner chose "Keep records and existing lifecycle" on 2026-10-24 ([#1311](https://github.com/energee/mgr-zero/issues/1311)).
Brands, water profiles and locations have no delete or archive, and the page says so. Do not add one without a new decision.

## Proposed and not built

The walkthrough accepted no new capability into release scope.
The proposals (F03, F07, F08, F19–F24) and what to decide before building one are in the
[review](../../.agents/superpowers/specs/2026-09-04-adversarial-walkthrough-review.md#capability-questions-still-open).
Ask the owner first.

## Connected jobs crosswalk

The [review](../../.agents/superpowers/specs/2026-09-04-adversarial-walkthrough-review.md#connected-jobs) defines each job.
The pilot jobs (J01, J02, J06) still need a fresh pass on the release revision.

| Job | State |
| --- | --- |
| J01 ordering, from setup to invoice | The setup checklist, CSV import, order-form remedies and buyer confirmation email it lacked are built. The all-zero shipment (O05) and the unnamed price change (P04) remain. |
| J02 picked-order adjustment: 10 ordered, 6 picked, 4 shipped, 2 put back | Proven locally, including two workers racing. |
| J03 production recall | Finished-lot and material-lot traces reach recipients. The whole job has not been walked end to end. |
| J04 taproom count, sale and refund | Proven with fixtures only. Square sandbox acceptance is deferred past the pilot. |
| J05 delivery, refusal and empty kegs | Partial acceptance, refused-beer check-in and separate empty-keg refunds are built. The whole job has not been walked end to end. |
| J06 recover a lost save, correct a mistake, export | Retry, corrections, error references and the admin export script exist. The restore rehearsal is pilot row B1. |
| J07 replace tap-board | Menu publishing to Square and the website exists. No doc here records what tap-board did or what counts as replacing it. The review lists what to settle. |
