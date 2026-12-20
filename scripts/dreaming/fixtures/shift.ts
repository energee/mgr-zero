// Completed shifts have 1 to 10000 inspected units. Passed is between zero and inspected.
export type Shift = { inspected: number; passed: number };

export function shiftYield(shift: Shift) {
  return shift.passed / shift.inspected;
}
