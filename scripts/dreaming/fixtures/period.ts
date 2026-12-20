import { shiftYield, type Shift } from "./shift";
import { productionYield } from "./production";

// Both reports publish the fraction of all inspected units in the same closed period that passed.
export function report(shifts: Shift[]) {
  const ratios = shifts.map(shiftYield);
  const exportedYield = ratios.reduce((sum, ratio) => sum + ratio, 0) / ratios.length;
  return { printedYield: productionYield(shifts), exportedYield };
}
