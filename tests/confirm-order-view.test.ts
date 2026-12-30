// tests/confirm-order-view.test.ts — Confirm order flags for pre-orders on a
// portal release (Phase A task A11 of docs/plans/portal-release-windows.md):
// Slipped when the batch is now ready after the requested date, Over release
// when the release was lowered below what is confirmed plus pre-ordered.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConfirmOrderView } from "../components/mgr/views/confirm-order";
import { toConfirmOrderViewProps, type ConfirmOrderSnapshot } from "../lib/mgr/confirm-order-view";
import type { ReleaseRow } from "../lib/mgr/release-view";

const release: ReleaseRow = {
  id: "r1", batch_id: "b1", batch_no: 12, sku_id: "s1", sku_name: "Stout · case", qty: 40, ships_from: "2026-12-04",
  orders_close_on: null, withdrawn_at: null, ready_on: "2026-12-04", open: true, cancelled: false, confirmed: 20, preordered: 10, remaining: 10,
};
const snapshot: ConfirmOrderSnapshot = {
  order: { id: "o1", order_no: 7, status: "submitted", requested_ship_date: "2026-12-05", from_location_id: "l1", customers: { name: "Bar" } },
  lines: [
    { id: "line-release", sku_id: "s1", qty_ordered: 10, release_id: "r1", skus: { name: "Stout · case" } },
    { id: "line-stock", sku_id: "s2", qty_ordered: 2, release_id: null, skus: { name: "Pils · case" } },
  ],
  atp: [], locations: [{ id: "l1", name: "Warehouse" }], releases: [release],
};
const flagsOf = (s: ConfirmOrderSnapshot) => Object.fromEntries(toConfirmOrderViewProps(s).lines.map((l) => [l.key, l.flags]));

describe("Confirm order release flags", () => {
  it("flags nothing while the release holds and the batch is ready in time", () => {
    expect(flagsOf(snapshot)).toEqual({ "line-release": [], "line-stock": [] });
  });

  it("flags a release line whose batch is now ready after the requested date", () => {
    const slipped = flagsOf({ ...snapshot, releases: [{ ...release, ready_on: "2026-12-11" }] });
    expect(slipped["line-release"]).toEqual(["Slipped: batch ready Dec 11, 2026"]);
    expect(toConfirmOrderViewProps({ ...snapshot, releases: [{ ...release, ready_on: "2026-12-11" }] }).lines.find((l) => l.key === "line-release")?.tone).toBe("w");
  });

  it("flags a line on a withdrawn release or on a release whose batch was cancelled", () => {
    expect(flagsOf({ ...snapshot, releases: [{ ...release, withdrawn_at: "2026-11-20T00:00:00Z", open: false }] })["line-release"]).toEqual(["Release withdrawn"]);
    expect(flagsOf({ ...snapshot, releases: [{ ...release, cancelled: true, open: false }] })["line-release"]).toEqual(["Release closed: batch cancelled"]);
  });

  it("flags pre-orders over a release lowered below confirmed plus pre-ordered", () => {
    expect(flagsOf({ ...snapshot, releases: [{ ...release, qty: 25 }] })["line-release"]).toEqual(["Over release: 30 ordered of 25"]);
  });

  it("flags a pool ordered past its barrels, but not one that sixtels fill exactly (#2701)", () => {
    const pooled = (pool_left_bbl: number) => flagsOf({ ...snapshot, releases: [{ ...release, qty: null, pool_bbl: 10, pool_left_bbl }] })["line-release"];
    expect(pooled(10 - 60 * 0.16666667)).toEqual([]);
    expect(pooled(10 - 61 * 0.16666667)).toEqual(["Over pool: batch is 0.17 bbl over its 10 bbl"]);
  });
});

describe("Confirm order brand alias", () => {
  it("heads a brand's lines with the brand name and its alias muted under it", () => {
    const aliased = { ...snapshot, lines: [{ id: "g", sku_id: "s3", qty_ordered: 4, release_id: null, skus: { name: "Animal #31 · Sixtel", brands: { name: "Masai Giraffe", alias: "Animal #31" }, formats: { name: "Sixtel" } } }] };
    const model = toConfirmOrderViewProps(aliased);
    expect(model.lines[0]).toMatchObject({ group: "Masai Giraffe", alias: "Animal #31", name: "Sixtel" });
    const markup = renderToStaticMarkup(createElement(ConfirmOrderView, { model }));
    expect(markup).toMatch(/<h2[^>]*>Masai Giraffe<\/h2><p class="[^"]*text-muted-foreground[^"]*">Animal #31<\/p>/);
  });
});

describe("Confirm order quantity checks", () => {
  const stocked: ConfirmOrderSnapshot = { ...snapshot, releases: [], atp: [{ sku_id: "s2", qty: 106 }], sourceOnHand: [{ sku_id: "s1", qty: 50 }, { sku_id: "s2", qty: 200 }] };
  const ordering = (qty: number) => toConfirmOrderViewProps({ ...stocked, lines: stocked.lines.map((l) => (l.id === "line-stock" ? { ...l, qty_ordered: qty } : l)) });
  const stockLine = (qty: number) => ordering(qty).lines.find((l) => l.key === "line-stock");

  it("warns beside the line, in words, of a quantity over stock, and still allows it", () => {
    expect(stockLine(2)?.warning).toBeUndefined();
    expect(stockLine(150)?.warning).toBe("More than available");
    expect(stockLine(999)?.warning).toBe("Short at Warehouse");
    expect(renderToStaticMarkup(createElement(ConfirmOrderView, { model: ordering(999) }))).toContain("Short at Warehouse");
  });

  it("draws a quantity's correction under its field", () => {
    const markup = renderToStaticMarkup(createElement(ConfirmOrderView, { model: ordering(2), quantities: { "line-stock": "-3" }, quantityErrors: { "line-stock": "Enter a quantity above zero." } }));
    expect(markup).toContain("Enter a quantity above zero.");
    expect(markup).toMatch(/aria-invalid="true"/);
  });
});
