# MGR v1 scope decisions (completeness audit)

Decided 2026-09-27 from an audit of revision `be1079352a06`. The audit found v1 not
yet feature complete. Its findings F01–F15 (#613–#626 and #580) are all closed, and
the required work below has shipped. What is left is provider acceptance and
hosted release: #311 and `docs/operations/pilot-gate-status.md`.

This document owns the v1 product boundary and the D-numbers other docs cite.
A ruling made after 2026-09-27 is marked **Later**.

**Feature complete** means a supported role can do the work through the live
screens, see the result, hand it to the next role, and recover from ordinary
mistakes without direct database edits. A screen that shows fixture data does not
count.

When sources disagree, trust them in this order: the decisions here, then current
product and schema decisions, then the live screens and customer guides, then the
original specs. Progress logs are history, not proof.

## Outside v1

- State excise-tax calculation and filing-ready state forms (D1)
- A vendor-returns subsystem (D6)
- Live water-salt suggestions, acids and per-stage water targets (D8)
- Historical brand-by-period variance trends (D11)
- Recent-lot suggestions when receiving a PO (D12)
- QuickBooks invoice-email delivery status inside MGR (D14)
- Automatic background payment reconciliation (D5)
- Adopting an existing Square catalog as an onboarding flow (D7)
- A DTC store, other POS or chat providers, voice, multicurrency, automatic
  QuickBooks entity creation, and serial keg tracking

Do not build scheduling optimization, generalized accounting or generic abstraction
cleanup to "complete" v1.

## Decisions

**D1 — Distributor state reporting.** V1 gives auditable totals by destination state
and an export of the supporting transactions: volume, sales, returns and adjustments.
The facts must reconcile to the totals. Cover every destination actually served, not
a fixed PA/OH pair. State excise calculation and filing-ready state forms are outside
v1; filing stays external. This does not defer the TTB work.
Design: `2026-09-27-destination-state-report-design.md`.

**D2 — Permanently refused delivery.** Invoice-on-delivery stays in v1. A stop can
record a refused or failed outcome. Returned quantities and lots are recorded, stock
comes back through a return linked to the document, and the route can finish. Never
require a false delivery confirmation, a generic stock adjustment or a database edit.
Design for D2, D17 and D18: `2026-09-27-failed-delivery-design.md`.

**D3 — Production record.** V1 keeps a frozen record of the recipe and process version
actually brewed, the actual ingredient lots and quantities, and packaging material
use, returns and losses. Corrections preserve history. Planning and volume tracking
alone are not enough. Designs: `2026-09-27-actual-brew-record-design.md` and
`2026-09-27-packaging-actuals-design.md`.

**D4 — Existing-account access.** A person who already has an account accepts an
invitation while signed in as that account. Consent and membership are checked before
access is granted. This also restores a removed member, through a new invitation.
Never attach an account silently, and never require deleting the account.

**D5 — Notifications and payment sync.** V1 has a reliable buyer order-confirmation
email and a manual QuickBooks payment sync run by an operator. Show the last
successful sync and any errors, so users know when payment status may be stale.
Automatic background reconciliation is outside v1.

**D6 — Receipt correction.** A correction is tied to the original receipt and PO. It
corrects stock and PO quantities, keeps the original history, and is refused when
later consumption conflicts with it. A stock count alone is not enough. This covers
recording mistakes, not vendor returns. Design: `2026-09-27-receipt-correction-design.md`.

**D7 — Square catalog direction.** Create the catalog in MGR, then publish items and
variations to Square (`publish_pos_menu`, `publish_pos_item`). Adopting an existing
Square catalog is not a v1 flow. Never change or delete unrelated items that were
already in Square. Inbound sales are still needed for variance. Still to verify
against real Square: first publish, updates, retirement, duplicate retry, conflicts and
recovery (#311).

**D8 — Water-salt suggestions: deferred until after v1.** This replaced an earlier
ruling to include them. Recipes record water profiles, volumes and salt additions
(`recipe_water_additions`), and the brewer enters each addition. No live screen or guide
may present suggestions or the ion read-out as working. The starting point after v1 is
`2026-09-14-water-salt-suggestions-design.md`: six ions in ppm, mash and sparge volumes,
identified salt materials, and brewery source-water defaults, through the shared
calculator. Acids, mash-pH prediction and per-stage targets stay out of that work. The
separate mash-pH plan is also deferred until after v1 (owner, 2026-12-26):
`docs/plans/recipe-mash-ph.md`.

**D9 — Material count units.** Counting in base units, with clear unit labels, is
enough for v1. **Later:** the owner asked for pack counting on 2026-11-28 (#1936). The
form accepts packs and converts them. The ledger still takes base units only.

**D10 — Material count lot preview.** Show every affected lot and its adjustment before
the count is confirmed. A shortage takes the earliest best-by lots first; an overage goes
to the newest lot. The saved adjustment must match the preview, and changed stock must
not silently pick different lots. There is no manual lot editing.

**D11 — Taproom variance trends: deferred.** Comparing counted depletion with expected
POS consumption is enough for v1. Trends by brand and period are not a v1 promise.

**D12 — PO receiving lot suggestions: deferred.** Staff enter the lot code from the
package. Lot validation, best-by entry, expected-lot prefill where supported, and
receipt history all stay.

**D13 — Readings on the Batches list.** The list shows an active batch's latest
fermentation reading and offers a direct action to record one. Never infer a vessel or
invent a reading. Empty and unavailable states stay explicit.

**D14 — QuickBooks invoice-email status: deferred.** Staff check invoice email in
QuickBooks. A successful push is not proof that an email was delivered. This does not
defer the confirmation email in D5.

**D15 — Open in QuickBooks.** An MGR invoice links to its QuickBooks invoice in the
connected company. Show the link only when the remote identity is known. Never invent a
URL or imply that an unpushed invoice is in QuickBooks. Unavailable, deleted and
disconnected states say so.

**D16 — Customers missing email.** Accounting shows a count of customers with no email
and a shortcut to review them. The count and the list use the same rule and the same
role boundary. It is a readiness check, not proof that an address works.
Rule: `2026-10-11-qbo-customer-reconciliation-design.md`, Portal login email readiness.

**D17 — Partial delivery acceptance.** A stop may accept part of a shipment. If 10 cases
ship and 8 are accepted, invoice 8 at the shipment's saved prices and track the refused
2 until they are physically back. Keep the source lots. A retry must not invoice or
restock twice. Recording a refusal restores no stock.

**D18 — Demand after a refusal.** Refused quantities close on the original order. If the
customer wants a replacement, Sales makes a new order; nothing is backordered. History
keeps ordered, shipped, accepted and refused quantities. The physical return stays open
until the beer is received or otherwise resolved.

**D19 — When brewing consumes stock.** Ingredient quantities and lots are recorded with
the brew-day record, in one transaction. The recipe may prefill them, but a person
confirms them. Only that save changes stock, so on-hand still includes material used in
a brew that is not recorded yet. Recording use step by step during the brew is outside
v1. **Later:** a turn can be recorded with its ingredients pending and reconciled
afterwards (#2351, 2026-12-23; `brewing-domain.md`, Pending brew ingredients).

## Defaults adopted with D1–D19

| Area | Rule |
|---|---|
| Frozen brew record | Uses the recipe version pinned to the batch, plus the values confirmed at brew day. Later catalog edits cannot change it |
| Production corrections | A linked correction with a reason and compensating entries. Refuse one that would invalidate later stock, and say why |
| Packaging actuals | At close, review plan against actual use, unused returns and loss. Never deduct an unused return, and never treat the plan as confirmed use |
| Failed-delivery return | Warehouse or Admin checks it in: actual quantities, source lots and bin. No new role and no second approval. Good beer becomes available; damaged beer posts as a loss |
| Route and stock return | A finished route can still have a return outstanding, and that stays visible. Returning the truck does not check beer into stock |
| Shortage reason | A short pick captures its reason. Shipping less than was picked needs one too. **Later:** the owner ruled on 2026-12-25 that every short order carries a reason before it ships, so shipping less than was *ordered* needs one (#2528). Staff and the buyer see it. An unchanged reason is not asked for twice |
| Unstarted plans | Cancel or reschedule before physical work is recorded. Keep the record, and drop it from requirements |
| QuickBooks setup | Exact-ID mapping. MGR never picks a record by name |
| Beer in process | Label a current tank figure as current, never as period end. **Later:** a past period now computes its period-end balance from dated facts (`20261030031120_compliance_in_process_at_period_end.sql`) |
| Documentation | Fix a claim the product does not support. Do not build a model to match old prose |
