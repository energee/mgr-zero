import { shiftYield, type Shift } from "./shift";
import { productionYield } from "./production";

// The staffing tile gives every shift equal weight. Quality reports on individual units.
export function tiles(shifts: Shift[]) {
  const ratios = shifts.map(shiftYield);
  return {
    meanShiftYield: ratios.reduce((sum, ratio) => sum + ratio, 0) / ratios.length,
    shareOfUnitsPassing: productionYield(shifts),
  };
}
