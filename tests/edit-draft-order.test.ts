// Draft-edit contracts: date clearing and role-gated navigation before submission.
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EditDraftOrderView } from "@/components/mgr/views/edit-draft-order";
import { editDraftOrder } from "./fixtures/edit-draft-order";
import { getCommandDefinition, canRun, type Ctx } from "@/lib/commands/registry";
import "@/lib/commands/orders";
import { toOrderViewProps } from "@/lib/mgr/order-view";
import { orderPickedRestock } from "./fixtures/orders";

describe("staff draft editing", () => {
  const orderId = "f0ad7816-04d4-4281-a788-4fe7c13c9211";
  const input = { orderId, lines: [{ skuId: orderId, qty: 2 }] };
  it("accepts explicit null to clear requested date without changing omitted preservation", () => {
    const schema = getCommandDefinition("update_draft_order")!.input;
    expect(schema.safeParse({ ...input, requestedShipDate: null }).success).toBe(true);
    expect(schema.parse(input)).not.toHaveProperty("requestedShipDate");
    expect(schema.parse({ ...input, requestedShipDate: "2026-10-12" })).toHaveProperty("requestedShipDate", "2026-10-12");
    expect(schema.safeParse({ ...input, requestedShipDate: "bad" }).success).toBe(false);
  });
  it.each([{ lines: [] }, { lines: [{ skuId: "pils", qty: "3" }, { skuId: "", qty: "" }] }, { lines: [{ skuId: "pils", qty: "Infinity" }] }])("disables saving an incomplete or nonfinite replacement line set", ({ lines }) => {
    const html = renderToStaticMarkup(createElement(EditDraftOrderView, { model: { ...editDraftOrder, lines }, error: "Save refused" }));
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/);
    expect(html).toContain("Save refused");
  });
  it.each([{ lines: [{ skuId: "pils", qty: "0.001" }] }, { lines: [{ skuId: "pils", qty: "2" }, { skuId: "pils", qty: "3" }] }])("blocks rounded-to-zero quantities and duplicate SKU rows", ({ lines }) => {
    const html = renderToStaticMarkup(createElement(EditDraftOrderView, { model: { ...editDraftOrder, lines } }));
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/);
    expect(html).toContain("Line");
  });
  it("refuses saved SKUs or ship-tos absent from the available options", () => {
    for (const model of [{ ...editDraftOrder, skus: [] }, { ...editDraftOrder, shipTos: [] }]) {
      const html = renderToStaticMarkup(createElement(EditDraftOrderView, { model }));
      expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/);
    }
  });
  it("shows the prefilled shared editor without mutable customer or source pickers", () => {
    const html = renderToStaticMarkup(createElement(EditDraftOrderView, { model: editDraftOrder }));
    expect(html).toContain("River Market");
    expect(html).toContain("PO-42");
    expect(html).toContain("Edit draft");
    expect(html).not.toMatch(/<button[^>]*type="submit"[^>]*disabled/);
  });
  it("warns about a past requested ship date, as New order does", () => {
    const html = (today?: string) => renderToStaticMarkup(createElement(EditDraftOrderView, { model: { ...editDraftOrder, today } }));
    expect(html("2026-10-13")).toContain("This date is in the past. You can still save the order.");
    expect(html("2026-10-12")).not.toContain("in the past");
  });
  it.each(["create_order", "update_draft_order", "create_replenishment_order"])("%s refuses a SKU on two lines, in either letter case", name => {
    const parse = (...skuIds: string[]) => getCommandDefinition(name)!.input.safeParse({
      orderId, kind: "wholesale", fromLocationId: orderId, toLocationId: orderId, lines: skuIds.map(skuId => ({ skuId, qty: 2 })),
    });
    expect(parse(orderId, "f0ad7816-04d4-4281-a788-4fe7c13c9212").success).toBe(true);
    expect(parse(orderId, orderId.toUpperCase()).error?.issues).toEqual([expect.objectContaining({ path: ["lines"], message: "Give each SKU one line" })]);
  });
  describe("price and stock while editing (#2875)", () => {
    const skus = [{ id: "pils", label: "Pils - case", unitPriceCents: 4800 }, { id: "stout", label: "Stout - case", unitPriceCents: 3000 }];
    const atp = [{ sku_id: "pils", qty: 2 }];
    const draw = (model: Partial<typeof editDraftOrder> = {}, stock: typeof atp | undefined = atp) =>
      renderToStaticMarkup(createElement(EditDraftOrderView, { model: { ...editDraftOrder, skus, ...model }, atp: stock }));
    it("shows each beer's price and stock in New order's words, and the estimate under the lines", () => {
      const html = draw();
      expect(html).toContain("$48.00 each · 2 available across all locations");
      expect(html).toContain("$30.00 each · 0 available across all locations");
      expect(html).toMatch(/>Add line<[\s\S]*Items estimate[\s\S]*\$204\.00[\s\S]*>Fulfillment</);
    });
    it("never holds the save for a shortage", () => {
      expect(draw()).not.toMatch(/<button[^>]*type="submit"[^>]*disabled/);
    });
    it("shows a transfer's stock without a price or an estimate", () => {
      const html = draw({ kind: "taproom_transfer", skus: editDraftOrder.skus });
      expect(html).toContain(">2 available across all locations<");
      expect(html).not.toMatch(/\$|Items estimate/);
    });
    it("leaves the stock out until it loads", () => {
      const html = renderToStaticMarkup(createElement(EditDraftOrderView, { model: { ...editDraftOrder, skus } }));
      expect(html).toContain(">$48.00 each<");
      expect(html).not.toContain("available across");
    });
    it("shows nothing for a beer the draft can no longer take, and no estimate that would leave it out", () => {
      const html = draw({ skus: skus.slice(0, 1) });
      expect(html.match(/ each · /g)).toHaveLength(1);
      expect(html).not.toContain("Items estimate");
    });
  });
  it("draws the saved Pickup flag as an on switch", () => {
    const html = renderToStaticMarkup(createElement(EditDraftOrderView, { model: { ...editDraftOrder, pickup: true } }));
    expect(html).toMatch(/<button(?=[^>]*aria-label="Pickup")(?=[^>]*aria-checked="true")/);
  });
  it("keeps editing restricted to Admin and Sales", () => {
    for (const role of ["admin", "sales", "warehouse", "brewer", "customer"] as const) {
      expect(canRun({ roles: [role] } as Ctx, "update_draft_order")).toBe(role === "admin" || role === "sales");
    }
  });
  it("offers edit only for draft and keeps fixture destinations inert", () => {
    for (const status of ["draft", "submitted", "confirmed", "picked", "shipped", "cancelled"] as const) {
      const snapshot = { ...orderPickedRestock, order: { ...orderPickedRestock.order, status } };
      expect(toOrderViewProps(snapshot)).toHaveProperty("editHref", status === "draft" ? "#" : undefined);
      expect(toOrderViewProps({ ...snapshot, backHref: "/orders" })).toHaveProperty("editHref", status === "draft" ? `/orders/${snapshot.order.id}/edit` : undefined);
    }
  });
});
