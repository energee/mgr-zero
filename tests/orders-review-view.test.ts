// tests/orders-review-view.test.ts — Confirm order, Complete transfer, and
// Put back share one drawing each with their live pages. Fixtures are
// get_order snapshots painted by the adapters.
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AtpWarnings } from "../app/(app)/orders/[id]/atp-warnings";
import { ConfirmOrderView } from "../components/mgr/views/confirm-order";
import { CompleteTransferView } from "../components/mgr/views/complete-transfer";
import { PutBackView } from "../components/mgr/views/put-back";
import { orderPickedRestock, orderPickedRestockPutBack, orderSubmittedRidgeline, orderTransferComplete } from "./fixtures/orders";
import { toCompleteTransferViewProps } from "../lib/mgr/complete-transfer-view";
import { toConfirmOrderViewProps } from "../lib/mgr/confirm-order-view";
import { stagedQty, toPutBackViewProps } from "../lib/mgr/put-back-view";
import { toOrderViewProps } from "../lib/mgr/order-view";

const noSecondTree = (file: string) => {
  const src = readFileSync(file, "utf8");
  expect(src, file).not.toMatch(/from "@\/components\/mgr\/e"/);
  expect(src, file).not.toMatch(/\bE\.(back|row|ttl|fld|act|tape|btn|pick|note|info)\b/);
  return src;
};

describe("Confirm order view loop", () => {
  it("resolves warning SKU identities and separately announces a saved write", () => {
    const props = {
      warnings: [{ sku_id: "hazy-id", atp: -2 }],
      skuNames: new Map([["other-id", "Unrelated beer"], ["hazy-id", "Hazy IPA"]]),
    };
    const saved = renderToStaticMarkup(createElement(AtpWarnings, { ...props, saved: "Fixture save" }));
    expect(saved).toContain("Hazy IPA");
    expect(saved).not.toContain("Unrelated beer");
    expect(saved).not.toContain("hazy-id");
    expect(saved.match(/role="status"/g)).toHaveLength(2);
    const unsaved = renderToStaticMarkup(createElement(AtpWarnings, props));
    expect(unsaved.match(/role="status"/g)).toHaveLength(1);
  });

  it("preserves source identity and shortage arithmetic", () => {
    const line = { ...orderSubmittedRidgeline.lines[0], qty_ordered: 5 };
    const model = toConfirmOrderViewProps({
      ...orderSubmittedRidgeline,
      locations: [{ id: orderSubmittedRidgeline.order.from_location_id, name: "Lawrenceville" }],
      lines: [line],
      sourceOnHand: [{ sku_id: line.sku_id, qty: 3 }],
      atp: [{ sku_id: line.sku_id, qty: 3 }],
    });
    expect(model.fulfillmentSource).toBe("Lawrenceville");
    expect(model.lines[0].detail).toContain("3");
    expect(model.lines[0].detail).toContain("−2");
    expect(model.shortageNote).toContain(line.skus!.name);
    expect(model.shortageNote).toContain("Lawrenceville");
  });

  it("maps the shared fixture through the adapter", () => {
    const model = toConfirmOrderViewProps(orderSubmittedRidgeline);
    expect(model.title).toBe("ORD-0231");
    expect(model.where).toBe("Ridgeline Tap Room");
    expect(model.facts.find(f => f.label === "State")?.value).toBe("Submitted · ships Sep 10, 2026");
    expect(model.fulfillmentSource).toBe("Warehouse");
    expect(model.lines[1]?.tone).toBe("w");
    expect(model.shortageNote).toMatch(/Pils · 16 oz case/);
    // Staff read the next verb, not the state machine (#1037).
    expect(renderToStaticMarkup(createElement(ConfirmOrderView, { model }))).not.toContain("Lifecycle");
  });

  it("groups lines under their brand, each named by its format, in name order", () => {
    const [hazy, pils] = orderSubmittedRidgeline.lines;
    const model = toConfirmOrderViewProps({
      ...orderSubmittedRidgeline,
      lines: [
        { ...pils, skus: { name: "Pils · Case", brands: { name: "Pils" }, formats: { name: "Case" } } },
        { ...hazy, skus: { name: "Hazy · Half", brands: { name: "Hazy" }, formats: { name: "Half" } } },
        { ...hazy, id: "l-hazy-case", sku_id: "hazy-case", skus: { name: "Hazy · Case", brands: { name: "Hazy" }, formats: { name: "Case" } } },
      ],
    });
    expect(model.lines.map((l) => [l.group, l.name])).toEqual([["Hazy", "Case"], ["Hazy", "Half"], ["Pils", "Case"]]);
    expect(renderToStaticMarkup(createElement(ConfirmOrderView, { model }))).toMatch(/>Hazy<\/h2>[\s\S]*>Case<[\s\S]*>Half<[\s\S]*>Pils<\/h2>[\s\S]*>Case</);
  });

  it("draws each line's quantity as the shared number field when it can be edited", () => {
    const model = toConfirmOrderViewProps(orderSubmittedRidgeline);
    const markup = renderToStaticMarkup(createElement(ConfirmOrderView, { model, quantities: { "l-hazy": "3" }, onQuantity: () => {} }));
    expect(markup.match(/aria-label="Decrease [^"]+ quantity"/g)).toHaveLength(2);
    expect(markup).toMatch(/value="3"/);
    expect(markup).toMatch(/value="10"/);
  });

  it("distinguishes source stock from brewery ATP without inventing another stocked location", () => {
    const model = toConfirmOrderViewProps({
      ...orderSubmittedRidgeline,
      lines: [orderSubmittedRidgeline.lines[0]],
      atp: [{ sku_id: orderSubmittedRidgeline.lines[0].sku_id, qty: 5 }],
      sourceOnHand: [{ sku_id: orderSubmittedRidgeline.lines[0].sku_id, qty: 0 }],
    });
    expect(model.lines[0].qty).toBe(4);
    expect(model.lines[0].detail).toContain("0 on hand at Warehouse · 5 available, all locations");
    expect(model.lines[0].tone).toBe("w");
    expect(model.shortageNote).toMatch(/Add stock at Warehouse.*the full quantity cannot be picked there/i);
    expect(model.shortageNote).not.toMatch(/another location/i);
  });

  it("does not claim other-location stock for a single-location shortage", () => {
    const sku = orderSubmittedRidgeline.lines[0];
    const model = toConfirmOrderViewProps({
      ...orderSubmittedRidgeline,
      lines: [sku],
      atp: [{ sku_id: sku.sku_id, qty: 3 }],
      sourceOnHand: [{ sku_id: sku.sku_id, qty: 3 }],
    });
    expect(model.lines[0].detail).toMatch(/3 on hand at Warehouse/);
    expect(model.shortageNote).toMatch(/Short at Warehouse: .*Add stock at Warehouse.*the full quantity cannot be picked there/i);
    expect(model.shortageNote).not.toMatch(/another location/i);
  });

  it("warns when this order's own quantity takes ATP negative (#415)", () => {
    // ATP excludes a submitted order's own quantity until confirm allocates it:
    // ATP 5 with this order asking 10 leaves −5 after confirm.
    const sku = { ...orderSubmittedRidgeline.lines[0], qty_ordered: 10 };
    const model = toConfirmOrderViewProps({
      ...orderSubmittedRidgeline,
      lines: [sku],
      atp: [{ sku_id: sku.sku_id, qty: 5 }],
      sourceOnHand: [{ sku_id: sku.sku_id, qty: 10 }],
    });
    expect(model.lines[0].tone).toBe("w");
    expect(model.lines[0].detail).toContain("5 available, all locations · leaves −5");
    expect(model.shortageNote).toMatch(/^Confirming promises more than is available for .*; that stays your call\.$/);
  });

  it("does not warn when ATP covers this order exactly", () => {
    const sku = { ...orderSubmittedRidgeline.lines[0], qty_ordered: 5 };
    const model = toConfirmOrderViewProps({
      ...orderSubmittedRidgeline,
      lines: [sku],
      atp: [{ sku_id: sku.sku_id, qty: 5 }],
      sourceOnHand: [{ sku_id: sku.sku_id, qty: 10 }],
    });
    expect(model.lines[0].tone).toBe("");
    expect(model.shortageNote).toBeNull();
  });

  it("does not claim other-location stock for a never-stocked SKU", () => {
    const sku = orderSubmittedRidgeline.lines[0];
    const model = toConfirmOrderViewProps({
      ...orderSubmittedRidgeline,
      lines: [sku],
      atp: [],
      sourceOnHand: [],
    });
    expect(model.shortageNote).toMatch(/Short at Warehouse: .*Add stock at Warehouse.*the full quantity cannot be picked there/i);
    expect(model.shortageNote).not.toMatch(/another location/i);
  });


  it("shows the submitted state without inventing confirm or cancel actions", () => {
    const html = renderToStaticMarkup(createElement(ConfirmOrderView, { model: toConfirmOrderViewProps(orderSubmittedRidgeline) }));
    expect(html).toMatch(/Submitted · ships Sep 10, 2026/);
    expect(html).not.toMatch(/>Confirm order<|>Cancel order</);
    expect(html).not.toMatch(/Next: confirm/);
  });

  it("the live page mounts ConfirmOrderView with no second E.* tree", () => {
    noSecondTree("app/(app)/orders/[id]/confirm/page.tsx");
    const src = noSecondTree("app/(app)/orders/[id]/confirm/confirm-buttons.tsx");
    expect(src).toMatch(/from "@\/components\/mgr\/views\/confirm-order"/);
    expect(src).toMatch(/<ConfirmOrderView\b/);
  });

  it("a confirm that returns warnings says it was confirmed and stops editing quantities (#1489)", () => {
    const src = readFileSync("app/(app)/orders/[id]/confirm/confirm-buttons.tsx", "utf8");
    expect(src).toMatch(/<AtpWarnings\b[^\n]*saved="Order confirmed\."/);
    expect(src).toMatch(/<ConfirmOrderView\b[^\n]*readOnly=\{Boolean\(warnings\)\}/);
    // It leaves for the order, as a clean confirm does (#1503).
    expect(src).toMatch(/router\.push\(`\/orders\/\$\{orderId\}`\); router\.refresh\(\); \}\}>Back to order</);
    expect(src).not.toContain("Back to Orders");
    const model = toConfirmOrderViewProps(orderSubmittedRidgeline);
    const confirmed = renderToStaticMarkup(createElement(ConfirmOrderView, { model, readOnly: true, footer: null }));
    expect(confirmed.match(/<input[^>]*type="number"[^>]*>/g)!.every(input => /\breadOnly=""/.test(input))).toBe(true);
    expect(confirmed).toMatch(/aria-label="Increase [^"]*"[^>]*disabled=""|disabled=""[^>]*aria-label="Increase [^"]*"/);
    const editable = renderToStaticMarkup(createElement(ConfirmOrderView, { model, footer: null }));
    expect(editable).not.toMatch(/readOnly=""/);
  });
});

describe("Complete transfer view loop", () => {
  it("puts the one irreversible warning after the sources and before Complete transfer (#2482)", () => {
    const html = renderToStaticMarkup(createElement(CompleteTransferView, {
      model: toCompleteTransferViewProps(orderTransferComplete),
      sources: createElement("div", null, "Source choices"),
    }));
    const warning = "Moves the beer now. This cannot be undone.";
    expect(html.split(warning)).toHaveLength(2);
    expect(html.indexOf("Source choices")).toBeLessThan(html.indexOf(warning));
    expect(html.indexOf(warning)).toBeLessThan(html.indexOf('data-variant="irreversible"'));
    expect(html).not.toContain("No invoice:");
  });

  it("maps the shared fixture through the adapter", () => {
    const model = toCompleteTransferViewProps(orderTransferComplete);
    expect(model.backTo).toBe("ORD-0088");
    expect(model.backHref).toBeUndefined();
    expect(model.fromLabel).toBe("Warehouse");
    expect(model.toLabel).toBe("Taproom");
    expect(model.lines[0]?.detail).toBe("4 / 4");
  });

  it("shows transfer barrels to two decimals without switching units", () => {
    const line = { id: "l-keg", qty_ordered: 2, qty_picked: 2, bbl_per_unit: 0.16666667, skus: { name: "Sixtel" } };
    const model = toCompleteTransferViewProps({ ...orderTransferComplete, lines: [line] });
    expect(model.tape.map(([, volume]) => volume)).toEqual(["0.33 bbl", "0.33 bbl"]);
  });


  it("the live page mounts CompleteTransferView with no second E.* tree", () => {
    const src = noSecondTree("app/(app)/orders/[id]/complete/page.tsx");
    expect(src).toMatch(/<ShipForm\b/);
    expect(noSecondTree("app/(app)/orders/[id]/ship-form.tsx")).toMatch(/<CompleteTransferView\b/);
  });
});

describe("Put back view loop", () => {
  it("maps staged quantities from the shared picked-restock fixture", () => {
    const model = toPutBackViewProps(orderPickedRestockPutBack);
    expect(model.title).toBe("ORD-0229 · put back");
    expect(model.lines).toEqual([{ key: "l-pils", name: "Pils · 16 oz case", staged: "3" }]);
    expect(model.verb).toBe("Put back 3");
  });

  // #417
  it("stages picked − shipped after a short ship, not picked − ordered", () => {
    const line = { id: "l", qty_ordered: 10, qty_picked: 10, qty_shipped: 6, skus: { name: "Pils" } };
    expect(stagedQty("shipped", line)).toBe(4);
    const model = toPutBackViewProps({
      order: { id: "o", order_no: 240, status: "shipped", needs_restock: true },
      lines: [line],
    });
    expect(model.lines).toEqual([{ key: "l", name: "Pils", staged: "4" }]);
    expect(model.verb).toBe("Put back 4");
    expect(model.note).toBe("Put back 4 Pils. Picked but not shipped.");
    expect(model.note).not.toContain("order changed");
  });

  it("stages picked − ordered before shipping and everything on a cancel", () => {
    expect(stagedQty("picked", { qty_ordered: 6, qty_picked: 10, qty_shipped: null })).toBe(4);
    expect(stagedQty("picked", { qty_ordered: 12, qty_picked: 10, qty_shipped: null })).toBe(0);
    expect(stagedQty("cancelled", { qty_ordered: 6, qty_picked: 10, qty_shipped: null })).toBe(10);
    expect(stagedQty("picked", { qty_ordered: 6, qty_picked: null, qty_shipped: null })).toBe(0);
  });

  it("the Order restock note names the same staged quantity after a short ship", () => {
    const model = toOrderViewProps({
      ...orderPickedRestock,
      order: { ...orderPickedRestock.order, status: "shipped" },
      lines: [{ ...orderPickedRestock.lines[1]!, qty_ordered: 10, qty_picked: 10, qty_shipped: 6 }],
    });
    expect(model.restockNote).toMatch(/^Put back 4 Pils/);
  });

  it("names two-decimal staged quantities exactly on the lines and the order note", () => {
    const line = orderPickedRestock.lines[1]!;
    const lowered = [{ ...line, qty_picked: 8, qty_ordered: 5.9, qty_shipped: null }];
    expect(toPutBackViewProps({ ...orderPickedRestockPutBack, lines: lowered }).lines.map((l) => l.staged)).toEqual(["2.1"]);
    expect(toOrderViewProps({ ...orderPickedRestock, lines: lowered }).restockNote).toMatch(/^Put back 2\.1 Pils/);
  });

  it("totals two-decimal staged quantities exactly on the button", () => {
    const line = orderPickedRestock.lines[1]!;
    const cancelled = toPutBackViewProps({
      order: { ...orderPickedRestockPutBack.order, status: "cancelled" },
      lines: [{ ...line, id: "a", qty_picked: 0.1 }, { ...line, id: "b", qty_picked: 0.2 }],
    });
    expect(cancelled.verb).toBe("Put back 0.3");
  });

  it("returns to its order, and says plainly when nothing is left to put back", () => {
    const model = toPutBackViewProps({ order: { id: "o", order_no: 240, status: "shipped", needs_restock: false }, lines: [], backHref: "/orders/o" });
    expect(model.backTo).toBe("ORD-0240");
    const html = renderToStaticMarkup(createElement(PutBackView, { model }));
    expect(html).toMatch(/href="\/orders\/o"[^>]*>.*ORD-0240<\/a>/);
    expect(html).toContain("Nothing to put back on this order");
    expect(html).not.toContain("flag");
  });


  it("the live page mounts PutBackView with no second E.* tree", () => {
    const src = noSecondTree("app/(app)/orders/[id]/restock/page.tsx");
    expect(src).toMatch(/<PutBackView\b/);
  });
});
