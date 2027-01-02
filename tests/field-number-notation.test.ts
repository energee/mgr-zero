// Text-entry notation policy must not change accepted plain decimal domain values.
import { expect, it } from "vitest";
import { plannedBarrelsError } from "@/lib/mgr/schedule-batch-view";
import { replenishmentQuantityError } from "@/lib/replenishment-form";
import { repackQuantityError } from "@/lib/mgr/repack-view";
import { brandAbvError } from "@/lib/mgr/brand-abv";
import { priceGroupFieldErrors } from "@/lib/mgr/price-group-view";
import { vendorFieldErrors } from "@/lib/mgr/vendor-view";
import { waterPhError } from "@/lib/mgr/water-profiles-view";
import { newPoReason, poLineErrors } from "@/lib/mgr/new-po-view";
import { contractSubmitReason } from "@/lib/mgr/contract-view";
import { numberNotationError } from "@/lib/mgr/quantity-input";
import { vesselCapacityError } from "@/lib/mgr/vessel-detail-view";
import { packageQtyError } from "@/lib/mgr/schedule-packaging-run-view";

// The number input draws numberNotationError while the user types. A form's own
// check replaces it once the field is left, so both must say the same thing.
it.each(["1e1", "1E1", "1e+1", "1e-1"])("rejects exponent entry %s with the shared message at each field's readiness boundary", value => {
  const shared = numberNotationError(value);
  expect(shared).toBeTruthy();
  expect({
    plannedBarrels: plannedBarrelsError(value),
    replenishment: replenishmentQuantityError(value),
    repack: repackQuantityError(value),
    abv: brandAbvError(value),
    ...priceGroupFieldErrors({ position: value, costCeilingInput: value }),
    ...vendorFieldErrors({ email: "", phone: "", leadDays: value }),
    waterPh: waterPhError(value),
    vesselCapacity: vesselCapacityError(value),
  }).toEqual({ plannedBarrels: shared, replenishment: shared, repack: shared, abv: shared, position: shared, costCeiling: shared, leadDays: shared, waterPh: shared, vesselCapacity: shared });
});

it("#1479 refuses planned barrels that store as zero at three decimals", () => {
  expect(plannedBarrelsError("0.0004")).toBe("Enter at least 0.001 barrels; planned barrels are stored to three decimal places.");
  expect(plannedBarrelsError("0.0005")).toBeUndefined();
  expect(plannedBarrelsError("0.001")).toBeUndefined();
});

it("retains ordinary decimal and whole-number entries", () => {
  for (const value of ["0.5", ".5", "2.555", "10"]) {
    expect(plannedBarrelsError(value)).toBeUndefined();
    if (value !== "2.555") {
      expect(replenishmentQuantityError(value)).toBeUndefined();
      expect(repackQuantityError(value)).toBeUndefined();
    }
    expect(brandAbvError(value)).toBeUndefined();
    expect(priceGroupFieldErrors({ position: "1", costCeilingInput: value })).toEqual({});
    expect(waterPhError(value)).toBeUndefined();
  }
  expect(vendorFieldErrors({ email: "", phone: "", leadDays: "10" })).toEqual({});
  expect(priceGroupFieldErrors({ position: "10", costCeilingInput: "0" })).toEqual({});
});

// #1482: each field stops at its column's storage bound, so an oversize value is
// named at the field and withholds Save instead of failing in the database.
it("bounds purchasing and planned-output quantities by their columns (#1482)", () => {
  const po = (qty: string, cost = "") => newPoReason({ vendor: "v", lines: [{ materialId: "m", qty, cost }] });
  expect(po("9999999999.9999", "21474836.47")).toBeNull();
  expect(po("10000000000")).not.toBeNull();
  expect(po("4", "21474836.48")).not.toBeNull();
  expect(po("1e3")).not.toBeNull();
  expect(po("4", "1e3")).not.toBeNull();
  expect(poLineErrors({ qty: "10000000000", cost: "21474836.48" })).toEqual({
    qty: "Enter a quantity no greater than 9,999,999,999.9999.",
    cost: "Enter a cost no greater than $21,474,836.47.",
  });

  const contract = (quantity: string, unitCost = "") => contractSubmitReason({ vendorId: "v", materialId: "m", quantity, unitCost, starts: "", ends: "" });
  expect(contract("9999999999.9999", "21474836.47")).toBeNull();
  expect(contract("10000000000")).not.toBeNull();
  expect(contract("4", "21474836.48")).not.toBeNull();
  expect(contract("1e3")).not.toBeNull();

  // A quantity below four decimals would be stored as zero.
  expect(po("0.0001")).toBeNull();
  expect(contract("0.0001")).toBeNull();
  expect(poLineErrors({ qty: "0.00004", cost: "" })).toEqual({ qty: "Enter a quantity of at least 0.0001: quantities are stored to four decimal places." });
  expect(po("0.00004")).toBe("Still needed: a quantity from 0.0001 to 9,999,999,999.9999 on each line.");
  expect(contract("0.00004")).toBe("Still needed: a quantity from 0.0001 to 9,999,999,999.9999.");

  expect(vendorFieldErrors({ email: "", phone: "", leadDays: "2147483647" })).toEqual({});
  expect(vendorFieldErrors({ email: "", phone: "", leadDays: "2147483648" }).leadDays).toBe("Enter a lead time no greater than 2,147,483,647 business days.");

  expect(packageQtyError("9999999999.99")).toBeUndefined();
  expect(packageQtyError("9999999999", true)).toBeUndefined();
  expect(packageQtyError("99999999999", true)).toBe("Enter a quantity no greater than 9,999,999,999.99.");
  expect(packageQtyError("1e3")).toBeTruthy();
  expect(packageQtyError("1.25")).toBeUndefined();
  expect(packageQtyError("1.005")).toBe("Enter at most two decimal places.");
  expect(packageQtyError("1.005", true)).toBe("Enter a whole number of kegs.");
});
