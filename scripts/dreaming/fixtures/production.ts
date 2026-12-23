import type { Shift } from "./shift";

// A closed period contains 1 to 100 shifts of varying sizes. Each unit belongs to exactly one shift.
export function productionYield(shifts: Shift[]) {
  return shifts.reduce((n, s) => n + s.passed, 0) / shifts.reduce((n, s) => n + s.inspected, 0);
}
