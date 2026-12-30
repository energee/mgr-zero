# QuickBooks vendor Bill from a purchase receipt (#870)

Status: shipped 2026-10-17 (#966), to the owner's decision of 2026-10-16 on
#870. The payable is the Bill, so MGR posts a Bill from a counted receipt. It
never pushes the PO: a QuickBooks Purchase Order does not touch the books.

## Decisions

| Question | Decision | Not chosen |
| --- | --- | --- |
| Vendor mapping | Exact QuickBooks vendor ID, typed by Admin and tied to the connected company. MGR never matches by name. | A picker of QuickBooks vendors. |
| Cost | The receipt's frozen purchase-unit price × counted purchase quantity, rounded once to the cent per line. A historical receipt without a frozen purchase price keeps its movement valuation. A counted line with no recorded cost blocks the Bill. | The PO's ordered quantity or a later material price. |
| Account | One purchase account for all materials, as account-based expense lines. | One account per material category: add it only when asked. One QuickBooks item per material: it doubles inventory if QuickBooks also tracks quantity. |
| Granularity | One Bill per receipt, counting its corrections as the same receipt. | One Bill per vendor invoice across receipts: MGR has no vendor-invoice record. |
| Corrections | Correcting a receipt after its Bill posted does not touch the Bill. The receipt says **Bill posted, adjust in QuickBooks**. | A VendorCredit, or editing the posted Bill, which QuickBooks may already show as paid or edited. |
| Payment | Stays in QuickBooks. MGR reads nothing back. | A second sync for bill balances. |
| Who posts | Admin only. | Warehouse. |

## Rules that still hold

- `private.qbo_receipt_bills` freezes the exact body, company and request ID
  before the POST. A retry looks for the original Bill first, then resends the
  same bytes and request ID.
  New attempts use purchase units to avoid losing a half cent when the base-unit
  cost is a repeating decimal. Existing pending and posted Bills keep their frozen amounts.
- Only a definite QuickBooks rejection allows a corrected attempt with a new
  snapshot. A rejected Bill never posted, so its corrected attempt goes to the
  currently connected company. A pending one stays with its original company.
- Only the latest receipt revision can start a Bill.
- The Bill carries no due date, so QuickBooks applies the vendor's own terms.
- Connecting a different company clears the vendor and purchase account mappings.
