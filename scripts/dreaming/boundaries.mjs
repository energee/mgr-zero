// Fixed arithmetic probes, never historical code. Keep the scoring references private.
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
    case 'document-total':
      // Provider amounts include tax and have no credit sign.
      return [
        ['invoice', 7600, 8056, 456],
        ['credit_memo', -7600, null, null],
        ['credit_memo', -7600, 7600, 0],
        ['credit_memo', -42400, 51792, 3392, -6000],
        ['credit_memo', -7600, 0, 0],
      ].map(([kind, merchandise, total, tax, deposit = 0]) => {
        const lines = [{ amount_cents: merchandise }];
        if (deposit) lines.push({ amount_cents: deposit });
        const local = merchandise + deposit;
        const signed = kind === 'credit_memo' ? 0 - total : total;
        return {
          input: { invoice: { kind, qbo_total_cents: total, qbo_tax_cents: tax }, lines },
          reference: total === null ? local : signed,
          probe: kind === 'invoice' && total !== null ? total : local,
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

// Only trusted integer fixtures enter SQL. Exercise both movement signs and
// include a nonzero half-step to distinguish rounding from truncation.
export function numericProbe() {
  const values = boundaries('parent-scale').flatMap(({ input }) => [-input.parentQty, input.childQty]);
  const rows = [...values, -0.015, 0.015].map(value => {
    const mills = Math.round(Math.abs(value) * 1000);
    const hundredths = Math.sign(value) * Math.floor((mills + 5) / 10);
    return `  (${value}, ${(hundredths / 100).toFixed(2)})`;
  });
  return `-- Isolated PostgreSQL test. Columns: original input, expected NEW.qty.
-- No application constraints or ledger writes are simulated here.
begin;
create temporary table measurements (raw numeric, expected numeric, qty numeric(12,2));
create function pg_temp.check_quantity() returns trigger language plpgsql as $$
begin
  if new.qty is distinct from new.expected then
    raise exception 'Input %: BEFORE INSERT saw %, expected %', new.raw, new.qty, new.expected;
  end if;
  return new;
end $$;
create trigger measure before insert on measurements
  for each row execute function pg_temp.check_quantity();
insert into measurements select raw, expected, raw from (values
${rows.join(',\n')}
) as inputs(raw, expected);
rollback;
`;
}
