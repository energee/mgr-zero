import { expect, it } from "vitest";
import { canReverseMovement, countsOn, movementCountHref, movementSourceHref, movementTypeLabel, opensSource, toInventoryDetailViewProps } from "@/lib/mgr/inventory-detail-view";
import { INVENTORY_DETAIL } from "./fixtures/inventory-detail";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { InventoryDetailView } from "@/components/mgr/views/inventory-detail";

it("offers correction only for a hand-entered adjustment or removal that is not yet reversed", () => {
  const original = INVENTORY_DETAIL.movements[0];
  expect(canReverseMovement(original)).toBe(true);
  for (const type of ["loss", "sample", "destruction", "festival_removal", "depletion"]) expect(canReverseMovement({ ...original, type })).toBe(true);
  for (const type of ["opening_balance", "sale_removal", "production_in", "return_in", "repack", "location_transfer"]) expect(canReverseMovement({ ...original, type })).toBe(false);
  for (const field of ["ref", "source_movement_id", "compensates_id", "reversed_by"]) expect(canReverseMovement({ ...original, [field]: "id" })).toBe(false);
});
it("keeps zero-stock historical SKUs and never invents a location or live fixture path", () => {
  const model = toInventoryDetailViewProps({ sku: { id: "s", name: "Archived keg", active: false }, onHand: [], atp: [], movements: [], timeZone: "America/New_York" });
  expect(model).toMatchObject({ onHandTotal: 0, available: 0, allocated: 0, onHand: [] });
  expect(model.backHref).toBeUndefined();
  expect(INVENTORY_DETAIL.backHref).toBeUndefined();
});

it("names every stocked bin under its location without lot detail, including a lone bin and negative balances", () => {
  const model = toInventoryDetailViewProps({
    sku: { id: "s", name: "Pils case", active: true }, atp: [], movements: [], timeZone: "America/New_York",
    onHand: [
      { location_id: "warehouse", qty: 82, locations: { name: "Warehouse" } },
      { location_id: "taproom", qty: 0.3, locations: { name: "Taproom" } },
    ],
    bins: [{ id: "cold", name: "Cold" }, { id: "empty", name: "Dry" }, { id: "walk", name: "Walk-in" }, { id: "bar", name: "Bar" }],
    binOnHand: [
      { location_id: "warehouse", bin_id: "walk", qty: 5 },
      { location_id: "warehouse", bin_id: "cold", qty: 77 },
      { location_id: "warehouse", bin_id: "empty", qty: 0 },
      { location_id: "taproom", bin_id: "bar", qty: 0.3 },
    ],
  });
  expect(model.onHand.map(row => row.detail)).toEqual(["Cold 77 · Walk-in 5", "Bar 0.3"]);
  expect(renderToStaticMarkup(createElement(InventoryDetailView, { model }))).toContain("Cold 77 · Walk-in 5");
  const negative = toInventoryDetailViewProps({
    sku: model.sku, atp: [], movements: [], timeZone: model.timeZone,
    onHand: [{ location_id: "warehouse", qty: -1, locations: null }],
    bins: [{ id: "cold", name: "Cold" }], binOnHand: [{ location_id: "warehouse", bin_id: "cold", qty: -1 }],
  });
  expect(negative.onHand[0].detail).toBe("Cold -1");
});

it("adds fractional stock without float noise", () => {
  const at = (location_id: string, qty: number) => ({ location_id, qty, locations: null });
  const model = toInventoryDetailViewProps({ sku: { id: "s", name: "Keg", active: true }, onHand: [at("a", 0.1), at("b", 0.2)], atp: [{ qty: 0.1 }], movements: [], timeZone: "America/New_York" });
  expect(model).toMatchObject({ onHandTotal: 0.3, available: 0.1, allocated: 0.2 });
});

it("says how many kegs are on tap, and does not call them allocated", () => {
  const detail = (on_tap: number) => renderToStaticMarkup(createElement(InventoryDetailView, { model: toInventoryDetailViewProps({
    sku: { id: "s", name: "Porter keg", active: true }, onHand: [{ location_id: "main", qty: 8, locations: { name: "Main" } }], atp: [{ qty: 5, on_tap }], movements: [], timeZone: "America/New_York" }) }));
  expect(detail(1)).toContain("Available · 8 on hand · 1 on tap · 2 allocated");
  expect(detail(0)).toContain("Available · 8 on hand · 3 allocated");
});

it("shows source labels and lot codes rather than ledger identities (#1382)", () => {
  const id = "53e1d7c9-e862-4de1-908c-5f1134c729ab";
  const model = { ...INVENTORY_DETAIL, movements: [{ ...INVENTORY_DETAIL.movements[0], id, lot_id: id, lots: { code: "QA-TEST-LOT" }, ref: id, ref_label: "RUN-0001", source_movement_id: id }] };
  const html = renderToStaticMarkup(createElement(InventoryDetailView, { model }));
  const text = html.replace(/<[^>]*>/g, "");
  expect(text).toContain("QA-TEST-LOT");
  expect(text).toContain("RUN-0001");
  expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f-]{27,}/i);
  const unresolved = renderToStaticMarkup(createElement(InventoryDetailView, { model: { ...model, movements: [{ ...model.movements[0], ref_label: null, lots: null }] } })).replace(/<[^>]*>/g, "");
  expect(unresolved).not.toMatch(/[0-9a-f]{8}-[0-9a-f-]{27,}/i);
});
it("names the day a movement counts on only when it is not the brewery's day it was recorded", () => {
  const recorded = { created_at: "2027-01-02T03:00:00Z" };
  expect(countsOn({ ...recorded, occurred_on: "2026-12-31" }, "America/New_York")).toBe(" · counts on Dec 31, 2026");
  expect(countsOn({ ...recorded, occurred_on: "2027-01-01" }, "America/New_York")).toBe("");
  const model = { ...INVENTORY_DETAIL, movements: [{ ...INVENTORY_DETAIL.movements[0], occurred_on: "2026-08-31" }] };
  expect(renderToStaticMarkup(createElement(InventoryDetailView, { model }))).toContain("counts on Aug 31, 2026");
});
it("#1517 links a movement to the document it came from, when that document has a page", () => {
  expect(movementSourceHref({ ref: "r1", ref_kind: "run" })).toBe("/packaging/r1");
  expect(movementSourceHref({ ref: "o1", ref_kind: "order" })).toBe("/orders/o1");
  expect(movementSourceHref({ ref: "t1", ref_kind: "transfer" })).toBe("/transfers/t1");
  expect(movementSourceHref({ ref: "i1", ref_kind: "invoice" })).toBe("/invoices/i1");
  expect(movementSourceHref({ ref: "d1", ref_kind: "delivery" })).toBe("/work/deliveries/d1");
  // A weekly count is not a document page (movementCountHref); an unresolved or missing ref links nowhere.
  expect(movementSourceHref({ ref: "c1", ref_kind: "count" })).toBeUndefined();
  expect(movementSourceHref({ ref: "x", ref_kind: null })).toBeUndefined();
  expect(movementSourceHref({ ref: null, ref_kind: null })).toBeUndefined();
});
it("gives no address for a packaging run to someone who cannot open one (#2816)", () => {
  expect(movementSourceHref({ ref: "r1", ref_kind: "run" }, false)).toBeUndefined();
  for (const [ref_kind, href] of [["order", "/orders/d"], ["transfer", "/transfers/d"], ["invoice", "/invoices/d"], ["delivery", "/work/deliveries/d"]]) {
    expect(movementSourceHref({ ref: "d", ref_kind }, false)).toBe(href);
  }
  const run = { ...INVENTORY_DETAIL.movements[0], type: "production_in", ref: "r1", ref_kind: "run", ref_label: "RUN-0001" };
  expect(opensSource(run, false)).toBe(false);
  // No button names the run, so the meta line does.
  const html = renderToStaticMarkup(createElement(InventoryDetailView, { model: { ...INVENTORY_DETAIL, movements: [run], canOpenRuns: false }, movementAction: () => "Not reversible here" }));
  expect(html.replace(/<[^>]*>/g, "")).toContain("RUN-0001");
});
it("finds the saved count a depletion came from, where a wrong one is corrected", () => {
  const counted = { ref: "c1", ref_kind: "count", location_id: "taproom", locations: { name: "Taproom", uses: ["storage", "taproom"] } };
  expect(movementCountHref(counted)).toBe("/taproom?location=taproom&count=c1#saved-count");
  expect(movementCountHref({ ...counted, ref: "r1", ref_kind: "run" })).toBeUndefined();
  expect(movementCountHref({ ...counted, ref: null, ref_kind: null })).toBeUndefined();
  // Weekly count opens taprooms only, so a location that stopped being one has no count to open there.
  expect(movementCountHref({ ...counted, locations: { name: "Taproom", uses: ["storage"] } })).toBeUndefined();
  expect(movementCountHref({ ...counted, locations: null })).toBeUndefined();
});
it("labels a compensating entry a correction but keeps its reporting type (inventory-L164, L176)", () => {
  expect(movementTypeLabel({ type: "production_in", compensates_id: null })).toBe("Production in");
  expect(movementTypeLabel({ type: "production_in", compensates_id: "original" })).toBe("Correction · Production in");
  expect(movementTypeLabel({ type: "adjustment", compensates_id: "original" })).toBe("Correction · Adjustment");
});
it("names the source document once: only where SKU detail's action is not already that link (inventory-L174)", () => {
  const run = { ...INVENTORY_DETAIL.movements[0], type: "production_in", ref: "r1", ref_kind: "run", ref_label: "RUN-0001" };
  expect(opensSource(run)).toBe(true);
  expect(opensSource({ ...run, compensates_id: "original" })).toBe(false);
  expect(opensSource({ ...run, reversed_by: "correction" })).toBe(false);
  expect(opensSource({ ...run, type: "sale_removal", ref_kind: "order" })).toBe(false);
  expect(opensSource({ ...run, ref_kind: "count" })).toBe(false);
  const model = { ...INVENTORY_DETAIL, movements: [run] };
  const linked = renderToStaticMarkup(createElement(InventoryDetailView, { model, movementAction: () => "OPEN" })).replace(/<[^>]*>/g, "");
  expect(linked.match(/RUN-0001/g)).toBeNull();
  // Even without an action, the meta line still names the run.
  expect(renderToStaticMarkup(createElement(InventoryDetailView, { model })).replace(/<[^>]*>/g, "")).toContain("RUN-0001");
});
it("drops the bare package token and keeps a lot code on one line (inventory-L174, L204)", () => {
  const model = { ...INVENTORY_DETAIL, movements: [{ ...INVENTORY_DETAIL.movements[0], lot_id: "lot", lots: { code: "L-208-20261112" } }] };
  const html = renderToStaticMarkup(createElement(InventoryDetailView, { model }));
  expect(html.replace(/<[^>]*>/g, "")).not.toMatch(/· keg\b/);
  expect(html).toMatch(/<span class="whitespace-nowrap">L-208-20261112<\/span>/);
});
