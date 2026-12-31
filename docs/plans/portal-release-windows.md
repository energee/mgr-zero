# Portal releases: orderability, pre-orders and changes after confirm

Status: Phases A and C shipped in `20261118190000_releases.sql` and
`20261118180000_order_change_reason_codes.sql`. Phase B was never built.
`docs/plans/release-pool-and-ceilings.md` (2026-11-19) replaced it, and also
changed batch quantities and mixed carts. How staff use releases:
`content/docs/staff-guide.mdx#releases`.

## Owner decisions (2026-11-18)

1. Staff **release** beer for ordering by hand, one at a time. Nothing opens
   automatically.
2. A release points at a **planned batch** or at **packaged stock**.
3. **Admin and sales** can release, edit and withdraw.
4. Packaged stock stays orderable by default. Staff control portal
   orderability **per SKU** (`skus.portal_from_stock`). Staff ordering is
   unaffected.
5. Superseded: per-customer allocations (Phase B).
6. Orders are **date-based**, and a cart may mix stock and release items.
   Since 2026-11-19 the cart splits into one order per ship date.
7. A **pre-order** (submitted) is subject to change until the brewery
   **confirms** it.
8. A confirmed order can still change, because product goes missing or gets
   damaged. Governance keeps that rare: fixed reason codes, the buyer sees why,
   and staff get a report (Phase C).
9. Superseded with 5: a buyer sees their own reserved quantity.
10. A release cannot drop below its confirmed quantity. Pre-orders above a
    lowered release are flagged for staff.
11. Staff can deprioritize a customer with a **release delay** (0 to 60 days,
    default 0). A release is hidden from that customer, and refused at submit,
    until that many whole brewery days after it opened. Stock offers are
    unaffected.

## Phase A: orderability and releases

`private.release_state` owns every count and the open or closed state.
`private.assert_portal_offers` is the submit guard.

- A buyer sees a SKU when it is priced on their channel and at least one offer
  is open. One SKU can show both a stock offer and a release.
- A batch has one unwithdrawn release per SKU, including one whose order-by date
  has passed. Expired releases of unpackaged batches stay editable and
  withdrawable on the brand page. After a withdrawal the package can be released
  again.
- By default a batch release ships from the batch's ready date: the brew date, or
  the planned date until brewed, plus **Days to package**. A stock release ships
  from today. Staff can change **Ships from** when they release.
- A stock release cannot exceed what is available to
  promise less what other releases still claim.
- Submit locks the release rows, then refuses a line when the release is
  withdrawn, past its order-by date, or its batch is packaged or cancelled; when
  it exceeds what remains; when the requested date is before the ships-from
  date; or when a line without a release is for a SKU that is not orderable from
  stock.
- Packaging closes a batch release. Any uncancelled packaging run on the batch
  counts, even one only scheduled, the same signal the packaging projection
  uses. Packaged units then follow **Orderable from stock**.
- Withdrawing a release keeps orders already submitted. Staff handle them at
  confirm.
- Lowering a release below confirmed plus pre-ordered is allowed. Confirm order
  then flags those pre-orders **Over release**. It flags a line **Slipped** when
  its batch's ready date is now later than the requested date.

Tests cite this plan's task numbers: A1–A2 (who may release, and its limits),
A4–A5 (what a buyer can order), A8 (the release form), A11 (the confirm flags).

### Remaining quantity

Remaining is the release quantity minus `order_lines` that carry its
`release_id` on orders that are submitted, confirmed, picked or shipped. A
shipped line counts what shipped. Drafts do not count. A release shows buyers
**Few left** or **Sold out**, not a count; a refused order says what is left. A
stock offer reads **From stock** and shows no badge.

A line must keep its `release_id` through every edit, including a staff save of
a buyer's draft. A dropped release lets the next buyer order beer that is
already spoken for.

The stock offer leaves out what releases still claim:

- an open stock release claims its quantity less what is confirmed on it,
  because confirmed lines already hold allocations;
- a packaged batch release claims its unconfirmed pre-orders.

## Phase B: per-customer allocations (superseded)

The design reserved part of a release for each customer. It suggested the split
from 90 days of shipped history in the same format, held 20% back, and pooled
unused amounts after a date. The owner first deferred it as not needed
(2026-11-18), then chose ceilings, which limit a customer but hold no beer.
`release-pool-and-ceilings.md` says when reserved amounts would come back.

## Phase C: governed changes after confirm

What ships must match what the customer sees, so confirmed orders stay
changeable through `adjust_order_lines`.

- A change to a confirmed or picked order needs a reason code: `short`,
  `damaged`, `customer_request`, `brewery_error` or `other`. A note is optional,
  and `other` requires one. A submitted order's change keeps free text and takes
  no code.
- The buyer's order page shows each change with its reason and line
  differences. It never shows who made it or the staff note.
- **Changes after confirm** (`list_order_changes`) lists them for staff by
  reason, staff member and customer. Since `20261224091200_short_pick_in_changes.sql`
  both lists also show short picks, under the fixed reason `short_pick`.

## Not built (ask before adding)

- Rule-based automatic releases.
- A brand-level orderability switch. The control is per SKU.
