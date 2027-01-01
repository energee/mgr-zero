// Execute the draft-edit server adapter to prove permissions, state gates and option scope.
import { beforeEach, expect, it, vi } from "vitest";
import { breweryDate } from "@/lib/date-format";
const { query, permission } = vi.hoisted(() => ({ query: vi.fn(), permission: vi.fn() }));
vi.mock("@/lib/brewery", () => ({ getActiveBrewery: async () => ({ id: "brewery", timeZone: "Pacific/Kiritimati" }) }));
vi.mock("@/lib/commands/context", () => ({ buildContext: async () => ({ breweryId: "brewery" }) }));
vi.mock("@/lib/mgr/page-query", () => ({ runPageQuery: query, requirePagePermission: permission }));
vi.mock("next/navigation", () => ({ redirect: (href: string) => { throw new Error(href); }, notFound: () => { throw new Error("not found"); } }));

const params = Promise.resolve({ id: "order" });
const order = { id: "order", order_no: 42, kind: "wholesale", status: "draft", customer_id: "customer", sale_channel_id: "frozen-channel", ship_to_id: "ship", requested_ship_date: "2026-10-12", po_number: "PO42", customers: { name: "Buyer" } };
beforeEach(() => {
  query.mockReset(); permission.mockReset();
  query.mockImplementation(async name => name === "get_order" ? { order, lines: [{ id: "line", sku_id: "sku", qty_ordered: 2, skus: { name: "Saved SKU" } }] } : name === "get_customer" ? { customer: { sale_channel_id: "channel" }, shipTos: [{ id: "ship", label: "Dock" }] } : [{ id: "sku", name: "Saved SKU", brands: null }]);
});
it("offers every active SKU for transfers even when the order carries an unpriced sale channel", async () => {
  query.mockImplementation(async name => name === "get_order" ? { order: { ...order, kind: "taproom_transfer", customer_id: null, sale_channel_id: "transfer-channel" }, lines: [{ sku_id: "unpriced", qty_ordered: 2 }] } : [{ id: "unpriced", name: "Unpriced active", brands: null }]);
  const { children: result } = (await (await page())({ params })).props;
  expect(query).toHaveBeenCalledWith("list_skus", { active: true }, expect.anything());
  expect(result.props.model.skus).toEqual([{ id: "unpriced", label: "Unpriced active" }]);
});
it("gives a wholesale draft's SKUs the prices of its sale channel (#2875)", async () => {
  const read = query.getMockImplementation()!;
  query.mockImplementation(async name => name === "list_skus" ? [{ id: "sku", name: "Saved SKU", brands: null, unit_price_cents: 4800 }] : read(name));
  expect((await (await page())({ params })).props.children.props.model.skus).toEqual([{ id: "sku", label: "Saved SKU", unitPriceCents: 4800 }]);
});
async function page() { return (await import("@/app/(app)/orders/[id]/edit/page")).default; }
it("guards edit permission before any reads", async () => {
  permission.mockImplementation(() => { throw new Error("denied"); });
  await expect((await page())({ params })).rejects.toThrow("denied");
  expect(permission).toHaveBeenCalledWith(expect.anything(), "update_draft_order", "Edit draft");
  expect(query).not.toHaveBeenCalled();
});
it.each(["submitted", "confirmed", "picked", "shipped", "cancelled"])("redirects %s before loading edit options", async status => {
  query.mockResolvedValue({ order: { ...order, status }, lines: [] });
  await expect((await page())({ params })).rejects.toThrow("/orders/order");
  expect(query).toHaveBeenCalledTimes(1);
});
it("prefills persisted headers and lines, scopes options to the frozen order channel after the customer channel changes", async () => {
  const { children: result } = (await (await page())({ params })).props;
  expect(result.props.orderId).toBe("order");
  expect(result.props.expectedLines).toEqual({ line: 2 });
  expect(result.props.model).toMatchObject({ shipToId: "ship", requestedShipDate: "2026-10-12", poNumber: "PO42", lines: [{ skuId: "sku", qty: "2" }] });
  expect(query).toHaveBeenCalledWith("list_skus", { saleChannelId: "frozen-channel", active: true }, expect.anything());
});
it("passes the brewery's day, so a past requested ship date can warn", async () => {
  expect((await (await page())({ params })).props.children.props.model.today).toBe(breweryDate("Pacific/Kiritimati"));
});

it("keeps a purchase order draft's inactive material choosable, marked inactive, and hides other inactive ones", async () => {
  const material = (id: string, active: boolean) => ({ id, name: `Material ${id}`, active, purchase_uom: "each", lot_tracked: true });
  query.mockImplementation(async (name, input) => name === "get_purchase_order"
    ? { id: "order", po_no: 7, vendor_id: "vendor", status: "draft", expected_on: null, lines: [{ material_id: "retired", qty_ordered: 5, unit_cost_cents: 300, expected_lot_code: "LOT-1" }] }
    : name === "list_materials" ? [material("current", true), material("retired", false), material("unrelated", false)].filter(row => row.active || input.includeInactive)
      : name === "get_brewery" ? {} : []);
  const { default: editPurchaseOrder } = await import("@/app/(app)/purchase-orders/[id]/edit/page");
  const { props } = await editPurchaseOrder({ params });
  expect(props.materials.map(({ id, name }: { id: string; name: string }) => [id, name])).toEqual([["current", "Material current"], ["retired", "Material retired · inactive"]]);
  expect(props.draft.lines).toEqual([{ materialId: "retired", qty: "5", cost: "3.00", lot: "LOT-1" }]);
});
