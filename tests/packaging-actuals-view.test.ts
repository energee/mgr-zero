import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { labelActual, labelCansPackaged, packagingActualsReady, type PackagingLabelPlan } from "@/lib/mgr/packaging-actuals";
import { packagingCloseReason, type PackagingCloseFieldsModel } from "@/lib/mgr/close-packaging-run-view";
import { PackagingLabelActuals, PackagingMaterialActuals, PackagingMaterialCorrection } from "@/components/mgr/views/packaging-materials";
import { PackagingCloseFields } from "@/components/mgr/views/close-packaging-run";
import "@/lib/commands/all";
import { canRun, type Ctx } from "@/lib/commands/registry";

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
  const plan = { planned: [{ materialId: material.id, name: material.name, unit: "each", lotTracked: true, qty: 100, onHand: 70, onOrder: 0, short: 30 }], sources: [
    { materialId: material.id, locationId: "warehouse", binId: "dry", lotId: "first", qty: 30 },
    { materialId: material.id, locationId: "warehouse", binId: "dry", lotId: "second", qty: 40 },
  ] };
  const rows = suggestedPackagingActuals(plan);
  expect(rows.map(row => [row.lotId, row.used])).toEqual([["first", "30"], ["second", "70"]]);
  expect(rows.every(row => row.loss === "0" && row.unused === "0")).toBe(true);
});

import { packagingCorrectionPlan, packagingCorrectionReady } from "@/lib/mgr/packaging-actuals";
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

const label: PackagingLabelPlan = {
  materialId: "bird-label", name: "Bird #3", onHand: 4800,
  bom: [{ skuId: "cases", qtyPerUnit: 24 }], otherRunQty: 0, openLabelPo: null,
};
const labelModel = (patch: Partial<PackagingCloseFieldsModel> = {}): PackagingCloseFieldsModel => ({
  bblDrawn: "1", outputs: [{ id: "cases", name: "Cases", planned: 20, recorded: null, qty: "20" }],
  lotCode: "BIRD", packagedOn: "2026-12-23", bestBy: "", locationId: "warehouse", binId: "dry",
  locations: [], bins: [], actuals: [],
  plan: { revision: "label", planned: [], materials: [], sources: [], lots: [], label },
  ...patch,
});
const labelHtml = (overrides: Partial<Parameters<typeof PackagingLabelActuals>[0]> = {}) =>
  renderToStaticMarkup(createElement(PackagingLabelActuals, { label, cansPackaged: 480, decision: {}, ...overrides }));

it.each([
  [3264, 3200, "discard", { used: 3200, loss: 64, unused: 0 }],
  [3264, 3200, "keep", { used: 3200, loss: 0, unused: 64 }],
  [4800, 480, "keep", { used: 480, loss: 0, unused: 4320 }],
  [3000, 3264, "keep", { used: 3000, loss: 0, unused: 0 }],
  [0, 3264, "discard", { used: 0, loss: 0, unused: 0 }],
] as const)("computes label actuals from %i on hand and %i cans with %s", (qty, cans, choice, expected) => {
  expect(labelActual({ qty }, cans, choice)).toEqual(expected);
});

it("counts labels per actual SKU after rounding output to two decimals, without float overcounts", () => {
  const bom = [{ skuId: "cases", qtyPerUnit: 24 }, { skuId: "packs", qtyPerUnit: 4 }, { skuId: "singles", qtyPerUnit: 100 }];
  expect(labelCansPackaged(bom, [{ id: "cases", qty: "1.004" }, { id: "packs", qty: "0.126" }, { id: "singles", qty: "0.07" }, { id: "kegs", qty: "100" }])).toBe(32);
  expect(labelCansPackaged([{ skuId: "cases", qtyPerUnit: 100 }], [{ id: "cases", qty: "1.005" }])).toBe(101);
  expect(labelCansPackaged(bom, [{ id: "cases", qty: "" }])).toBe(0);
});

it("shows label working, no quantity or source fields, and no default leftover choice", () => {
  const html = labelHtml();
  expect(html).toContain("4,800 on hand · 480 used · about 4,320 left");
  expect(html).toContain("Keep the rest");
  expect(html).toContain("Discard the rest");
  expect(html.match(/aria-checked="false"/g)).toHaveLength(2);
  expect(html).not.toMatch(/<input|role="combobox"|Add source|Add material source/);
  expect(html).toContain("Keep if this beer will be canned again with the same label. Discard if it will not.");
  expect(packagingCloseReason(labelModel())).toBe("Still needed: a Keep or Discard choice for Bird #3 labels.");
  for (const choice of ["keep", "discard"] as const) {
    expect(packagingCloseReason(labelModel({ label: { choice } }))).toBeNull();
    expect(labelHtml({ decision: { choice } }).match(/aria-checked="true"/g)).toHaveLength(1);
  }
});

it("uses all partial stock and explains cans with no label recorded", () => {
  const partial = { ...label, onHand: 3000 };
  expect(labelHtml({ label: partial, cansPackaged: 3264 })).toContain("Used 3,000, every label on hand. 264 cans have no label recorded.");
  const model = labelModel({ outputs: [{ id: "cases", name: "Cases", planned: 136, recorded: null, qty: "136" }], label: { choice: "keep" } });
  expect(packagingCloseReason({ ...model, plan: { ...model.plan, label: partial } })).toBeNull();
});

it("requires explicit deferral for an unreceived PO, in addition to a choice when partially stocked", () => {
  const po = { id: "po", number: "PO-0003" };
  for (const onHand of [0, 300]) {
    const current = { ...label, onHand, openLabelPo: po };
    const model = labelModel({ plan: { ...labelModel().plan, label: current }, label: onHand ? { choice: "keep" } : {} });
    expect(packagingCloseReason(model)).toBe("Still needed: receive PO-0003, or close without recording Bird #3 labels.");
    expect(packagingCloseReason({ ...model, label: { choice: "keep", defer: true } })).toBeNull();
    const html = labelHtml({ label: current });
    expect(html).toContain("PO-0003 is not received");
    expect(html).toContain("Close without recording labels");
    expect(html).toMatch(/role="switch"[^>]*aria-checked="false"/);
    expect(html).toContain("Receiving PO-0003 later records these labels as used on this run.");
    expect(html).not.toMatch(/href="\/purchase-orders\/po"/);
    if (!onHand) expect(html).not.toContain("Keep the rest");
  }
  const stocked = labelModel({ label: { choice: "keep" }, plan: { ...labelModel().plan, label: { ...label, openLabelPo: po } } });
  expect(packagingCloseReason(stocked)).toBeNull();
  expect(labelHtml({ label: stocked.plan.label! })).not.toContain("Close without recording labels");
});

it.each([["admin", true], ["warehouse", true], ["brewer", false]] as const)("offers the receipt link only with %s purchasing permission", (role, expected) => {
  const ctx = { roles: [role], breweryId: "brewery" } as Ctx;
  const html = labelHtml({ label: { ...label, onHand: 0, openLabelPo: { id: "po", number: "PO-0003" } }, canReceive: canRun(ctx, "receive_purchase_order") });
  expect(html.includes('href="/purchase-orders/po"')).toBe(expected);
});

it("keeps the label out of Add material source while ordinary materials remain available", () => {
  const plan = { ...labelModel().plan, materials: [material] };
  const extra = { ...row, key: "extra", materialId: "", locationId: "", binId: "", used: "0", loss: "0", unused: "0" };
  const html = renderToStaticMarkup(createElement(PackagingMaterialActuals, { plan, rows: [extra], locations: [], bins: [] }));
  expect(html).toContain("Choose material");
  expect(html).toContain("Add material source");
  expect(html).not.toContain("Bird #3");
});

it.each([960, null])("warns and requires discard confirmation when other run need is %s", otherRunQty => {
  const current = { ...label, otherRunQty };
  const model = labelModel({ plan: { ...labelModel().plan, label: current }, label: { choice: "discard" } });
  const html = labelHtml({ label: current, decision: { choice: "discard" } });
  expect(html).toContain(otherRunQty === null ? "Label needs for other open runs are unknown" : "Other open runs need 960 Bird #3 labels");
  expect(html).toContain("Discard anyway");
  expect(html).toMatch(/role="switch"[^>]*aria-checked="false"/);
  expect(packagingCloseReason(model)).toContain("confirmation to discard Bird #3 labels");
  expect(packagingCloseReason({ ...model, label: { choice: "discard", confirmDiscard: true } })).toBeNull();
  expect(packagingCloseReason({ ...model, label: { choice: "keep" } })).toBeNull();
  const exhausted = { ...model, plan: { ...model.plan, label: { ...current, onHand: 480 } } };
  expect(packagingCloseReason(exhausted)).toBeNull();
  expect(labelHtml({ label: exhausted.plan.label!, decision: { choice: "discard" } })).not.toContain("Discard anyway");
});

it("preserves source-level label quantities when correcting a closed material record", () => {
  const material = { id: label.materialId, name: "Bird #3 labels", unit: "each", lotTracked: false };
  const actual = { ...row, materialId: material.id, used: "480", loss: "0", unused: "4320" };
  const plan = {
    revision: "closed", materials: [material], lots: [],
    planned: [{ materialId: material.id, name: material.name, unit: material.unit, lotTracked: false, qty: 480 }],
    sources: [{ ...stock[0], materialId: material.id, qty: 4800 }],
  };
  const html = renderToStaticMarkup(createElement(PackagingMaterialCorrection, { plan, rows: [actual], locations: [], bins: [], reason: "Correct counted label use" }));
  expect(html).toContain("Used · Bird #3 labels (each)");
  expect(html).toContain("Source · Bird #3 labels");
  expect(html).toContain("Correct material actuals");
  expect(html).not.toContain("Keep the rest");
  expect(packagingCorrectionReady("Correct counted label use", [actual], plan)).toBe(true);
});

it("closes without label fields or a choice when no label stock or relevant order exists", () => {
  const model = labelModel({ plan: { ...labelModel().plan, label: undefined } });
  expect(packagingCloseReason(model)).toBeNull();
  const html = renderToStaticMarkup(createElement(PackagingCloseFields, { model }));
  expect(html).not.toContain("Leftover Bird #3 labels");
  expect(html).not.toContain("Close without recording labels");
  const materialHtml = renderToStaticMarkup(createElement(PackagingMaterialActuals, { plan: model.plan, rows: [], locations: [], bins: [] }));
  expect(materialHtml).not.toContain("Bird #3");
});

it("keeps four-decimal measured suggestions and reversal capacity exact", () => {
  const measured = { ...material, unit: "lb" };
  const plan = { revision: "measured", materials: [measured], lots: [], planned: [{ materialId: material.id, name: material.name, unit: "lb", lotTracked: false, qty: 0.3 }], sources: [
    { materialId: material.id, locationId: "warehouse", binId: "one", lotId: null, qty: 0.1 },
    { materialId: material.id, locationId: "warehouse", binId: "two", lotId: null, qty: 0.2 },
  ] };
  const rows = suggestedPackagingActuals(plan);
  expect(rows.map(row => row.used)).toEqual(["0.1", "0.2"]);
  expect(packagingActualsReady(rows, [measured], [material.id], plan.sources)).toBe(true);
});
