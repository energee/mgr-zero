# Program 13 — QuickBooks: invoices out, payments back

Status: shipped. Code: `lib/qbo.ts` and `lib/commands/qbo.ts`. Item mapping is in
`docs/plans/qbo-beer-sales.md`. Customer matching was dropped on 2026-12-25; its design is in
`../specs/2026-10-11-qbo-customer-reconciliation-design.md`.

## Decisions

- MGR calls Intuit with `fetch`. There is no Intuit SDK. Tests inject `fetch` and never
  reach Intuit.
- A push saves the exact payload and its idempotency key before the first POST. A retry
  of a pending push sends both again, so it finds the first result instead of creating a
  second invoice.
- Tokens are read and written only through `lib/supabase/integration-tokens.ts`.
  `get_qbo_connection` returns health and never a token.
- `disconnect_qbo` disables the connection, releases the QuickBooks company, purges the
  credential and tries to revoke it at Intuit. It does not delete the row.
- `sync_qbo_payments` runs only when staff ask, with their own access. It is never a
  background job with an admin client.
- Portal **Pay** is a POST to `/portal/invoices/[id]/pay`. It checks that the invoice
  belongs to the buyer before any call to Intuit, and answers 404 when it does not. It
  reads the payment link at click time, redirects, and never stores or logs the link.
- When there is no link, the buyer sees that online payment is unavailable. The reason is
  logged on the server.

There is no `QBO_AUTH_BASE`. `.env.example` lists the names the code reads.

## Write-off

- `write_off_invoice` is Admin only and changes MGR status only. It never calls QuickBooks,
  records a payment, creates a credit or changes inventory.
- An invoice qualifies when a sync with the company it was sent to found it voided or
  deleted. A live QuickBooks invoice does not qualify.
- Since 2026-10-23 (#1228) an unpaid invoice that was never sent to QuickBooks also
  qualifies, for its remaining balance. Its recorded payments stay as they are.
- Credit memos and invoices already written off are refused.
- The write-off records who, when, and a reason of 1 to 500 characters.
- `paid_at` stays as history. Paid status, portal Pay and collected revenue exclude voided,
  deleted and written-off invoices.
