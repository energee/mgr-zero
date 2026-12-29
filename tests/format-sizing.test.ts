import { describe, expect, it } from "vitest";
import { formatCommandInput, formatNameError, formatSizing, packageVolume, toFormatViewProps } from "@/lib/mgr/format-view";

const format = (patch = {}) => toFormatViewProps({ format: { id: "f", name: "", basis: "packaged", package_type: "keg", keg_size: "half_bbl", bbl_per_unit: 0.5, ...patch } });

describe("package sizing", () => {
  it("explains why a new can format cannot be created", () => {
    const model = format({ package_type: "can", bbl_per_unit: null });
    expect(formatSizing(model)).toMatchObject({ valid: false, error: "Enter the size of one container to continue." });
    expect(formatSizing({ ...model, volumeValue: "16", unitsPerCase: "" })).toMatchObject({ valid: false, error: "Enter a whole number of containers per package, at least 1." });
    expect(formatSizing({ ...model, composed: true })).toMatchObject({ valid: false, error: "Enter a format name to continue." });
    expect(formatSizing({ ...model, volumeValue: "16", unitsPerCase: "24" })).toMatchObject({ valid: true, error: undefined });
  });
  it("names an existing packaged format before Create, matching the trimmed-name index (#1488)", () => {
    expect(formatNameError("½ bbl keg", [" ½ bbl keg ", "16 oz can"])).toBe("A format named ½ bbl keg already exists.");
    expect(formatNameError("¼ bbl keg", ["½ bbl keg"])).toBeUndefined();
    expect(formatNameError("½ BBL keg", ["½ bbl keg"])).toBeUndefined();
  });
  it("derives standard keg volume and name without a second input", () => {
    expect(formatSizing(format())).toMatchObject({ name: "½ bbl keg", bbl: 0.5, valid: true });
    expect(formatSizing({ ...format(), kegSize: "sixth_bbl" }).bbl).toBeCloseTo(1 / 6);
    expect(formatSizing({ ...format(), kegSize: "fifty_l" }).bbl).toBeCloseTo(50 / (31 * 3.785411784));
  });
  it("calculates a case from container size and count and restores them on edit", () => {
    const model = format({ package_type: "can", keg_size: null, units_per_case: 24, bbl_per_unit: 384 / 3968 });
    expect(model.volumeValue).toBe("16");
    expect(formatSizing(model)).toMatchObject({ name: "24 × 16 oz cans", bbl: 384 / 3968, valid: true });
    expect(formatSizing({ ...model, unitsPerCase: "12" }).volumeLabel).toBe("1.5 gal");
    for (const count of ["", "0", "1.5", "Infinity"]) expect(formatSizing({ ...model, unitsPerCase: count }).valid).toBe(false);
  });
  it("does not magnify rounding on cases made from single 16 oz and 12 oz cans", () => {
    expect(packageVolume(24 * 0.00403226, "can")).toBe("3 gal");
    expect(packageVolume(24 * 0.00302419, "can")).toBe("2.25 gal");
  });
  it("keeps a 12-pack of 19.2 oz cans at 1.8 gallons after storing barrels", () => {
    const model = format({ package_type: "can", units_per_case: 12, keg_size: null, bbl_per_unit: "0.05806452" });
    expect(formatSizing({ ...model, volumeValue: "19.2", volumeUnitIndex: 0 }).volumeLabel).toBe("1.8 gal");
    expect(formatSizing(model).volumeLabel).toBe("1.8 gal");
  });
  it("preserves custom volumes and existing names", () => {
    const model = format({ name: "Special keg", bbl_per_unit: 0.4 });
    expect(model.kegSize).toBe("custom");
    expect(formatSizing(model)).toMatchObject({ name: "Special keg", bbl: 0.4, valid: true });
  });
  it("does not invent volume for composed packages or invalid inputs", () => {
    expect(formatSizing({ ...format(), composed: true, name: "Case" })).toMatchObject({ bbl: undefined, valid: true });
    expect(formatSizing({ ...format(), kegSize: "custom", volumeValue: "" }).valid).toBe(false);
  });
});
it("a rename alone preserves legacy keg metadata and exact stored sizing", () => {
  const saved = { id: "legacy", name: "⅙ Keg", basis: "packaged" as const, package_type: "keg", keg_size: "sixth_bbl", units_per_case: null, bbl_per_unit: "0.16633065" };
  const model = toFormatViewProps({ format: saved });
  expect(formatCommandInput({ ...model, name: "Renamed" }, saved)).toMatchObject({ id: "legacy", name: "Renamed", kegSize: "sixth_bbl", bblPerUnit: 0.16633065 });
});

it("preserves a legacy fleet size on volume edits without applying it to other containers", () => {
  const saved = { id: "legacy", name: "⅙ Keg", basis: "packaged" as const, package_type: "keg", keg_size: "sixth_bbl", bbl_per_unit: "0.16633065" };
  const model = toFormatViewProps({ format: saved });
  expect(formatCommandInput({ ...model, volumeValue: "0.1663" }, saved)).toMatchObject({ kegSize: "sixth_bbl", bblPerUnit: 0.1663 });
  expect(formatCommandInput({ ...model, kegSize: "half_bbl" }, saved)).toMatchObject({ kegSize: "half_bbl", bblPerUnit: 0.5 });
  expect(formatCommandInput({ ...model, packageType: "can" }, saved).kegSize).toBeUndefined();
  expect(formatCommandInput({ ...model, volumeValue: "0.1663" }).kegSize).toBeUndefined();
});

it("sends no package type rather than an empty one the enum refuses (#447)", () => {
  const model = toFormatViewProps({ format: { id: "f", name: "Legacy", basis: "packaged", package_type: null, keg_size: null, units_per_case: 1, bbl_per_unit: 0.1, composed: false } as never });
  expect(model.packageType).toBe("");
  expect(formatCommandInput({ ...model, name: "Renamed" }, undefined).packageType).toBeUndefined();
});

describe("pallet fit (Admin only, advisory)", () => {
  const saved = { id: "half", name: "Half keg", basis: "packaged" as const, package_type: "keg", keg_size: "half_bbl", units_per_case: null, bbl_per_unit: 0.5, pallet_fit: 8 };
  it("reads the saved fit and sends it only when it changed: a number, or null when cleared", () => {
    const model = toFormatViewProps({ format: saved });
    expect(model.palletFit).toBe("8");
    expect(formatCommandInput({ ...model, name: "Half" }, saved)).not.toHaveProperty("palletFit");
    expect(formatCommandInput({ ...model, palletFit: "6" }, saved)).toMatchObject({ palletFit: 6 });
    expect(formatCommandInput({ ...model, palletFit: "" }, saved)).toMatchObject({ palletFit: null });
  });
  it("sends the fit when mixed the same way", () => {
    const model = toFormatViewProps({ format: { ...saved, pallet_fit_mixed: 6 } });
    expect(model.palletFitMixed).toBe("6");
    expect(formatCommandInput(model, { ...saved, pallet_fit_mixed: 6 })).not.toHaveProperty("palletFitMixed");
    expect(formatCommandInput({ ...model, palletFitMixed: "" }, { ...saved, pallet_fit_mixed: 6 })).toMatchObject({ palletFitMixed: null });
    expect(formatCommandInput({ ...toFormatViewProps({ format: saved }), palletFitMixed: "6" }, saved)).toMatchObject({ palletFitMixed: 6 });
  });
  it("a new format sends a fit only when one was entered", () => {
    const model = toFormatViewProps({ format: { id: "new", name: "", basis: "packaged", package_type: "keg", keg_size: "half_bbl", bbl_per_unit: null } });
    expect(model.palletFit).toBe("");
    expect(formatCommandInput(model)).not.toHaveProperty("palletFit");
    expect(formatCommandInput({ ...model, palletFit: "8" })).toMatchObject({ palletFit: 8 });
  });
});
