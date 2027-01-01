import { beforeEach, expect, it, vi } from "vitest";
import type * as Registry from "@/lib/commands/registry";
const { query, permission, ctx, warehouseMayCancel } = vi.hoisted(() => ({ query: vi.fn(), permission: vi.fn(), ctx: { breweryId: "brewery", roles: ["warehouse"] }, warehouseMayCancel: { value: false } }));
vi.mock("@/lib/brewery", () => ({ getActiveBrewery: async () => ({ id: "brewery" }) }));
vi.mock("@/lib/commands/context", () => ({ buildContext: async () => ctx }));
vi.mock("@/lib/mgr/page-query", () => ({ runPageQuery: query, requirePagePermission: permission }));
// The real role check, with cancel_order opened to Warehouse on demand, as #2879 will.
vi.mock("@/lib/commands/registry", async importOriginal => {
  const registry = await importOriginal<typeof Registry>();
  return { ...registry, canRun: (current: Registry.Ctx, name: string) => registry.canRun(current, name) || (warehouseMayCancel.value && name === "cancel_order" && current.roles.includes("warehouse")) };
});
vi.mock("next/navigation", () => ({ redirect: (href: string) => { throw new Error(href); }, notFound: () => { throw new Error("not found"); } }));
import PickPage from "@/app/(app)/orders/[id]/pick/page";
import { PickForm } from "@/app/(app)/orders/[id]/pick-form";
import ShipPage from "@/app/(app)/orders/[id]/ship/page";
import CompleteTransferPage from "@/app/(app)/orders/[id]/complete/page";

const params = Promise.resolve({ id: "order" });
const order = { id: "order", order_no: 42, status: "confirmed", from_location_id: "source", customers: { name: "Customer" } };
const line = { id: "line", sku_id: "sku", qty_ordered: 5, qty_picked: null, skus: { name: "Exact SKU" } };
beforeEach(() => {
  query.mockReset(); permission.mockReset(); warehouseMayCancel.value = false;
  query.mockImplementation(async name => name === "get_order" ? { order, lines: [line] } : [{ id: "source", name: "Actual cooler" }]);
});

it("guards the Pick deep link before reading data", async () => {
  permission.mockImplementation(() => { throw new Error("denied"); });
  await expect(PickPage({ params })).rejects.toThrow("denied");
  expect(permission.mock.calls.map(call => call[1])).toEqual(["record_pick"]);
  expect(query).not.toHaveBeenCalled();
});

it("passes real identity and source to the shared page adapter", async () => {
  const pick = await PickPage({ params });
  expect(pick.type).toBe(PickForm);
  expect(pick.props.snapshot).toMatchObject({ order, lines: [line], locations: [{ id: "source", name: "Actual cooler" }], backHref: "/orders/order" });
});

it("reads the bins and lots that hold the order's beer", async () => {
  const sources = { stock: [{ bin_id: "bin", stock_id: "sku", lot_code: "L-1", qty: 9 }], bins: [{ id: "bin", name: "Cooler A" }], destinationBins: [] };
  query.mockImplementation(async name => name === "get_order" ? { order, lines: [line] } : name === "get_order_ship_sources" ? sources : []);
  expect((await PickPage({ params })).props.snapshot.sources).toEqual(sources);
});

it("maps the latest existing short_pick event to only its matching line", async () => {
  query.mockImplementation(async name => name === "get_order" ? { order, lines: [line, { ...line, id: "other" }], events: [
    { id: "old", created_at: "2026-10-02T01:00:00Z", event: "short_pick", payload: { line_id: "line" } },
    { id: "new", created_at: "2026-10-02T02:00:00Z", event: "short_pick", payload: { line_id: "line" } },
    { id: "foreign", created_at: "2026-10-02T03:00:00Z", event: "picked", payload: { line_id: "other" } },
  ] } : []);
  const page = await PickPage({ params });
  expect(page.props.snapshot.lines).toEqual([{ ...line, shortPickEventId: "new" }, { ...line, id: "other" }]);
});

it("redirects terminal orders", async () => {
  query.mockImplementation(async name => name === "get_order" ? { order: { ...order, status: "shipped" }, lines: [line] } : []);
  await expect(PickPage({ params })).rejects.toThrow("/orders/order");
});

/** Whether the order's Ship or Complete transfer page treats someone with these roles as able to cancel it. */
async function mayCancel(kind: "wholesale" | "taproom_transfer", roles: string[]) {
  ctx.roles = roles;
  query.mockImplementation(async name => name === "get_order" ? { order: { ...order, kind, status: "picked" }, lines: [{ ...line, qty_picked: 0 }], events: [], shipment: null } : []);
  const page = kind === "wholesale" ? await ShipPage({ params }) : await CompleteTransferPage({ params });
  return page.props.children.props.canCancel;
}

it("tells Admin and Sales they may cancel a customer's order from Ship, and Warehouse that it may not (#2784)", async () => {
  expect(await mayCancel("wholesale", ["admin"])).toBe(true);
  expect(await mayCancel("wholesale", ["warehouse", "sales"])).toBe(true);
  expect(await mayCancel("wholesale", ["warehouse"])).toBe(false);
});

it("follows cancel_order's own roles on a transfer, without opening customers' orders to Warehouse (#2784, #2879)", async () => {
  expect(await mayCancel("taproom_transfer", ["admin"])).toBe(true);
  warehouseMayCancel.value = true;
  expect(await mayCancel("taproom_transfer", ["warehouse"])).toBe(true);
  expect(await mayCancel("wholesale", ["warehouse"])).toBe(false);
});
