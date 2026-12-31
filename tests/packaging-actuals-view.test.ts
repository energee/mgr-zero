import { expect, it } from "vitest";
import { packagingActualsReady } from "@/lib/mgr/packaging-actuals";

const material = { id: "material", name: "Cans", unit: "each", lotTracked: false };
const row = { key: "line", materialId: "material", locationId: "warehouse", binId: "dry", lotId: null, used: "90", loss: "3", unused: "7" };
const stock = [{ materialId: row.materialId, locationId: row.locationId, binId: row.binId, lotId: null, qty: 100 }];
it("requires explicit quantities and whole counted units without treating unused as another debit", () => {
  expect(packagingActualsReady([row], [material], [material.id], stock)).toBe(true);
  expect(packagingActualsReady([{ ...row, used: "0", loss: "0", unused: "0" }], [material], [material.id], [])).toBe(true);
  for (const patch of [{ used: "" }, { unused: "" }, { loss: "-1" }, { used: "0.5" }, { binId: "" }]) {
    expect(packagingActualsReady([{ ...row, ...patch }], [material], [material.id], stock)).toBe(false);
  }
  expect(packagingActualsReady([], [material], [material.id], stock)).toBe(false);
  expect(packagingActualsReady([row, { ...row, key: "duplicate" }], [material], [material.id], stock)).toBe(false);
});
it("allows four-decimal measured materials and requires a tracked source lot", () => {
  const measured = { ...material, unit: "lb", lotTracked: true };
  expect(packagingActualsReady([{ ...row, used: "0.0001", lotId: "lot" }], [measured], [material.id], [{ ...stock[0], lotId: "lot" }])).toBe(true);
  expect(packagingActualsReady([{ ...row, used: "0.00001", lotId: "lot" }], [measured], [material.id], [{ ...stock[0], lotId: "lot" }])).toBe(false);
  expect(packagingActualsReady([row], [measured], [material.id], stock)).toBe(false);
});

import { suggestedPackagingActuals } from "@/lib/mgr/packaging-actuals";
it("prefills the reviewed plan across FEFO sources and keeps a visible shortage", () => {
  const plan = { planned: [{ materialId: material.id, name: material.name, unit: "each", lotTracked: true, qty: 100, onHand: 70, onOrder: 0, short: 30, bom: [] }], sources: [
    { materialId: material.id, locationId: "warehouse", binId: "dry", lotId: "first", qty: 30 },
    { materialId: material.id, locationId: "warehouse", binId: "dry", lotId: "second", qty: 40 },
  ] };
  const rows = suggestedPackagingActuals(plan);
  expect(rows.map(row => [row.lotId, row.used])).toEqual([["first", "30"], ["second", "70"]]);
  expect(rows.every(row => row.loss === "0" && row.unused === "0")).toBe(true);
});

import { packagingCorrectionPlan } from "@/lib/mgr/packaging-actuals";
it("shows replacement capacity after exact prior usage and loss reversals", () => {
  const plan = { revision: "current", planned: [], materials: [material], lots: [], sources: [{ materialId: material.id, locationId: "warehouse", binId: "dry", lotId: null, qty: 17 }] };
  const record = { id: "record", created_at: "today", corrects_id: null, correction_reason: null, planned: [], actuals: [{ material_id: material.id, location_id: "warehouse", bin_id: "dry", lot_id: null, material_name: "Cans", unit: "each", location_name: "Warehouse", bin_name: "Dry", lot_code: null, qty_used: 80, qty_loss: 3, qty_unused: 17 }] };
  expect(packagingCorrectionPlan(plan, record).sources[0].qty).toBe(100);
  expect(plan.sources[0].qty).toBe(17);
});

it("withholds actuals that overspend an exact source while leaving unused returned out of the debit", () => {
  expect(packagingActualsReady([row], [material], [material.id], [{ ...stock[0], qty: 92 }])).toBe(false);
  expect(packagingActualsReady([row], [material], [material.id], [{ ...stock[0], qty: 93 }])).toBe(true);
  expect(packagingActualsReady([row], [material], [material.id], [{ ...stock[0], binId: "other" }])).toBe(false);
});

it("keeps four-decimal measured suggestions and reversal capacity exact", () => {
  const measured = { ...material, unit: "lb" };
  const plan = { revision: "measured", materials: [measured], lots: [], planned: [{ materialId: material.id, name: material.name, unit: "lb", lotTracked: false, qty: 0.3, bom: [] }], sources: [
    { materialId: material.id, locationId: "warehouse", binId: "one", lotId: null, qty: 0.1 },
    { materialId: material.id, locationId: "warehouse", binId: "two", lotId: null, qty: 0.2 },
  ] };
  const rows = suggestedPackagingActuals(plan);
  expect(rows.map(row => row.used)).toEqual(["0.1", "0.2"]);
  expect(packagingActualsReady(rows, [measured], [material.id], plan.sources)).toBe(true);
});

import { countedRequirements, followSuggestions } from "@/lib/mgr/packaging-actuals";
it("works out each material from the counted packages, rounding counted materials up per package as the server does", () => {
  const each = { materialId: "tray", name: "Tray", unit: "each", lotTracked: false, qty: 0, bom: [{ skuId: "case", qtyPerUnit: 1.1 }, { skuId: "pack", qtyPerUnit: 0.25 }] };
  const measured = { ...each, materialId: "glue", name: "Glue", unit: "lb", bom: [{ skuId: "case", qtyPerUnit: 0.1 }] };
  // 1.1 × 10 is 11.000000000000002 in floating point and must stay 11; 0.25 × 5 rounds up to 2.
  expect(countedRequirements([each, measured], { case: "10", pack: "5" }).map(row => row.qty)).toEqual([13, 1]);
  expect(countedRequirements([measured], { case: "3" })[0].qty).toBe(0.3);
  // A measured material is rounded once, on its total: 0.12345 twice is 0.2469, not 0.247.
  expect(countedRequirements([{ ...measured, bom: [{ skuId: "case", qtyPerUnit: 0.012345 }, { skuId: "pack", qtyPerUnit: 0.012345 }] }], { case: "10", pack: "10" })[0].qty).toBe(0.2469);
  // One carton for 24 cases, stored as 0.041667, is just over one carton, so the server asks for two.
  expect(countedRequirements([{ ...each, bom: [{ skuId: "case", qtyPerUnit: 0.041667 }] }], { case: "24" })[0].qty).toBe(2);
});

it("starts Used at 0 for packages counted at 0, and blank while a package has no count", () => {
  const cap = { materialId: "cap", name: "Cap", unit: "each", lotTracked: false, qty: 0, bom: [{ skuId: "keg", qtyPerUnit: 1 }] };
  const used = (count?: string) => suggestedPackagingActuals({ planned: countedRequirements([cap], count === undefined ? {} : { keg: count }), sources: [] })[0].used;
  expect([used("0"), used("4"), used(""), used()]).toEqual(["0", "4", "", ""]);
});

it("replaces the rows nobody changed in place, and keeps the changed materials", () => {
  const line = (key: string, materialId: string, used: string) => ({ ...row, key, materialId, used });
  const rows = [line("cans-0", "cans", "240"), line("cans-1", "cans", "60"), line("tray-0", "tray", "10"), line("blank", "", "")];
  const suggested = [line("cans-0", "cans", "216"), line("tray-0", "tray", "9"), line("lid-0", "lid", "216")];
  expect(followSuggestions(rows, ["tray", ""], suggested).map(item => [item.key, item.used])).toEqual([["cans-0", "216"], ["tray-0", "10"], ["blank", ""], ["lid-0", "216"]]);
  // Every source of a changed material was removed, so it stays removed; a material no longer planned goes.
  expect(followSuggestions([], ["cans"], suggested).map(item => item.key)).toEqual(["tray-0", "lid-0"]);
  expect(followSuggestions([line("old-0", "old", "5")], [], [])).toEqual([]);
});
