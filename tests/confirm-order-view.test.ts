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
import { toOrderViewProps } from "../lib/mgr/order-view";

const release: ReleaseRow = {
  id: "r1", batch_id: "b1", batch_no: 12, sku_id: "s1", sku_name: "Stout · case", qty: 40, ships_from: "2026-12-04",
  orders_close_on: null, withdrawn_at: null, ready_on: "2026-12-04", open: true, cancelled: false, confirmed: 20, preordered: 10, remaining: 10,
};
const snapshot: ConfirmOrderSnapshot = {
  order: { id: "o1", order_no: 7, kind: "wholesale", status: "submitted", requested_ship_date: "2026-12-05", from_location_id: "l1", customers: { name: "Bar" }, po_number: "PO-42", note: "Use loading dock", ship_tos: { label: "Dock", country: "US", city: "Portland", state: "OR" } },
  lines: [
    { id: "line-release", sku_id: "s1", qty_ordered: 10, unit_price_cents: 5000, one_way_fee_cents: 250, release_id: "r1", skus: { name: "Stout · case" } },
    { id: "line-stock", sku_id: "s2", qty_ordered: 2, unit_price_cents: 2000, one_way_fee_cents: null, release_id: null, skus: { name: "Pils · case" } },
  ],
  atp: [], locations: [{ id: "l1", name: "Warehouse" }], releases: [release],
  deposits: [{ order_line_id: "line-stock", description: "Keg deposit", qty_ordered: 2, unit_price_cents: 3000, amount_cents: 6000 }],
};
const flagsOf = (s: ConfirmOrderSnapshot) => Object.fromEntries(toConfirmOrderViewProps(s).lines.map((l) => [l.key, l.flags]));

describe("Confirmation details and consequences", () => {
  it("shows the order's details and the same total including keg charges", () => {
    const model = toConfirmOrderViewProps(snapshot);
    const order = toOrderViewProps({
      ...snapshot, order: { ...snapshot.order, needs_restock: false },
      lines: snapshot.lines.map(l => ({ ...l, qty_picked: null, qty_shipped: null })),
      events: [], timeZone: "UTC",
    });
    expect(model.summary).toEqual(order.summary);
    expect(model.summary?.total?.value).toBe("$625.00");
    const markup = renderToStaticMarkup(createElement(ConfirmOrderView, { model }));
    expect(markup).toContain('href="/orders/o1"');
    for (const text of ["Ship-to", "Dock", "Customer PO", "PO-42", "Note", "Use loading dock", "$50.00 each", "$500.00", "Order amount · before tax", "$625.00"]) {
      expect(markup).toContain(text);
    }
  });

  it("recalculates item amounts, deposits and fees when quantities change", () => {
    const model = toConfirmOrderViewProps({ ...snapshot, lines: snapshot.lines.map(l => ({ ...l, qty_ordered: 3 })) });
    expect(model.lines.find(l => l.key === "line-release")?.detail).toContain("$150.00");
    expect(model.summary?.total?.value).toBe("$307.50");
  });

  it.each([0, -5, NaN])("withholds amounts for an invalid quantity (%s)", qty => {
    const model = toConfirmOrderViewProps({ ...snapshot, lines: snapshot.lines.map(l => ({ ...l, qty_ordered: qty })) });
    expect(model.summary?.total).toBeUndefined();
    expect(model.summary?.note).toBe("Enter valid quantities to see the order amount.");
    expect(model.lines.every(l => !l.detail.includes(" amount"))).toBe(true);
    const markup = renderToStaticMarkup(createElement(ConfirmOrderView, { model }));
    expect(markup).not.toContain("$0.00");
    expect(markup).not.toContain("$NaN");
  });

  it("announces the buyers only before wholesale confirmation", () => {
    expect(toConfirmOrderViewProps({ ...snapshot, buyerCount: 1 }).emailNotice).toBe("Confirming emails 1 buyer.");
    expect(toConfirmOrderViewProps({ ...snapshot, buyerCount: 3 }).emailNotice).toBe("Confirming emails 3 buyers.");
    expect(toConfirmOrderViewProps(snapshot).emailNotice).toBeUndefined();
    const model = toConfirmOrderViewProps({ ...snapshot, buyerCount: 3, order: { ...snapshot.order, status: "confirmed" }, sourceOnHand: [] });
    expect(model.facts.find(f => f.label === "State")?.value).toBe("Confirmed · ships Dec 5, 2026");
    expect(model.emailNotice).toBeUndefined();
    expect(model.shortageNote).toBeNull();
    expect(model.lines.find(l => l.key === "line-release")?.warning).toBe("Short at Warehouse");
    expect(renderToStaticMarkup(createElement(ConfirmOrderView, { model, readOnly: true }))).not.toContain("confirm knowing");
  });

  it("leaves customer charges and notification off transfers", () => {
    const model = toConfirmOrderViewProps({ ...snapshot, buyerCount: 3, order: { ...snapshot.order, kind: "taproom_transfer", customers: null, to_location: { name: "Taproom" } } });
    const markup = renderToStaticMarkup(createElement(ConfirmOrderView, { model }));
    expect(model.summary).toBeUndefined();
    expect(model.emailNotice).toBeUndefined();
    for (const text of ["$", "Customer PO", "PO-42", "Ship-to", "Bar"]) expect(markup).not.toContain(text);
    expect(markup).toContain("Taproom transfer to Taproom");
  });

  it.each([10, 12])("explains the transfer priority decision when %s physical units cover the order", onHand => {
    const model = toConfirmOrderViewProps({
      ...snapshot, lines: [snapshot.lines[0]],
      sourceOnHand: [{ sku_id: "s1", qty: onHand }],
      sourceTransferCommitted: [{ sku_id: "s1", qty: 10 }],
      atp: [{ sku_id: "s1", qty: 10 }],
    });
    expect(model.lines[0].detail).toContain(`${onHand} on hand at Warehouse · 10 on outgoing transfers · ${onHand - 10} uncommitted at Warehouse`);
    expect(model.lines[0].detail).toContain("10 available, all locations");
    expect(model.lines[0].warning).toBe("Short at Warehouse");
    expect(model.shortageNote).toBe("Beer promised to outgoing transfers at Warehouse: Stout · case. Decide which goes first, or change or cancel the transfer; you can still confirm this order.");
    expect(model.shortageNote).not.toContain("cannot be picked");
    expect(model.inventoryHref).toBe("/inventory");
  });

  it("uses a true minus when commitments exceed stock and keeps the physical shortage advice", () => {
    const model = toConfirmOrderViewProps({
      ...snapshot, lines: [snapshot.lines[0]],
      sourceOnHand: [{ sku_id: "s1", qty: 4 }],
      sourceTransferCommitted: [{ sku_id: "s1", qty: 10 }],
      atp: [{ sku_id: "s1", qty: 4 }],
    });
    expect(model.lines[0].detail).toContain("−6 uncommitted at Warehouse · 4 available, all locations · leaves −6");
    expect(model.shortageNote).toBe("Short at Warehouse: Stout · case. Add stock at Warehouse before picking, or confirm knowing the full quantity cannot be picked there.");
    expect(model.shortageNote).not.toContain("Decide which goes first");
  });

  it("names physical and committed shortages separately without counting either line twice", () => {
    const model = toConfirmOrderViewProps({
      ...snapshot,
      sourceOnHand: [{ sku_id: "s1", qty: 10 }, { sku_id: "s2", qty: 1 }],
      sourceTransferCommitted: [{ sku_id: "s1", qty: 10 }],
      atp: [{ sku_id: "s1", qty: 1 }, { sku_id: "s2", qty: 1 }],
    });
    expect(model.shortageNote).toBe(
      "Short at Warehouse: Pils · case. Add stock at Warehouse before picking, or confirm knowing the full quantity cannot be picked there. " +
      "Beer promised to outgoing transfers at Warehouse: Stout · case. Decide which goes first, or change or cancel the transfer; you can still confirm this order.",
    );
  });

  it("subtracts fractional commitments without rounding a covered source into a shortage", () => {
    const model = toConfirmOrderViewProps({
      ...snapshot, lines: [{ ...snapshot.lines[0], qty_ordered: 0.1 }],
      sourceOnHand: [{ sku_id: "s1", qty: 0.3 }],
      sourceTransferCommitted: [{ sku_id: "s1", qty: 0.2 }],
    });
    expect(model.lines[0].detail).toContain("0.1 uncommitted at Warehouse");
    expect(model.lines[0].warning).toBeUndefined();
    expect(model.shortageNote).toBeNull();
  });

  it("labels brewery-wide stock and links Finished goods only for source shortages", () => {
    const stocked = { ...snapshot, sourceOnHand: [{ sku_id: "s1", qty: 8 }, { sku_id: "s2", qty: 2 }], atp: [{ sku_id: "s1", qty: 12 }] };
    const model = toConfirmOrderViewProps(stocked);
    expect(model.lines.find(l => l.key === "line-release")?.detail).toContain("8 on hand at Warehouse · 12 available, all locations");
    const markup = renderToStaticMarkup(createElement(ConfirmOrderView, { model }));
    expect(markup).toContain("Add stock at Warehouse before picking");
    expect(markup).toMatch(/href="\/inventory"[^>]*>Finished goods</);
    expect(markup).not.toContain("Replenish");
    const covered = toConfirmOrderViewProps({ ...stocked, sourceOnHand: [{ sku_id: "s1", qty: 10 }, { sku_id: "s2", qty: 2 }], atp: [{ sku_id: "s1", qty: 1 }] });
    expect(renderToStaticMarkup(createElement(ConfirmOrderView, { model: covered }))).not.toContain('href="/inventory"');
  });
});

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
    const aliased = { ...snapshot, lines: [{ ...snapshot.lines[0], id: "g", sku_id: "s3", qty_ordered: 4, release_id: null, skus: { name: "Animal #31 · Sixtel", brands: { name: "Masai Giraffe", alias: "Animal #31" }, formats: { name: "Sixtel" } } }] };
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
