# Record an invoice payment in MGR without QuickBooks (#1045)

Status: shipped. Later changes are folded in below: write-off (#1228), credit
netting (#1627) and credit memos that follow their sale (#2194).

Admin or Sales record a payment on an invoice QuickBooks never received. MGR's
own record then drives that invoice's paid state, balance and overdue flag, and
its row in the Invoices register. Before this, a brewery without QuickBooks
never saw an overdue invoice.

## Owner decisions

2026-10-22, on #1045:

> - Only invoices with **no QuickBooks identity** (no `qbo_invoice_id`) can take a local payment.
> - Payments go in a ledger (amount, received date, method cash/check/ACH/other, optional reference, actor). Corrections are made by voiding, never by editing or deleting.
> - The MGR-derived balance drives paid, overdue and AR for those invoices.
> - A QBO push of an invoice that has local payments is refused, with a reason, rather than reconciled automatically.
> - Only Admin and Sales can write.

The triage comment of the same day also binds: a null QuickBooks balance is
never treated as zero, as paid, or as an inferred amount owed.

2026-10-23, on #1045: every default Q1–Q10 below is approved. "Those invoices"
means every invoice whose balance the ledger owns (Design 2), not only invoices
that already have a payment.

2026-10-23, on #1228: an invoice the ledger owns can be written off for its
remaining balance. Its recorded payments stay as they are.

## Design

1. **Ledger.** `invoice_payments` holds one row per payment and
   `invoice_payment_voids` one row per void. Both are append-only: a correction
   is a reversal row, as in the inventory ledger.
2. **Who owns the balance.** MGR's ledger owns an invoice's balance when all of
   these hold. `invoiceLedgerOwnsBalance` (`lib/mgr/invoice-state.ts`) is the
   one TypeScript owner of the rule.
   - It is an invoice, not a credit memo.
   - QuickBooks has never identified it (`qbo_invoice_id` is null).
   - No push is pending for it, on any connection (Q3).
   - No push of it ever succeeded, in any company (Q4).
   - Nothing outside the ledger marked it paid: no `paid_at` without a local
     payment or a linked credit (Q7).

   Then the balance is the line total minus unvoided payments minus live linked
   credits. Otherwise the balance is QuickBooks' and may be unknown.
3. **Paid state.** `paid_at` is stored although it could be derived, so every
   existing reader of paid state works unchanged. That is safe: an invoice's
   lines are frozen at issue, the ledger's writers hold the invoice row lock, and a
   payment is refused once `paid_at` is set. The one exception to frozen lines is
   `correct_refused_delivery`, which refuses an invoice with any payment, credit or push. It is the brewery-local start of
   the latest received day among the unvoided payments, so a backdated payment
   cannot date it early. A void that drops below the total clears it.
4. **Nothing to pay.** A ledger-owned invoice whose total is $0.00 or less reads
   **No payment due**. It is never overdue and takes no payment.
5. **Push refusal.** `start_qbo_push` refuses an invoice with an unvoided local
   payment, and `record_invoice_payment` refuses an invoice with a pending push.
   Both lock the invoice row first, so an invoice can never reach QuickBooks
   with a payment already on it.
6. **Collected cash.** `invoice_totals.collected_cents` stays QuickBooks-only.
   `local_paid_cents` is the ledger's sum beside it. A report that wants all
   cash collected adds `local_paid_cents` for a ledger-owned invoice.

Warehouse reads invoices but not `qbo_pushes`, so the reads take push facts from
`invoice_push_facts`. A direct `qbo_pushes` select would show Warehouse a pending
or previous-company invoice as ledger-owned, with an inferred balance.

## Credit memos

**Credits reduce the balance (#1627).** Live credit-memo lines linked by
`credited_invoice_line_id` lower an MGR-owned invoice's balance. Gross totals and
cash stay unchanged. A credit that closes the balance also sets `paid_at`, as the
closure marker the unpaid query and the portal read. Staff see **Settled**, not
the cash-only **Paid**. Voiding a payment reopens only the net amount still due.
A voided or deleted credit memo stops reducing the balance.

Excess credit stays a signed negative balance, labelled **Credit balance**. It is
never overdue and takes no payment. It is not proof of a refund. QuickBooks-owned
balances are never netted again locally.

**A credit memo follows its sale (#2194).** `start_qbo_push` refuses a new push of
a credit memo while the sale it credits has an unvoided local payment. Otherwise
QuickBooks would credit a sale it never billed. A credit push that is already
pending stays retryable. `record_invoice_payment` refuses a payment while a credit
memo of that invoice is pending or pushed: QuickBooks must get the sale too.

The push is refused in the same way when the sale was written off, voided or
deleted (#2717). `public.credited_sale_block` is the one rule for both reasons.
The push, the invoice page, the unsent list and Today's count read it. It gives no
reason while the memo's own push is pending, so that memo stays listed and
retryable. Writing off a sale whose credit memo was already sent stays allowed.

## Q1–Q10

| # | Rule | Why, and what it costs |
| --- | --- | --- |
| Q1 | A payment above the remaining balance is refused. | No refund or carry-forward to model. |
| Q2 | Credit memos reduce the balance. | Replaced the first default (no netting), which left a returned invoice owing the credited amount (#1627). |
| Q3 | No payment while a push is pending on any connection. The balance stays unknown. | A push that finishes after the payment would give a paid invoice a QuickBooks identity. **Cost:** a push left pending when the QuickBooks company changes never resolves. `start_qbo_push` and `finish_qbo_push` raise MG409 for it, so that invoice can take no push, payment or write-off. |
| Q4 | No payment on an invoice ever pushed, even after a company change clears its identity. It reads **Payment status unavailable** and can be pushed to the current company. One already marked paid still reads **Paid**. | The purge erased the evidence, not the money. The ledger would show money collected in the old company as owed. **Cost:** at a brewery that leaves QuickBooks for good, such an invoice never takes an MGR payment. |
| Q5 | For a ledger-owned invoice the portal shows a status, never a balance, so a partial payment shows no remaining amount. Online pay stays QuickBooks-only. | A balance needs a new `portal_invoices` column. |
| Q6 | A written-off invoice takes no payment. | Write-off means nothing is collected. |
| Q7 | A historical invoice (`not_synced`) takes no payment. | `record_historical_order` already set `paid_at`; a second record would double-count. |
| Q8 | Only an unvoided payment blocks a push. | A voided payment did not happen. |
| Q9 | Admin can write off an unpaid ledger-owned invoice (#1228). | Otherwise an uncollectable or mistaken invoice reads **Overdue** forever. MGR has no void for an invoice QuickBooks never received. |
| Q10 | A received date before the invoice's issue date is allowed. A date after today in the brewery's zone is refused. | A buyer can pay at order time. **Cost:** `paid_at` can be earlier than the issue date. |

## Not built

- Reconciling a local payment into QuickBooks, or pushing a QuickBooks Payment.
- Refunds, and applying credit to a different invoice.
- Voiding a local invoice.
- Online pay for a local invoice, or its remaining balance in the portal.
- An AR total or aging report. The register is the AR list.
- Showing who recorded a payment. The actor is stored, not displayed.
