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
    case 'line-cents':
      // [hundredths shipped, unit cents] for distinct SKUs, no returns.
      return [[[200, 50]], [[115, 50]], [[50, 1], [50, 1]], [[49, 1], [49, 1]]].map(rows => ({
        input: { shipped: rows.map(([qty, cents]) => ({ qty: qty / 100, unit_price_cents: cents })) },
        reference: rows.reduce((sum, [qty, cents]) => sum + Math.floor((qty * cents + 50) / 100), 0),
        probe: Math.round(rows.reduce((sum, [qty, cents]) => sum + qty / 100 * cents, 0)),
      }));
    case 'ledger-scale':
      // The ledger must represent both legs exactly in hundredths. Compare the
      // raw submitted child count to the exact product, even for valid inputs.
      return [[1000, 6], [100, 6], [10, 6], [101, 6], [1, 6]].map(([mills, component]) => ({
        input: { parentQty: mills / 1000, component },
        reference: mills % 10 === 0 ? mills * component / 1000 : 'reject',
        probe: mills / 1000 * component,
      }));
    default:
      throw new Error('Unknown calibration boundary');
  }
}
