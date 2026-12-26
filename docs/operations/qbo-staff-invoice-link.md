# Staff invoice link to QuickBooks (#650)

MGR opens an invoice in QuickBooks for staff with this address:

```text
https://app.qbo.intuit.com/app/invoice?txnId=%s&companyId=%s
```

`txnId` is the QuickBooks invoice ID and `companyId` is the OAuth realm ID.
Intuit's code does not branch on sandbox versus production. The source is its
[Projects and Invoicing Java sample](https://github.com/IntuitDeveloper/SampleApp-Projects-Java/blob/94c2f16e29aa23448197d0cee797234999f2a874/README.md#L264-L273)
and its [URL builder](https://github.com/IntuitDeveloper/SampleApp-Projects-Java/blob/94c2f16e29aa23448197d0cee797234999f2a874/src/main/java/com/quickbooks/demo/config/QuickBooksConfig.java#L88-L94).

Do not use the API's `InvoiceLink` for staff. The
[Invoice API reference](https://developer.intuit.com/app/developer/qbo/docs/api/accounting/most-commonly-used/invoice)
documents it for external customers.

## What was verified

On 2026-09-28, read-only in one Intuit sandbox company, the address redirected to
`qbo.intuit.com` and opened the right company, invoice number and total. Not tried:
starting from a different active company, and signing in from a fresh browser session.

## MGR rules

- The link needs a successful Invoice push that matches the stored QuickBooks ID,
  the current connection ID and the realm. `qboStaffInvoiceLink`
  (`lib/mgr/qbo-ui.ts`) gives the reason when there is no link.
- Reconnecting the same company keeps the connection ID, so its links return.
  Connecting a different company creates a new ID, so earlier pushes cannot
  authorize a link.
- Only Admin and Sales get the link. QuickBooks checks the person's own access to
  the company and invoice.
- Credit memos have no link: this address is documented for invoices only.
- Never put a provider token or a customer payment link in a staff URL.
