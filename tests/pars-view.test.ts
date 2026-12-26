import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ReplenishmentView } from "../components/mgr/views/replenishment";
import { replenishmentDemo } from "./fixtures/replenishment";
import type { ReplenishmentViewModel } from "../lib/mgr/replenishment-view";
import { LOC_TAPROOM, RIDGELINE, SKU_PILS, TERESA } from "./fixtures/demo";
import type { ParsSnapshot } from "@/lib/mgr/pars-view";
import { toParsViewProps } from "../lib/mgr/pars-view";
import { OUNCES_PER_BBL } from "../lib/volume";

const ORDER_231 = "00000000-0000-4000-8000-000000000231";

const ORDER_234 = "00000000-0000-4000-8000-000000000234";

const CASE_BBL = (24 * 16) / OUNCES_PER_BBL;

const parsPils: ParsSnapshot = {
  shortfall: {
    skuId: SKU_PILS.sku_id,
    skuName: SKU_PILS.name,
    atp: -6,
    onHand: 22,
    allocated: 28,
  },
  bblPerUnit: CASE_BBL,
  unit: "case",
  orderAllocations: [
    {
      id: "a-231",
      qty: 10,
      order_id: ORDER_231,
      order_no: 231,
      customers: { name: RIDGELINE.name },
      write: "adjust_order_lines",
    },
    {
      id: "a-234",
      qty: 12,
      order_id: ORDER_234,
      order_no: 234,
      customers: { name: TERESA.name },
      write: "release_allocation",
    },
  ],
  standing: [
    {
      id: "a-standing",
      sku_id: SKU_PILS.sku_id,
      qty: 6,
      ref: LOC_TAPROOM.id,
      skus: { name: SKU_PILS.name },
      locations: { name: LOC_TAPROOM.name },
    },
  ],
  par: {
    location_id: LOC_TAPROOM.id,
    location_name: LOC_TAPROOM.name,
    par_qty: 8,
  },
};

describe("Pars view", () => {
  it("maps signed ATP and reservation priority from the shortfall snapshot", () => {
    const model = toParsViewProps(parsPils);
    expect(model.atp).toBe("−6 cases · −18 gal");
    expect(model.rows[0]?.tone).toBe("attention");
    expect(model.rows[1]?.tone).toBe("destructive");
  });

  it("says how many of the kegs on hand are on tap", () => {
    expect(toParsViewProps({ ...parsPils, shortfall: { ...parsPils.shortfall, onTap: 1 } }).atpDetail).toBe("Available · 22 cases on hand · 1 on tap · 28 allocated");
    expect(toParsViewProps(parsPils).atpDetail).toBe("Available · 22 cases on hand · 28 allocated");
  });

  it("formats the unrounded volume: one short can is −12 oz, one short sixth is −⅙ bbl (#456)", () => {
    const one = (bblPerUnit: number, unit: string) => toParsViewProps({ ...parsPils, bblPerUnit, unit, shortfall: { ...parsPils.shortfall, atp: -1 } }).atp;
    expect(one(12 / OUNCES_PER_BBL, "can")).toBe("−1 can · −12 oz");
    expect(one(1 / 6, "sixth")).toBe("−1 sixth · −⅙ bbl");
  });

  it("Warehouse can inspect every section without mutation controls", () => {
    const html = renderToStaticMarkup(createElement(ReplenishmentView, {
      model: { ...replenishmentDemo, canEdit: false },
      fromLocationId: "lantern-warehouse",
      qtys: { "lantern-pils-case": "6" },
    }));
    for (const label of ["Set taproom par", "Set standing allocation", "Create replenishment order"]) {
      expect(html).not.toContain(label);
    }
    expect(html).not.toMatch(/<button[^>]*>Release<\/button>/);
    expect(html).not.toMatch(/<input\b(?![^>]*\bdisabled\b)[^>]*>/);
  });

  it.each([
    ["no taprooms", { locationId: null, locationName: null, locations: [], sources: [], suggestions: [], allocations: [] }],
    ["no pars", { suggestions: [] }],
    ["no standing allocations", { allocations: [] }],
    ["no shortfalls", { shortfalls: [] }],
    ["no source", { sources: [] }],
    ["filtered SKU without shortfall", { skuFilter: "lantern-pils-case", shortfalls: [], allShortfallsHref: "#" }],
  ] satisfies [string, Partial<ReplenishmentViewModel>][])("keeps %s fixture navigation away from live mutation routes", (_name, patch) => {
    const html = renderToStaticMarkup(createElement(ReplenishmentView, {
      model: { ...replenishmentDemo, ...patch },
      fromLocationId: "",
      qtys: {},
    }));
    expect(html).not.toMatch(/href="\/(?:inventory|replenishment|orders)/);
  });
});
