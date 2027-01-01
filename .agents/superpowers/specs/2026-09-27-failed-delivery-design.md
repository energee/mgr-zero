# Failed and partial delivery (#618)

Status: shipped. Decided 2026-09-27. It implements D2, D17 and D18 of
`2026-09-27-v1-completeness-audit.md`. It replaced the older rule that every stop must be
delivered before the route returns.

**Why:** a refused stop could only be closed by confirming it as delivered, which billed
the full quantity.

## Outcome of a stop

- A closed stop is `delivered`, `partial` or `refused`. The outcome is derived from the
  refused quantities. `delivered_at` means "closed at".
- An order line holds ordered, shipped and refused quantities. Accepted is shipped minus
  refused, plus anything corrected below, and is not stored.
- `confirm_delivery` takes the refused lines, so the driver has one action.
- `signedBy` is required when anything was accepted. It is optional for a full refusal.
- A partial or refused stop needs a reason: customer refused, damaged in transit, wrong
  item, or other. Other needs a note. `closed` is valid only on rows from before
  2026-10-11 (#813).
- Refused units close on the order. There is no backorder, and the order stays `shipped`.
- A refusal moves no stock (D17).
- A route can return when every stop has an outcome. Refused units stay outstanding until
  they are checked in.

## Billing

- **On delivery:** the invoice covers accepted units only, for beer, keg deposits and
  one-way keg fees. A full refusal creates no invoice.
- **Invoice now:** the existing invoice does not change at the stop. The credit comes with
  the return.

## Check-in restores stock

- Outstanding is refused units minus corrected units and minus units already returned
  against the order's `sale_removal` rows. Both return paths write those links, so one figure covers both.
- **On delivery:** `check_in_refused_return` (Admin, Warehouse, no second approval) posts
  `return_in` against the original removal. This keeps the SKU and lot. Damaged units also
  post a `loss`. It refuses more than is outstanding.
- **Invoice now:** **Return and credit** (Admin, Sales) is both the check-in and the credit.
  Warehouse never creates credits.
- A return counts in the month it is checked in. State totals net it against the original
  destination through `source_movement_id`.
- Shipping a keg posts `shipped`. Checking in refused keg beer posts `returned` only up to the
  customer's recorded holding for that pool and size (#815, #2749); the beer check-in still succeeds.
  If a previously Lost shell is physically back in the bin but missing from its shell count after
  check-in, staff record Found without a customer for the missing quantity. Found restores bin stock,
  not customer Lost history or any deposit mismatch after a refund.

## Correcting a mistaken refusal

- `correct_refused_delivery` (Admin) records how much of a refusal was really delivered, in
  `order_lines.qty_refusal_corrected`. The recorded outcome and `qty_refused` never change,
  and each correction is a `refusal_corrected` order event. Accepted is shipped minus
  refused plus corrected.
- It takes only beer still outstanding and not on a reorder that can still change. A
  shipped reorder sent and billed other beer, so it does not block the correction. It moves
  no stock, because a refusal moved none.
- **Invoice now:** the invoice already bills the beer and does not change. A closed one
  (written off, voided or deleted) stays closed and the correction bills nothing, which
  is what Delivered would have left. The form says so, because it cannot be undone.
- **On delivery:** `private.bill_delivery`, which `confirm_delivery` also uses, creates the
  invoice or rewrites its lines. An invoice that was pushed, paid, credited, written off or
  is dated in a filed period is never changed: the correction is refused.

## Other stops

- **Transfer stop:** it can be refused too. The transfer stays `in_transit` until **Cancel
  transfer** or a later receipt. No stock moves at the stop.
- **Unattempted stop (#813):** `leave_delivery_for_later` deletes the delivery row and
  records `delivery_not_attempted` on the order. The document is free for a later route. It
  creates no refusal, invoice, stock change or driver note.

## Out of scope

- Sending refused beer out again. The replacement is a new order (D18).
- A vendor-return or backorder engine.
