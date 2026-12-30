// tests/material-count-sheet.test.ts — the pure helpers behind a material
// count (#1583): which materials a Count sheet lists in a bin, which lines a
// count sends, and how each line reads before and after its preview.
import { describe, expect, it } from "vitest";
import { countLines, countLineView, countRecordedMessage, materialsHeldAt, type MaterialCountPreview } from "@/lib/mgr/cycle-count-view";

const cans = { id: "cans", name: "Cans · 16 oz", uom: "each" };
const lids = { id: "lids", name: "Lids · 202", uom: "each" };
const salt = { id: "salt", name: "Gypsum", uom: "g" };
const kief = { id: "kief", name: "Hop kief", uom: "ml", packSize: 260, packName: "bottle" as const };
const sacks = { id: "malt", name: "Pilsner malt", uom: "lb", packSize: 55, packName: null };

describe("materialsHeldAt", () => {
  const onHand = [
    { material_id: "cans", location_id: "wh", bin_id: "shelf", qty: 3100 },
    { material_id: "lids", location_id: "wh", bin_id: "shelf", qty: "0" },
    { material_id: "salt", location_id: "wh", bin_id: "shelf", qty: "-2" },
    { material_id: "lids", location_id: "wh", bin_id: "floor", qty: 40 },
  ];
  it("lists the materials with a nonzero balance in the bin, in list order", () => {
    expect(materialsHeldAt([salt, cans, lids], onHand, "wh", "shelf")).toEqual([salt, cans]);
    expect(materialsHeldAt([salt, cans, lids], onHand, "wh", "floor")).toEqual([lids]);
    expect(materialsHeldAt([salt, cans, lids], onHand, "wh", "")).toEqual([]);
  });
});

describe("countLines", () => {
  it("sends each listed material with a quantity typed, and only those", () => {
    expect(countLines([cans, lids, salt], { cans: "3050", lids: "", gone: "5" })).toEqual([{ materialId: "cans", qty: 3050 }]);
    expect(countLines([cans, lids], { cans: "0", lids: "12.5" })).toEqual([{ materialId: "cans", qty: 0 }, { materialId: "lids", qty: 12.5 }]);
  });
  it("is null when nothing is counted or any count is not zero or more", () => {
    expect(countLines([cans], {})).toBeNull();
    expect(countLines([cans, lids], { cans: "3", lids: "-1" })).toBeNull();
    expect(countLines([cans, lids], { cans: "3", lids: "x" })).toBeNull();
  });
  it("is null for a count typed in exponent notation, in base units or in packs", () => {
    expect(countLines([cans], { cans: "1e3" })).toBeNull();
    expect(countLines([kief], { kief: "1e1" }, { kief: true })).toBeNull();
  });
});

describe("counting in packs", () => {
  it("offers the pack beside the base unit only for a material with a pack size", () => {
    expect(countLineView(kief, "", 0, null).units).toEqual(["ml", "bottles"]);
    expect(countLineView(sacks, "", 0, null).units).toEqual(["lb", "packs"]);
    expect(countLineView({ ...cans, packSize: 1, packName: null }, "", 0, null).units).toEqual(["each"]);
  });
  it("names a material counted in each by the word it is sold by", () => {
    const bottled = { id: "kief", name: "Hop kief", uom: "each", packSize: 1, packName: "bottle" as const };
    expect(countLineView(bottled, "3", 3, null).units).toEqual(["bottles"]);
    expect(countLines([bottled], { kief: "3" })).toEqual([{ materialId: "kief", qty: 3 }]);
  });
  it("keeps system and variance in each when packs have a sold-by word", () => {
    const labels = { id: "labels", name: "Labels", uom: "each", packSize: 1000, packName: "box" as const };
    expect(countLineView(labels, "", 4000, null).preview).toBe("system 4,000 each");
    const packed = countLineView(labels, "3", 4000, null, true);
    expect(packed.units).toEqual(["each", "boxes"]);
    expect(packed.preview).toBe("3 boxes = 3,000 each · system 4,000 each · variance -1,000 each · preview before recording");
    expect(countLineView(labels, "3000", 4000, null).preview).toBe("system 4,000 each · variance -1,000 each · preview before recording");
  });

  it("sends a count typed in packs as base units", () => {
    expect(countLines([kief, cans], { kief: "3", cans: "3" }, { kief: true })).toEqual([{ materialId: "kief", qty: 780 }, { materialId: "cans", qty: 3 }]);
    expect(countLines([kief], { kief: "0.5" }, { kief: true })).toEqual([{ materialId: "kief", qty: 130 }]);
  });
  it("says what the packs come to and takes the variance in base units", () => {
    const line = countLineView(kief, "3", 520, null, true);
    expect(line.unitIndex).toBe(1);
    expect(line.preview).toBe("3 bottles = 780 ml · system 520 ml · variance +260 ml · preview before recording");
    expect(countLineView(kief, "1", 0, null, true).preview).toBe("1 bottle = 260 ml · system 0 ml · variance +260 ml · preview before recording");
    expect(countLineView(kief, "", 520, null, true).preview).toBe("system 520 ml");
  });
});

describe("countLineView", () => {
  const plan: MaterialCountPreview = { revision: "r1", lines: [{
    material_id: "cans", material_name: "Cans · 16 oz", base_uom: "each", qty_expected: 3100, qty_counted: 3050,
    adjustments: [{ lot_id: "lot-1", lot_code: "L-0774", qty_expected: 3100, qty_counted: 3050, delta: -50 }],
  }] };
  it("names an uncounted line's system quantity only", () => {
    expect(countLineView(lids, "", 40, plan)).toEqual({ key: "lids", material: "Lids · 202", qty: "", units: ["each"], unitIndex: 0, preview: "system 40 each", adjustments: undefined });
  });
  it("asks for a preview until the count is previewed", () => {
    expect(countLineView(cans, "3050", 3100, null).preview).toBe("system 3,100 each · variance -50 each · preview before recording");
    expect(countLineView(cans, "3150.5", 3100, null).preview).toBe("system 3,100 each · variance +50.5 each · preview before recording");
  });
  it("shows the previewed system quantity and each lot's signed adjustment", () => {
    expect(countLineView(cans, "3050", 9, plan)).toEqual({
      key: "cans", material: "Cans · 16 oz", qty: "3050", units: ["each"], unitIndex: 0,
      preview: "system 3,100 each · variance -50 each · reviewed against current stock",
      adjustments: [{ key: "lot-1", lot: "L-0774", expected: 3100, counted: 3050, delta: -50, unit: "each" }],
    });
  });
});

describe("countRecordedMessage", () => {
  it("confirms a saved count, including a count that matches stock", () => {
    expect(countRecordedMessage(1)).toBe("Count recorded");
    expect(countRecordedMessage(3)).toBe("Count recorded for 3 materials");
    expect(countRecordedMessage(1, "Walk-in")).toBe("Count recorded in Walk-in");
    expect(countRecordedMessage(3, "Dry")).toBe("Count recorded for 3 materials in Dry");
    expect(countRecordedMessage(1, "Dry", "Overflow")).toBe("Count recorded in Dry at Overflow");
  });
});
