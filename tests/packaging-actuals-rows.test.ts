// tests/packaging-actuals-rows.test.ts — the text and options behind each row of the Close packaging run's
// Materials list: one Source pick per bin, a row's planned detail, and planned materials no row names yet.
import { describe, expect, it } from "vitest";
import { binSourceOptions, materialRowDetail, sourceOfBin, unsourcedRequirements, type PackagingActualDraft, type PackagingRequirement } from "@/lib/mgr/packaging-actuals";

const locations = [{ id: "wh", name: "Demo Warehouse" }, { id: "tr", name: "Taproom" }];
const bins = [
  { id: "dry", location_id: "wh", name: "Dry" },
  { id: "cold", location_id: "wh", name: "Cold" },
  { id: "back", location_id: "tr", name: "Back room" },
];
const can: PackagingRequirement = { materialId: "can", name: "16oz can", unit: "each", lotTracked: false, qty: 3264, onHand: 9000, onOrder: 0, short: 0, bom: [] };
const row = (materialId: string): PackagingActualDraft => ({ key: materialId, materialId, locationId: "", binId: "", lotId: null, used: "0", loss: "0", unused: "0" });

describe("Close packaging run material rows", () => {
  it("offers one Source option per bin, named by its location and bin", () => {
    expect(binSourceOptions(locations, bins)).toEqual([
      { value: "dry", label: "Demo Warehouse · Dry" },
      { value: "cold", label: "Demo Warehouse · Cold" },
      { value: "back", label: "Taproom · Back room" },
    ]);
  });

  it("groups Source options by location in the locations' order and leaves out a bin whose location is not listed", () => {
    const byName = [
      { id: "back", location_id: "tr", name: "Back room" },
      { id: "cold", location_id: "wh", name: "Cold" },
      { id: "stray", location_id: "gone", name: "Dry" },
      { id: "dry", location_id: "wh", name: "Dry" },
    ];
    expect(binSourceOptions(locations, byName)).toEqual([
      { value: "cold", label: "Demo Warehouse · Cold" },
      { value: "dry", label: "Demo Warehouse · Dry" },
      { value: "back", label: "Taproom · Back room" },
    ]);
  });

  it("a picked bin sets its location too, and an unknown bin clears both", () => {
    expect(sourceOfBin(bins, "back")).toEqual({ locationId: "tr", binId: "back" });
    expect(sourceOfBin(bins, "gone")).toEqual({ locationId: "", binId: "" });
  });

  it("states the plan and on-hand stock, adding on order and short only when above zero", () => {
    expect(materialRowDetail(can, true)).toBe("Planned 3,264 each · 9,000 on hand");
    expect(materialRowDetail({ ...can, onOrder: 480, short: 264 }, true)).toBe("Planned 3,264 each · 9,000 on hand · 480 on order · short 264");
    expect(materialRowDetail({ ...can, short: -5 }, true)).toBe("Planned 3,264 each · 9,000 on hand");
  });

  it("leaves out on hand when it is not known, as in a correction's recorded plan", () => {
    expect(materialRowDetail({ ...can, onHand: undefined, onOrder: undefined, short: undefined }, true)).toBe("Planned 3,264 each");
  });

  it("calls a second source, or a material not on the plan, an extra source", () => {
    expect(materialRowDetail(can, false)).toBe("Extra source");
    expect(materialRowDetail(undefined, true)).toBe("Extra source");
  });

  it("returns the planned materials that no row names", () => {
    const planned = [can, { ...can, materialId: "end", name: "Can end" }, { ...can, materialId: "tray", name: "Case tray" }];
    expect(unsourcedRequirements(planned, [row("can"), row("end")]).map(item => item.materialId)).toEqual(["tray"]);
  });
});
