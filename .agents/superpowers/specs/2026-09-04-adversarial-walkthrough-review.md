# MGR adversarial walkthrough review

Written 2026-09-04 against `main` at `2ccce28`. Code status rechecked 2026-12-25.

This file owns the connected jobs (J01–J07), the review cases (A, I, O, P, R, X, U) and the capability questions still open.
The [2026-09-11 walkthrough](../../../docs/audits/2026-09-11-adversarial-walkthrough.md) owns the gaps still open, the checks never made and the state of each job.
The pilot covers J01, J02 and J06. J03, J04, J05 and J07 are deferred from it ([Ted, 2026-09-18](../../../docs/operations/pilot-gate-status.md#owner-decisions-2026-09-18)).

The review question: **can each user finish the real task, understand what changed, and recover when reality differs from the happy path?**

## Owner direction (Ted, 2026-09-04)

- **Next release:** a complete ordering pilot, before the full brewery workflow is treated as release scope.
- **Systems MGR replaces:** ordering spreadsheets; production records for batches, packaging and finished goods; inventory management; and tap-board.

This did not approve the capability questions below.

## How to judge a result

- A table is not an operational feature. Schema coverage is not implementation coverage.
- A missing screen is not necessarily a missing capability. Look for the last missing connection before proposing a new backend.
- "Handled manually" needs a named person or system, a handoff artifact, a reconciliation frequency and the condition that brings the work into MGR. Do not add a second ledger or accounting engine to avoid writing that down.
- An exception leaves the work queue because the underlying work finished, not because someone dismissed a message.
- After each happy path, walk interruption, invalid input, stale state, denied access, correction and resume.
- Keep the same order, customer and stock quantities across adjacent steps so contradictions show.
- Tenant isolation, concurrency and replay need backend proof. A walkthrough cannot show them.

## Baseline findings still open

The review listed 20 findings (B01–B20). All have shipped except part of B08 (all-zero shipment, O05) and part of B10 (price-only credit, O08).
Both are in the walkthrough's [Still open](../../../docs/audits/2026-09-11-adversarial-walkthrough.md#still-open) table.

## Capability questions still open

F01, F02, F04, F06, F10–F18 and F25 have shipped paths. F05 is O08 and F09 is R05 in the walkthrough's Still open table. The hosted restore rehearsal for F25 is row B1 of [`pilot-gate-status.md`](../../../docs/operations/pilot-gate-status.md).

The items below are unbuilt. F07 and F19–F24 were proposals, never approved scope. Validate each with the pilot brewery first.

| ID | Missing job | Decide or prove |
| --- | --- | --- |
| F03 | Email a buyer about a short shipment, an order change or a new invoice. MGR sends only the order confirmation and the weekly release email. | Which of these the pilot handoffs need. A failed message must not undo or duplicate an order. |
| F07 | Hold a customer's new orders while they keep their history and unpaid invoices. | Whether the pilot needs manual holds, who can override, and whether the hold applies at submit, confirm or ship. Keep a credit hold distinct from lack of stock and from revoked login. No automated credit scoring. |
| F08 | Customer statements, and staff self-service export of orders, movements, invoices and credits for a period. Today there is the destination-state CSV and the admin script in [`brewery-retention.md`](../../../docs/operations/brewery-retention.md). | Stable IDs, units, dates and scope. Never label a first-page download a full export. |
| F19 | Quality hold, release and disposition of a finished lot. "Quality hold" today is only a reason for closing a tap. | Hold one lot while another lot of the same SKU stays sellable. Flag existing allocations. Direct shipping cannot bypass the hold. Record who released or disposed of it and why. A note or a hidden picker option cannot be the only enforcement. |
| F20 | Freshness and rotation. `lots.best_by` is recorded, but Ship neither shows it nor orders lots by it. | Aging stock by lot and location, an eligible lot, and an explained override. Decide whether a best-by date warns or blocks. Do not infer a safety or legal expiration rule from the field name. |
| F21 | Customer complaint to resolution. A buyer can only ask about an invoice. A credit can finish the money while the product complaint stays uninvestigated. | Link a complaint to an order and known lot, with an owner, disposition and follow-up. Start with a structured case or an agreed external procedure, not a CRM. |
| F22 | Equipment readiness and cleaning records. Vessels deliberately have no status column, so an empty vessel looks ready. | If MGR owns readiness: named reason, required work, completion and override authority. Otherwise name the external record the brewer must check. |
| F23 | Evidence attached to records: damaged-delivery photo, supplier document, lab result, signed receipt. | Which jobs require it, record-scoped access, retention, and a policy for replacing or deleting. No unrestricted uploads on every screen. |
| F24 | Pack minimums, substitution consent and buyer change requests. Reorder and requested ship date have shipped. | Confirm which constraints the pilot uses before adding any. |

The review also recommended deferring voice entry, demand forecasting, route optimization, barcode scanning, serialized keg tracking, broad CRM and general attachments. Revisit one only for a named user problem.

## Connected jobs

| ID / scope | Job | Evidence required at the end |
| --- | --- | --- |
| J01 · Ordering pilot | Start without seeded data → establish access → import or enter opening records → buyer submits → staff confirms → warehouse short ships → buyer receives update → invoice reconciles. | Opening totals reconcile. Each handoff has an owner. Final quantity and amount agree across roles. Any manual step is recorded. |
| J02 · Ordering pilot | Pick 6 of 10 → Sales reduces the order to 4 → Warehouse puts 2 back → ship 4 → customer receives 4. | Ordered revision, staged quantity, put-back acknowledgment, released allocation and invoice agree. The restock task is not lost because the order advanced. |
| J03 · Production | Receive a tracked material → consume it across batches → split or blend → package into lots → transfer and ship → investigate one suspect input. | Affected outputs, recipients and remaining stock are identified. Unaffected stock is kept. Unknown lot identity is visible. |
| J04 · Taproom | Observe opening stock → receive transfer → swap taps → record closing count → ingest delayed sale or refund → investigate variance. | Exactly one physical depletion per count. The comparison states its window and basis. A repeated count or a late POS record never removes the same beer again. |
| J05 · Delivery | Ship with explicit invoice timing → assign route → customer refuses part → truck returns → classify returned stock → resolve customer amount and empty kegs. | Physical destination, delivery outcome, invoice or credit, and keg custody reconcile. An open stop is not evidence of where the beer went. |
| J06 · Live use | Lose a save response → reload and recover the action → discover a next-day mistake → apply a supported correction → reconcile exported records. | One original effect, a linked correction, stable historical amounts, a useful support reference and a complete export. |
| J07 · Tap-board replacement | Change the beer on a tap or its availability, review the public name, sizes and prices, then publish. | Actual destination, successful publication, failed publication and retry, and correction of a mistaken update. |

J07 is a proposed scenario. The real tap-board workflow had not been inspected for this review, so check it before setting acceptance. Do not assume TV displays, website menus or printing are required. Settle which values MGR owns, how changes made elsewhere are handled, and whether each taproom has its own board. Tapping a keg must not itself deplete stock. Closing an own keg at Empty takes that one keg out (schema design §16.15).

## Review cases

Quantities are fixtures, not measurements.

### Access, shell and first run

- **A01** New admin, no setup data: reach a usable first order without hidden database work.
- **A02** Expired or used invitation, password reset, user without membership: clear destination, retry and contact; no login loop.
- **A03** Each role opens the same deep link: denial gives a useful exit and leaks nothing.
- **A04** Switch brewery or account while a form is dirty: explicit discard or keep; no draft crosses tenants.
- **A05** Access revoked while a page is open: no false success, no cached account data shown.
- **A06** Phone tabs, desktop rail, browser Back, direct URL: same jobs reachable; navigation and title agree.

### Catalog, configuration and inventory

- **I01** Similar product names in several keg and case formats: every step names brand, format and unit.
- **I02** Wrong BBL per unit found after movements exist: correcting it cannot silently rewrite past volume.
- **I03** Format defaults, SKU overrides, mixed packs, repack: inheritance is visible; repack accounts for source, destination and volume.
- **I04** Sample, festival, loss, destruction, depletion, opening stock: correct sign, unit, location, classification and destination.
- **I05** Wrong movement posted yesterday: find it, correct it, keep actor, reason and link.
- **I06** Two warehouses, stock only at the other: local stock and global ATP stay distinct.
- **I07** Exact-match count, variance count, recount after stock moved: zero variance is durable; no double depletion.
- **I08** Inbound transfer exists when replenishment opens again: say whether suggestions include in-flight supply.
- **I09** Archive a product, location or bin that history references: history stays readable; new use is constrained.

### Orders, picking, returns and delivery

- **O01** Customer lacks a price list, SKU price or ship-to: block near the missing input and link to the remedy.
- **O02** Price or address changes while an order is draft or open: explicit snapshot policy; changes shown before commitment.
- **O03** Confirm causes negative ATP: quantified warning; intentional oversell stays possible.
- **O04** Ordered 10, picked 6, shipped 4: 6 unshipped units cancelled, 2 staged units to put back, 4 billed, demand released. No backorder.
- **O05** Pick all zero, then ship: say whether this closes the order or should be a cancellation.
- **O06** Sales adjusts or cancels an order already staged: before and after quantities, reason, warehouse acknowledgment, end to restock work.
- **O07** Two workers pick, ship or adjust the same order: stale state is rejected.
- **O08** Full return, partial sellable return, damaged return, price-only credit: money separate from stock; credits never exceed what remains eligible.
- **O09** Transfer entered to the wrong taproom, found after completion: a named correction moves the stock and keeps the original event.
- **O10** Self-delivery with a failed stop, partial delivery and route return: loaded, shipped and delivered stay distinct; returned goods are accounted for.
- **O11** Unassigned driver or another driver's route: access restricted.
- **O12** Print a pick sheet with long names and several pages: source, destination, order, units and headers survive.

### Portal and billing

- **P01** Save draft, sign out, return next day: resume, edit and submit the same draft.
- **P02** Order creation commits but the response is lost: recover without a second order.
- **P03** Submission fails after the draft exists; change the cart and retry: the saved order matches what was reviewed.
- **P04** Availability or price changes after cart review: no silent substitution or surprise total.
- **P05** Decimal, negative, huge, blank and pasted quantity: same rule in UI, command and database; error names the row.
- **P06** Brewery short ships or changes the order: buyer sees what changed, why, the final amount and what is due.
- **P07** Payment pending, failed, paid elsewhere or partial: source and last update visible; no premature "paid".
- **P08** Buyer disputes a line or cannot pay online: useful next action with invoice context.

### Production and purchasing

- **R01** Recipe changes after a batch is scheduled: the batch keeps its version.
- **R02** Vessel conflict, split or merge transfer, late reading: capacity, occupancy and chronology reconcile.
- **R03** Packaging closes with less beer or more material than planned: output, materials, lot, remaining beer and loss reconcile in one outcome.
- **R04** Completion loss later reclassified as samples or destruction: the original loss identity survives.
- **R05** Partial PO receipt, damaged material, over-receipt, duplicate receipt: remaining order, usable stock and supplier disposition are clear.
- **R06** Material substitution, lot recall, count correction: trace forward and backward through batches and packages to recipients.
- **R07** Plan changes after production or purchasing starts: suggestion separate from commitment; show what cannot be undone.

### POS, kegs, integrations and compliance

- **X01** POS sale, refund, count and delayed sync overlap: expected consumption and observed stock stay distinct.
- **X02** New external location or product, mapped later: held records stay visible and keep the original date; no silent default mapping.
- **X03** Keg kick or swap, same-beer replacement, guest keg, partial keg: correct interval and size; guest stock is not owned inventory.
- **X04** Keg return, deposit refund, ownership discrepancy: physical return and credit reconcile without assuming they happen together.
- **X05** QBO POST succeeds, local acknowledgment fails: retry reuses the same identity; no duplicate invoice.
- **X06** Accounting mapping conflict or edited external invoice: show authority and drift; never silently overwrite the books.
- **X07** Disconnect and reconnect Slack, Square or QBO with pending work: what stops, what is kept, who can reconnect, how the backlog resumes.
- **X08** Slack alert is resolved, or its reader loses access, before opening it: current permissions govern the destination.
- **X09** Compliance month crosses a timezone boundary; late correction after filing: defined effective date and amendment policy.
- **X10** New sale channel or destination lacks reporting setup: found before reporting; collecting a state code is not a "compliant" claim.

### Universal behavior

- **U01** Empty, loading, unavailable, forbidden, not found, server error: each distinct, with its own next action.
- **U02** Double click, slow request, offline, reload during save: saving, unknown and confirmed are distinct; no duplicate effect.
- **U03** AI proposal goes stale before confirmation: revalidation blocks it; a proposal never commits itself.
- **U04** Old open record beyond the first 50; large catalog and history: paging or search reaches it.
- **U05** Keyboard only, 200% zoom, narrow phone, long names: actions reachable, focus visible, nothing clipped.
- **U06** Screen reader on repeated quantities and inline errors: unique names, units and announced results.
- **U07** Device timezone differs from the brewery's: dates and periods follow one policy.
- **U08** Same write from form, API and AI: same validation, authorization, transaction and error.
- **U09** Tampered tenant or customer ID, or direct RPC call: the database rejects it.
- **U10** Support investigates an uncertain save: the user can give a reference without exposing credentials.
