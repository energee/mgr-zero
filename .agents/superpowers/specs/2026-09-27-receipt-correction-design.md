# Purchase receipt corrections (#647)

Status: shipped as `correct_purchase_receipt` (Admin, Warehouse). It uses the material
compensation rule in `2026-09-27-actual-brew-record-design.md`.

## Replacement receipt

- A correction appends a receipt with `corrects_receipt_id` and a reason. The original
  receipt, its lines and its movements never change. A receipt has at most one successor.
- The replacement is for the same purchase order and must include every original line.
- The purchase unit, conversion factor, material name and unit freeze when goods are
  received. A correction uses those, never today's values.
- An old receipt with no saved factor can be corrected only when its movement and count
  prove the factor. Otherwise it is refused.
- The correction can change counted quantity, lot, best-by date, actual unit cost, and the
  receiving location and bin (cost and location since #1638 and #1662). The receipt date
  stays.
- A cancelled purchase order cannot be corrected.

## Lots

- A new lot code selects or creates that lot. It never renames a shared lot.
- A best-by date can change only when the lot belongs to this receipt's chain alone and is
  unused. There is no separate lot-edit command.
- Old receipts with no saved lot details say so. Today's lot details are not filled in as
  original facts.

## Stock and cost

- The correction posts the exact opposite of each original movement, then new `receipt`
  movements. A counted quantity of zero posts none.
- A used receipt can be corrected. It is refused when stock would go below zero, or when
  the lot it moves away from has already been used.
- Purchase-order status is recomputed in the same transaction, so a received order can
  become partly received again. An order closed short stays closed (#806).
- `material_last_cost` ignores compensated receipts. A corrected old receipt keeps its place
  in time, so it never outranks the cost of a later delivery.
- Lock lots before the material ledger, as receiving does.

There is no vendor-return workflow.
