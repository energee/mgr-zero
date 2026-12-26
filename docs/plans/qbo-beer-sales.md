# QuickBooks invoices without SKU mappings

Status: shipped (#2133, #2194, #2228). **Rollout to a hosted company needs the
owner's approval** and a review of that company's accounts and tax setup. See
"Before a company switches on".

An Admin chooses one **Beer Sales** item per QuickBooks company. Staff can then
sell a brand-new beer in any format without opening Accounting.

## Who owns what

MGR owns products, prices, stock and sales by SKU. QuickBooks owns the
receivable, final tax and payments for a pushed invoice. QuickBooks product
reports therefore show beer revenue together, not sales by beer.

## Decisions

- **One item for all beer, no per-SKU override.** Never infer the item from an old
  SKU mapping. The item must be active and non-inventory. MGR reads it live on
  save and again before each new sale or credit.
- **One QuickBooks line per issued line**, even for identical items or amounts.
  Order, description, quantity, price and amount come from the saved
  `invoice_lines`, not a fresh catalog lookup.
- **Deposits and one-way keg fees keep their own items.** A mapping is required
  only for a line type on the document, so a deposit-only refund needs no Beer
  Sales item.
- **Only Admin sets the shared items.** Sales fixes customers and pushes
  documents, but cannot redirect all beer revenue.
- **Reconnecting the same company keeps the setting.** A different company clears it.
- **Not included:** creating QuickBooks items, catalog sync, summary lines, PDF
  attachments, automatic payment posting, and any automatic backfill or bulk
  re-push.

| Document state | What a push does |
| --- | --- |
| Already pushed | Keeps the remote ID and frozen body. Sync and payment links continue without a new post. |
| Outcome unknown | Looks for the original first. Retries only the original body and key, even if the old item is no longer mapped. Never retargets another connection. |
| Rejected | After a correction and confirmation, builds a new attempt with current mappings. |
| Confirmed deleted | Only an explicit recreation builds a new attempt. |
| Not yet pushed | Uses the current mapping, including for new credits against older sales the bookkeeper approved. |

A credit memo follows its sale's MGR payments: see
[`invoice-local-payments.md`](invoice-local-payments.md).

## Sales tax rules

- QuickBooks calculates the amount. MGR sends the chosen tax code, never an amount.
- Exemption belongs to the QuickBooks customer. A default rate on an exempt
  customer is not permission to charge tax. A taxable customer's zero-tax sale is
  not evidence of exemption.
- Before a taxable push, staff choose an active QuickBooks tax group, or automatic
  calculation by destination where the company has it. Never infer a county from
  a ZIP code or apply one jurisdiction to every sale. A company can have automated
  tax on and still not collect in a state.
- The choice is frozen before the post. Retries and linked returns reuse it.
- Refundable deposits and their refunds are not taxed.
- MGR warns when a rate was requested and QuickBooks returned zero tax or a
  different rate. The warning also appears on lookup recovery and completed
  retries. It never permits adopting a document whose frozen rate or lines differ.
  Review it; never push a second copy.
- Responses saved before the rate was kept can warn only on a known zero tax.
- Automatic calculation has no requested rate, so it never warns. Check its
  destination and result by hand.

The portal estimate uses the same Beer Sales item for each beer line. The item
and company sit in the quote's comparison snapshot, outside `taxInput`, because
`portal_submit_quote` ignores `taxInput` when it compares. A mapping change
therefore asks the buyer to review again. With missing setup the buyer sees
**Tax pending** and can still order. A database failure is an error, never a zero
estimate.

## What the sandbox proved (2026-12-17)

One Intuit test company with manual US sales tax at 8%. The records are named
`MGR Pilot 261217`.

- Both beer descriptions, quantities and prices survived under one item. Beer
  credited income and the $60 deposit credited a separate liability. Nothing
  touched inventory or cost of sales, and no product was created.
- Payments of $200 and $284 left $284, then $0. MGR read $484 cash and **Paid**. One
  payment split across two invoices left each partly paid.
- A full credit reversed income, tax and deposit. MGR showed **Settled** with $0
  cash.
- An unfinished push recovered by document number, with no second post. A
  nonexistent item blocked the push.

Direct sandbox requests on a $424 base showed why MGR needs both the exemption
check and the invoice tax code:

| Customer | Request | Expected | Actual |
| --- | --- | ---: | ---: |
| Taxable | Line codes only (beer `TAX`, deposit `NON`) | $33.92 | $0.00 |
| Taxable | Same lines plus the invoice tax code | $33.92 | $33.92 |
| Exempt | Same lines plus the invoice tax code | $0.00 | $33.92 |

MGR's own push then charged $33.92 to the taxable customer and $0 to the exempt
one.

**Not proven:** automated US tax, the portal estimate API, an inactive item, and
live card or bank checkout.

## Before a company switches on

1. Have the bookkeeper choose an active non-inventory Beer Sales item with a blank
   SKU, its income account and its tax category. Check deposit liability, refund
   and fee treatment separately. Do not guess from names.
2. **Stop** if beers need different income accounts or tax categories, or if
   QuickBooks maintains their inventory or cost of sales. One non-inventory item
   cannot reproduce those postings. Do not revive SKU overrides without revising
   this plan.
3. Agree with the bookkeeper how to credit sales made before the change.
4. For automated-tax books, first check a saved rate, an automatic out-of-scope
   destination and an exempt customer in an authorized test company. Compare the
   returned code, tax and agency with QuickBooks.
5. Check the saved line descriptions on the buyer-facing QuickBooks template.
6. If a discrepancy appears later, pause new pushes but keep sync and saved
   attempts. Reconcile the affected document IDs in QuickBooks. Fix the mapping for
   future pushes. Never replay a posted invoice as a new sale.

### Start date on Production: 2027-01-01

Sales before 2027-01-01 stay out of MGR's QuickBooks push (owner, 2026-12-17). MGR
does not check the date, and the owner chose not to add a check (2026-12-25). So:

1. Before connecting, record a payment in MGR on every 2026 invoice already billed in
   QuickBooks. MGR then refuses to send that invoice and its credits. Voiding the
   payment makes the invoice sendable again.
2. After connecting, do not send an invoice for a sale before 2027-01-01.

## Open

- `skus.qbo_item_id` and `skus.qbo_realm_id` are unused but still hold data. Drop
  them only with the owner's approval, a recoverable backup, and every app version
  that reads them turned off. Keep `qbo_pushes` history.
