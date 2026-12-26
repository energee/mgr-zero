# MGR — Slice 1B order decisions

Status: shipped (#15, merged 2026-09-01). Later changes are marked where they apply.
Keep the numbers: `00001_baseline.sql` cites decisions 3 and 7, and `tests/rls-orders.test.ts` cites 2.

Not repeated here:

- Lifecycle, short-ship, invoice timing, allocations and taproom pars:
  `2026-08-30-mgr-slice1-core-orders-design.md` §4 and §4b.
- Which status accepts which command: `lib/mgr/order-status.ts`.
- Portal releases and customer limits: `docs/plans/portal-release-windows.md`
  and `docs/plans/release-pool-and-ceilings.md`.

## Decisions

1. **Portal onboarding.** Staff invite a buyer by email against a customer
   (`invite_customer_user`). There is no self-signup.
2. **Edit rules.** Staff may add, remove or change lines while an order is
   `submitted`, `confirmed` or `picked`. Allocations change in the same transaction; a
   submitted order has none until it is confirmed. Portal
   users edit only their own `draft` orders; the portal is read-only after submit.
   - An added or raised line returns a picked order to `confirmed` (#811).
   - `orders.needs_restock` means beer picked for the order must go back. It is
     set when a picked order loses a counted line or drops below its count, when
     an order with picked beer is cancelled, and when less ships than was picked.
   - Only `confirm_restock` (Put back) clears it. Pick and ship are refused until
     then. The original rule, cleared on re-pick or ship, is gone.
3. **Change tracking.** `order_events` is an append-only log per order. The
   function that makes a change writes its event in the same transaction. The
   payload holds the smallest useful diff. This is for orders only, not a generic
   audit system.
4. **Pick and ship are two steps.** Shortage is captured at pick time. Ship
   pre-fills from the picked quantities.
5. **Invoice timing.** The ship command creates the invoice in its own
   transaction, so there is no separate invoicing step to forget. Self-delivery
   later became the exception: it can defer the invoice to `confirm_delivery`.
6. **Returns.** A credit memo always credits lines of an original invoice, at
   their original prices, with `return_in` movements for returned beer. There are
   no free-form credit memos.
7. **Portal surface.** The shop is the wholesale offer, not ATP. It lists the
   customer's priced packages by brand (½ keg, ⅙ keg, case, bottle). Buyers read their
   invoices and credit memos but change none.
   - Stock beer shows no in/low/out badge and no count. Confirm still shows staff
     the ATP.
   - Buyers never receive raw stock quantities. `portal_availability` returns
     only a coarse tier, where low is a fixed "under 20 units".
   - Staff choose what is orderable with the per-SKU **Orderable from stock**
     switch and with releases (owner, 2026-11-18). This replaced designating
     packaging-run outputs. A release may show **Few left** or **Sold out**, and a
     buyer with a limit sees their own.

**Replenishment orders** are created already `confirmed`, so a par gap holds its
allocations at once. They write `taproom_transfer` movements only: no invoice and
no `sale_removal`.
