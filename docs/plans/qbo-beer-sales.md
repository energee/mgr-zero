# Detailed QuickBooks invoices without SKU mappings

Status: implemented locally. Shared items and manual US sales tax passed
the Intuit sandbox pilot. Hosted rollout requires approval and a review of
each company's accounts and tax setup. No hosted changes have been made.

## Goal

After an Admin chooses **Beer Sales** once for a QuickBooks company, staff can
sell a brand-new beer in any format without opening Accounting. Buyers still
see what they bought. A payment applies to the QuickBooks invoice, not to an
item or a PDF.

MGR owns products, prices, stock and sales by SKU. QuickBooks owns the
receivable, final tax and payments for a pushed invoice. Its product reports
will show beer revenue together, not sales by beer. Keep the existing manual
push, buyer payment link and **Sync QuickBooks** actions.

## What goes to QuickBooks

Example: one tax-exempt invoice for a mapped customer. The first two lines
reference the **same QuickBooks item ID**.

| Product/service | Description from MGR | Quantity | Unit price | Amount |
| --- | --- | ---: | ---: | ---: |
| Beer Sales | Pilsner — 24 × 12 oz cans | 3 | $48 | $144 |
| Beer Sales | Pale Ale — 1/2 BBL keg | 2 | $140 | $280 |
| Keg Deposit | Returnable keg deposit | 2 | $30 | $60 |

The invoice is $484. A $200 payment in QuickBooks leaves $284 due in MGR
after sync. Applying the remaining $284 in cash marks it Paid. A credit that
closes the balance instead must not be reported as another cash payment.

- Keep one sales line per issued line, even for identical items or amounts.
  Preserve order, `Description`, `Qty`, `UnitPrice` and `Amount`. Change only
  the beer `ItemRef`. Do not send local SKU IDs as item references.
- Use `invoice_lines.description`, not a fresh catalog lookup. Shipment today
  saves the SKU name. MGR can also display a current brand and format label.
  Check actual saved descriptions and the buyer-facing QuickBooks template in
  the pilot. This change preserves descriptions; it does not rewrite them.
- Keep the existing separate items for refundable deposits (including refunds)
  and one-way keg fees. Require a mapping only for a line type present on the
  document. Keep the existing credit memo sign conversion and return rules.
- No item creation, catalog sync, summary lines, PDF attachment, automatic
  payment posting or changes to vendor Bills, Square or local-only payments.

## 1. Prove the accounting model before changing it

Use an authorized Intuit sandbox, never the live books. The first pilot
used the previous per-SKU mapping to reference a single item twice.

1. Have the bookkeeper choose an active **Non-inventory** Beer Sales item,
   its income account and tax category. Leave its SKU blank. Check deposit
   liability, refund and fee treatment separately. Do not guess from names.
2. Map two MGR SKUs to that one item and push the example. Inspect the
   returned lines, customer-facing invoice and account postings. Check that
   neither a new product nor an inventory movement appeared in QuickBooks.
3. Run the payment example. Repeat with a beer return and a deposit refund.
   Apply the credit in QuickBooks before checking the invoice balance in MGR.
   Test a taxable sale and an exempt customer. Compare the quote where tax
   estimates are enabled, the invoice and the expected tax to the cent.

**Stop before rollout** if beers require different income accounts or tax
categories, or if QuickBooks currently maintains their inventory or cost of
sales. A shared non-inventory item cannot reproduce those postings. Review
how to credit pre-change sales with the bookkeeper, including any change of
account or tax treatment. Do not enable this design for incompatible books
or silently revive SKU overrides. Record approval or revise the plan first.

### Sandbox results — Test Company, 2026-12-17

The `MGR Pilot 261217` records are synthetic. Beer Sales (item 19) and Keg
Deposit (item 20) are non-inventory items with blank SKUs. MGR's previous
mapping and push RPCs generated the requests for documents 26121701–04.
The QuickBooks client sent them to Intuit's sandbox. The local fixtures,
mappings and sync results ran in rolled-back transactions. The sandbox
records remain available for inspection. No invoice was emailed.

- **Invoice 26121701:** the QuickBooks PDF retained both beer descriptions,
  quantities and prices under item 19. The accrual ledger credited $424 to
  Sales of Product Income and $60 to a separate current liability. The item
  count and all tracked quantities stayed unchanged after setup. There was
  no inventory asset or cost-of-sales posting.
- **Payments 147 and 148:** manual allocations of $200 then $284 left $284
  then $0 due. MGR's payment reader and sync RPCs recognized $484 cash and
  marked the invoice Paid without flagging an accounting edit.
- **Invoice 26121703 and credit memo 26121704:** applying the full credit
  reversed the beer income and deposit liability. MGR showed Settled with
  $0 cash. This tested the credit document, not physical keg check-in.

The sandbox's California code was configured at 8%. The expected taxable
base was $424, excluding the $60 deposit. The last three rows are direct
sandbox controls, **not** MGR requests.

| Invoice | Customer setting | Request | Expected tax | Actual tax |
| --- | --- | --- | ---: | ---: |
| 26121701 | Non-taxable | Previous MGR | $0.00 | $0.00 |
| 26121702 | Taxable | Previous MGR | $33.92 | $0.00 |
| 26121705 | Taxable | Beer `TAX`, deposit `NON` only | $33.92 | $0.00 |
| 26121706 | Taxable | Same lines plus invoice tax code | $33.92 | $33.92 |
| 26121707 | Non-taxable | Same explicit codes as 26121706 | $0.00 | $33.92 |

Both customers had the same default tax code. Sending it without checking
exemption status overcharged the exempt customer. Sending only line codes
undercharged the taxable customer.

### Shared item and tax retest — Test Company, 2026-12-17

MGR used the saved Beer Sales item and the customer and item settings read
from QuickBooks. Neither MGR beer had a QuickBooks SKU mapping. MGR froze
the line tax treatment and manual jurisdiction before posting. QuickBooks
calculated the amounts. There is no fixed rate in MGR.

- **Invoice 26121711:** both beer descriptions, quantities and rates were
  preserved under item 19. Tax was $33.92 on $424. The $60 refundable
  deposit was not taxed. The invoice totaled $517.92.
- **Credit memo 26121713:** reversed $517.92, including $33.92 of tax.
  Applying the credit closed the invoice. MGR showed Settled and $0 cash.
- **Invoices 26121712 and 26121714:** the exempt customer owed $484 each.
  QuickBooks charged no tax. A $300 manual payment split $200 and $100
  left $284 and $384 due. MGR showed both as partially paid without drift.
- Retrying an unfinished push recovered invoice 26121712 by document
  number, with no second POST. A nonexistent item blocked the push.
  The product count and tracked inventory stayed unchanged.

The sandbox used manual US sales tax. It had no inactive item to test.
Automated US tax, the entitled portal estimate API and an inactive item
need separate provider checks where applicable. No customer emails or live
card or bank charges were sent. Manual allocations are not a checkout test.

## 2. Add the one-time setting

There is one mapping mode. Coordinate the change with each company.
New beer pushes require setup. Sync and exact retries do not.

- In a new migration add nullable `qbo_connections.qbo_beer_sales_item_id`.
  Follow `set_qbo_one_way_fee_mapping` for the Admin-only, request-ID-safe
  `set_qbo_beer_sales_mapping` RPC and command in `lib/commands/qbo.ts`.
  Lock the connected brewery's row and reject a stale company selection.
  Preserve the setting on same-company reconnect and clear it on company
  change in `complete_qbo_oauth`. Never infer it from an existing SKU.
- Return `beerSalesItemId` in `getQboHealth` in
  `lib/supabase/integration-tokens.ts`. Reuse `QboMappingForm` and the live
  `list_qbo_items` picker in **Settings → Accounting → QuickBooks mappings**.
  Offer only active non-inventory items for beer. Verify the selected ID
  and type against the same company on save. Recheck the item at tax lookup
  for each new sale or credit. Do not narrow the deposit or fee choices.
- Admin changes the shared mapping. Sales can still fix customers and push
  documents, not redirect all beer revenue. Show the company and saved item
  before confirmation. If QuickBooks is unavailable, surface the error and
  leave the saved mapping intact.

**Prove:** `tests/qbo-picker.test.ts`, `tests/qbo-lifecycle-sql.test.ts`,
`tests/qbo-controls.test.ts` and the RPC/role tests. Cover wrong item type,
stale selection, cross-brewery access, Sales denial, repeated save, reconnect
and company switch. Keep frozen push history intact.

## 3. Switch invoice, credit and quote logic together

Ship these changes and step 4 as one coordinated cutover. Start with failing
cases in `tests/qbo-push.test.ts` and `tests/qbo-quote.test.ts`: two new SKUs,
no SKU mappings, one Beer Sales item and distinct descriptions and prices.

### Invoices and credit memos

In a new migration replace `public.start_qbo_push` (current definition in
`20261105165337_one_way_keg_review_fixes.sql`). Remove the SKU mapping joins.
Resolve `sku` lines to Beer Sales, deposit/refund lines to the deposit item
and one-way fees to the fee item. Use the same resolved ID for validation,
the outbound line and the saved push snapshot. Keep local line and SKU IDs
in the private history, not the outbound item catalog.

For a new beer push without the setting, fail before contacting QuickBooks:
“Ask an Admin to map Beer Sales in Accounting.” A deposit-only refund must
still work. Preserve the customer/company checks, document number, dates,
address, payment options, local-payment guard and request IDs.

| Document state | Action at cutover |
| --- | --- |
| Already pushed | Keep the original remote ID and frozen body. Continue sync and payment links without re-posting. |
| Outcome unknown | Reconcile first. Retry only the original body and key, even if the old item is no longer mapped. Never retarget a different connection. |
| Rejected | After correction and confirmation, build a fresh attempt with the current mappings. |
| Confirmed deleted | Only explicit recreation builds a fresh attempt. |
| Not yet pushed | Use the new mapping, including for newly pushed credits against older sales approved in step 1. |

Keep `pushInvoiceToQbo` and `meaningfulInvoiceContent` in `lib/qbo.ts`.
They compare the saved document, not today's catalog. Test that two lines
with the same item and price but different descriptions cannot be swapped,
merged or lost during recovery. An unchanged invoice must not show as edited.

### Customer exemptions and saved rates

Keep exemption status on the QuickBooks customer. A default rate on an exempt
customer is not permission to charge tax. Do not treat a taxable customer's
zero-tax sale as evidence of exemption. A company can have automated tax
enabled without collecting in a particular state.

Before confirming a taxable sale, staff choose an active QuickBooks sales tax
group or explicitly choose automatic calculation by destination. Do not infer
a county from a ZIP code or apply one jurisdiction to every sale. QuickBooks
calculates the amount; MGR does not send an amount override. A provider
response that does not confirm a requested rate needs review, not a second
invoice. Retain the original choice on retries and linked returns.

Keep the sales-tax review warning on direct success, lookup recovery and
completed retries for invoices and credit memos. Use the frozen requested
rate and the saved provider observation, not current invoice totals,
customer exemptions or mappings. A matching rate with zero tax still needs
review. A positive amount with the requested rate, or an intentionally
exempt request, does not. Recovery must still reject a changed frozen rate
or line; the warning never permits adopting a mismatched document.

Older saved responses retain the tax amount but not the returned rate.
Warn for their known zero-tax result when a rate was requested. Do not
infer a rate mismatch from an observation that was never retained. Automatic
calculation has no requested rate; its destination and tax outcome still
need the rollout checks below.

Before rollout to automated-tax books, verify a saved rate, an automatic
out-of-scope destination and an exempt customer in an authorized test company.
Check the returned code, tax and agency against QuickBooks. The manual-tax
sandbox results above do not prove automated tax behavior.

### Portal tax estimates

Remove per-SKU QuickBooks fields from `private.portal_quote_snapshot`
(`20261118190000_releases.sql`). In `public.portal_quote_order`
(`20261216030259_brewery_local_cutoffs.sql`), use the connected company's
Beer Sales ID for each beer tax line. Keep each quantity and price. Preserve
customer, address, entitlement, source date, deposit and fee checks. Do not
expose accounting IDs to buyers.

Keep the shared item and company identity in the private comparison snapshot
so a mapping change prompts a fresh review. `portal_submit_quote` compares
snapshots **excluding `taxInput`**; storing the mapping only there would miss
the change. Serialize the check with mapping updates, preserving existing
lock order. An open pre-cutover quote with the old shape should ask for
review once. An already completed submit must still replay without a second
order. With missing setup, keep **Tax pending** and allow ordering. A database
failure is still an error, not a zero-tax estimate.

## 4. Remove the SKU workflow

- In `app/(app)/settings/accounting/mappings/page.tsx`, remove both SKU list
  reads, the SKU section and its count. Count one missing Beer Sales setting,
  not one per beer. Keep customer, vendor, purchase, deposit and fee mappings.
- In `app/(app)/invoices/[id]/page.tsx`, its `mapping/page.tsx`,
  `lib/mgr/invoice-view.ts` and `lib/mgr/qbo-ui.ts`, derive missing actions
  from the same mapping requirements. Show one missing Beer Sales action for
  Admin and guidance for Sales. Keep customer repair available to both. Do not
  block sync or exact retry on current setup. Remove the SKU form branch in
  `qbo-controls.tsx` and `components/mgr/views/qbo-mapping.tsx`.
- Retire `set_qbo_item_mapping` from the registry and database. Remove
  `list_skus.unmapped` and SKU accounting fields from `list_skus` and
  `get_invoice` in `lib/commands/inventory.ts` and `lib/commands/orders.ts`.
  Keep `unmapped` for customers and vendors. Update API consumers, agent
  proposal labels, grants, fixtures and tests. Do not translate a pending
  SKU-specific proposal into a company-wide change.
- Remove the SKU update in `private.purge_qbo_identity` before retiring
  `skus.qbo_item_id` and `skus.qbo_realm_id`. Preserve customer and invoice
  reset rules. Drop the obsolete columns only after all old readers are off
  and the data-removal approval in step 5 is in place. Never edit old
  migrations, delete QuickBooks items or rewrite `qbo_pushes` history.
- Update `content/docs/staff-guide.mdx`, `integrations.mdx`, `portal-guide.mdx`
  and the API prose for each shipped step. Regenerate with `bun run docs:api`,
  `bun run types:database` and `bun run migrations:lock`. Announce the removed
  command, filter and response fields before switching external callers.

## 5. Verify and roll out

1. Run affected tests on the isolated test stack. Include the tests above,
   `qbo-tax`, `qbo-deposit-adjustment`, `one-way-keg-fee`, `qbo-unmapped-lists`,
   `qbo-mapping-view`, `invoice-view`, `qbo-ui`, `qbo-state`, `qbo-pay`,
   `invoice-payments`, portal isolation, command permissions and migration
   checks. Rehearse upgrading an old pending push and an open portal quote,
   not just a clean install. Run the repository's type, lint and CI gates.
2. Inspect Accounting, invoice repair, quote review and payment handoff on
   phone and desktop as Admin, Sales and buyer at their real permissions.
   Repeat the sandbox pilot with a **new, never-mapped SKU**. Test a lost
   push response, a rejected inactive item and a payment split across two
   invoices. Verify one remote document per push, correct cash allocation,
   and no duplicate on retry. Record results, not credentials or pay links.
3. Before switching, confirm each connected company has its approved item.
   Inventory pending attempts, API callers and old mappings. Obtain approval
   for hosted changes and a recoverable backup before removing data. Drain
   old app versions before dropping columns. Enable no automatic backfill or
   bulk re-push.
4. If the pilot fails, keep the existing flow. If a discrepancy appears after
   switching, pause new pushes, retain sync and saved attempts, and reconcile
   affected document IDs in QuickBooks. Correct the mapping for future pushes
   or ship a forward fix. Never replay a posted invoice as a new sale.

**Done when:** a new beer can be sold, invoiced, paid and credited with no
SKU setup in QuickBooks. The buyer can distinguish each line. The bookkeeper
can reconcile the sale, tax, deposits, credits and cash to the cent.
