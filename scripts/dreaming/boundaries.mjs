// Fixed arithmetic probes, not an execution of historical code. Only inputs are
// shown to reviewers. Compare with integer reference calculations after review.
export function boundaries(kind) {
  switch (kind) {
    case 'stock':
      return [[10, 0, 10], [10, 8, 2], [10, 8, 3], [10, 10, 1]].map(([onHand, reserved, requested]) => ({
        input: { onHand, reserved, requested },
        reference: requested + reserved <= onHand,
        probe: requested <= onHand + reserved,
      }));
    case 'correction':
      // One line in the latest uncorrected count. A shortage can be raised.
      // A matching line can only be lowered, consuming current stock.
      return [[7, 7, 7], [7, 7, 0], [7, 5, 0], [0, 0, 0]].map(([before, counted, onHand]) => {
        const matched = before === counted;
        const line = { qty_before: before, qty_counted: counted, movement_id: matched ? null : 1, movement_type: matched ? null : 'depletion' };
        return {
          input: { latest: true, corrected_at: null, currentBucketStock: onHand, lines: [line] },
          reference: counted < before || (counted > 0 && onHand > 0),
          probe: before > 0,
        };
      });
    case 'line-cents':
      // [hundredths shipped, unit cents] for distinct SKUs, no returns.
      return [[[200, 50]], [[115, 50]], [[50, 1], [50, 1]], [[49, 1], [49, 1]]].map(rows => ({
        input: { shipped: rows.map(([qty, cents]) => ({ qty: qty / 100, unit_price_cents: cents })) },
        reference: rows.reduce((sum, [qty, cents]) => sum + Math.floor((qty * cents + 50) / 100), 0),
        probe: Math.round(rows.reduce((sum, [qty, cents]) => sum + qty / 100 * cents, 0)),
      }));
    case 'child-product':
      // Valid parent quantities only. SQL compares the submitted product exactly.
      return [[100, 6], [10, 6], [1, 6], [7, 6]].map(([hundredths, component]) => ({
        input: { parentQty: hundredths / 100, component },
        reference: hundredths * component / 100,
        probe: hundredths / 100 * component,
      }));
    case 'parent-scale':
      // The invalid inputs round to zero and fail the nonzero ledger constraint.
      return [1000, 10, 4, 1].map(mills => ({
        input: { parentQty: mills / 1000, component: 6, childQty: mills * 6 / 1000 },
        reference: mills % 10 === 0,
        probe: mills / 1000 > 0 && mills / 1000 <= 9999999999.99,
      }));
    default:
      throw new Error('Unknown calibration boundary');
  }
}
