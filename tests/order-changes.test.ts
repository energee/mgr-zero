// tests/order-changes.test.ts — changes after confirm, read back (Phase C of
// docs/plans/portal-release-windows.md): the buyer's portal_order shows each
// change's reason code and line deltas but never who made it or the staff note,
// and list_order_changes filters the staff report by reason, staff member and
// customer in the query.
import { beforeAll, describe, expect, it } from "vitest";
import { admin, orderLineBaseline, asUser, makeBrewery, makeCustomerUser, makeStaffCtx, priceSku, seedCatalog, seedCustomer, seedLocation, sql } from "./helpers"
import { runCommand, type Ctx } from "../lib/commands/registry";
import { ORDER_CHANGE_REASONS } from "../lib/mgr/enums";
import "../lib/commands/all";

let adminCtx: Ctx, salesCtx: Ctx, warehouseCtx: Ctx, buyerCtx: Ctx;
let first: { customerId: string; shipToId: string }, second: { customerId: string; shipToId: string };
let whId: string, tapId: string, skuId: string, otherSkuId: string;
let changedId: string, preOrderId: string, otherCustomerOrderId: string;

async function confirmedOrder(customer: { customerId: string; shipToId: string }) {
  const { order_id: orderId } = await runCommand("create_order", {
    kind: "wholesale", customerId: customer.customerId, shipToId: customer.shipToId, fromLocationId: whId,
    lines: [{ skuId, qty: 6 }, { skuId: otherSkuId, qty: 2 }],
  }, adminCtx) as { order_id: string };
  await runCommand("submit_order", { orderId }, adminCtx);
  await runCommand("confirm_order", { orderId }, adminCtx);
  return orderId;
}

beforeAll(async () => {
  const b = await makeBrewery();
  adminCtx = await makeStaffCtx(b.id, "admin");
  salesCtx = await makeStaffCtx(b.id, "sales");
  warehouseCtx = await makeStaffCtx(b.id, "warehouse");
  whId = (await seedLocation(b.id)).id;
  tapId = (await seedLocation(b.id, { name: "Tap room", uses: ["taproom"] })).id;
  const cat = await seedCatalog(b.id);
  const other = await seedCatalog(b.id, { product: "Pils", sku: "Pils case" });
  skuId = cat.skuId; otherSkuId = other.skuId;
  const c1 = await seedCustomer(b.id, { name: "First Taproom" });
  const c2 = await seedCustomer(b.id, { name: "Second Taproom", saleChannelId: c1.saleChannelId });
  first = c1; second = c2;
  for (const c of [cat, other]) await priceSku(b.id, { saleChannelId: c1.saleChannelId, brandId: c.brandId, formatId: c.formatId, cents: 3600 });

  changedId = await confirmedOrder(first);
  // Damaged: two of the first SKU gone; the second SKU dropped by the customer.
  await runCommand("adjust_order_lines", { orderId: changedId, expectedLines: orderLineBaseline(changedId), reasonCode: "damaged", reason: "Dropped on the dock", lines: [{ skuId, qty: 4 }, { skuId: otherSkuId, qty: 2 }] }, adminCtx);
  await runCommand("adjust_order_lines", { orderId: changedId, expectedLines: orderLineBaseline(changedId), reasonCode: "customer_request", lines: [{ skuId, qty: 4 }] }, salesCtx);

  otherCustomerOrderId = await confirmedOrder(second);
  await runCommand("adjust_order_lines", { orderId: otherCustomerOrderId, expectedLines: orderLineBaseline(otherCustomerOrderId), reasonCode: "short", lines: [{ skuId, qty: 5 }, { skuId: otherSkuId, qty: 2 }] }, adminCtx);

  // A pre-order change keeps free text and is not a change after confirm.
  const { order_id } = await runCommand("create_order", {
    kind: "wholesale", customerId: first.customerId, shipToId: first.shipToId, fromLocationId: whId, lines: [{ skuId, qty: 6 }],
  }, adminCtx) as { order_id: string };
  preOrderId = order_id;
  await runCommand("submit_order", { orderId: preOrderId }, adminCtx);
  await runCommand("adjust_order_lines", { orderId: preOrderId, expectedLines: orderLineBaseline(preOrderId), reason: "Buyer trimmed", lines: [{ skuId, qty: 3 }] }, adminCtx);

  const buyer = await makeCustomerUser(first.customerId);
  buyerCtx = { db: await asUser(buyer.email), userId: buyer.id, breweryId: b.id, roles: ["customer"], customerId: first.customerId } as Ctx;
});

describe("the buyer sees changes after confirm", () => {
  it("portal_order returns each change's reason code and line deltas, oldest first, without actor or note", async () => {
    const got = await runCommand("portal_order", { orderId: changedId }, buyerCtx) as { changes: Record<string, unknown>[] };
    expect(got.changes.map(c => c.reason_code)).toEqual(["damaged", "customer_request"]);
    expect(got.changes[0].changes).toEqual([{ sku_id: skuId, name: expect.any(String), delta: -2 }]);
    expect(got.changes[1].changes).toEqual([{ sku_id: otherSkuId, name: expect.any(String), delta: -2 }]);
    for (const change of got.changes) expect(Object.keys(change).sort()).toEqual(["changes", "created_at", "id", "reason_code"]);
  });

  it("a pre-order change is not one, and another customer's order is not readable", async () => {
    expect((await runCommand("portal_order", { orderId: preOrderId }, buyerCtx) as { changes: unknown[] }).changes).toEqual([]);
    expect((await buyerCtx.db.rpc("portal_order_change_rows", { p_order: otherCustomerOrderId })).data).toEqual([]);
  });
});

describe("list_order_changes (staff report)", () => {
  type Row = { order_id: string; reason_code: string; actor: string; note: string | null; customer_name: string; changes: { delta: number }[] };
  const list = (input: Record<string, unknown>, ctx = adminCtx) => runCommand("list_order_changes", input, ctx) as Promise<{ rows: Row[]; nextCursor: string | null }>;

  it("lists every change after confirm, newest first, with who, why, the note and the line deltas", async () => {
    const { rows, nextCursor } = await list({});
    expect(rows.map(r => r.reason_code)).toEqual(["short", "customer_request", "damaged"]);
    expect(rows[2]).toMatchObject({ order_id: changedId, actor: adminCtx.userId, note: "Dropped on the dock", customer_name: "First Taproom" });
    expect(rows[1]).toMatchObject({ actor: salesCtx.userId, note: null });
    expect(nextCursor).toBeNull();
  });

  it("filters by reason, staff member and customer in the query", async () => {
    expect((await list({ reasonCode: "damaged" })).rows.map(r => r.order_id)).toEqual([changedId]);
    expect((await list({ staffId: salesCtx.userId })).rows.map(r => r.reason_code)).toEqual(["customer_request"]);
    expect((await list({ customerId: second.customerId })).rows.map(r => r.order_id)).toEqual([otherCustomerOrderId]);
    expect((await list({ customerId: first.customerId, staffId: adminCtx.userId })).rows.map(r => r.reason_code)).toEqual(["damaged"]);
  });

  it("pages with a cursor", async () => {
    const page = await list({ limit: 2 });
    expect(page.rows).toHaveLength(2);
    expect((await list({ limit: 2, cursor: page.nextCursor! })).rows.map(r => r.reason_code)).toEqual(["damaged"]);
  });

  it("never reads another brewery's changes", async () => {
    const other = await makeStaffCtx((await makeBrewery()).id, "admin");
    expect((await other.db.rpc("order_change_rows", { p_brewery: adminCtx.breweryId })).data).toEqual([]);
    expect((await list({}, other as Ctx)).rows).toEqual([]);
  });

  it("is Admin and Sales only", async () => {
    await expect(list({}, warehouseCtx)).rejects.toMatchObject({ status: 403 });
    expect((await salesCtx.db.rpc("order_change_rows", { p_brewery: adminCtx.breweryId })).data).toHaveLength(3);
    expect((await warehouseCtx.db.rpc("order_change_rows", { p_brewery: adminCtx.breweryId })).data).toEqual([]);
  });
});

describe("a short pick is a change after confirm", () => {
  let shortId: string, lineId: string;
  const buyerChanges = async () => (await runCommand("portal_order", { orderId: shortId }, buyerCtx) as { changes: Record<string, unknown>[] }).changes;
  const staffChanges = async () => (await runCommand("list_order_changes", { reasonCode: "short_pick" }, salesCtx) as { rows: Record<string, unknown>[] }).rows;

  beforeAll(async () => {
    shortId = await confirmedOrder(first);
    lineId = (await admin.from("order_lines").select("id").eq("order_id", shortId).eq("sku_id", skuId).single()).data!.id;
    await runCommand("resolve_short_pick", { orderId: shortId, lineId, qtyPicked: 4, reason: "Two cans crushed by the forklift", resolution: "adjust_down" }, warehouseCtx);
  });

  it("tells Sales who, why and how many were cut, under its own reason", async () => {
    expect(await staffChanges()).toEqual([expect.objectContaining({
      order_id: shortId, reason_code: "short_pick", actor: warehouseCtx.userId, note: "Two cans crushed by the forklift", customer_name: "First Taproom",
      changes: [{ sku_id: skuId, name: expect.any(String), delta: -2 }],
    })]);
    const all = await runCommand("list_order_changes", { customerId: first.customerId }, salesCtx) as { rows: { reason_code: string }[] };
    expect(all.rows.map(r => r.reason_code)).toContain("short_pick");
  });

  it("tells the buyer how many were cut; the changes list leaves out the staff reason and who counted", async () => {
    const changes = await buyerChanges();
    expect(changes).toEqual([{ id: expect.any(String), created_at: expect.any(String), reason_code: "short_pick", changes: [{ sku_id: skuId, name: expect.any(String), delta: -2 }] }]);
    expect(JSON.stringify(changes)).not.toMatch(/forklift/);
  });

  it("lists a short pick recorded before the old quantity was kept, with no quantity change", async () => {
    const { data: order } = await admin.from("orders").select("brewery_id").eq("id", shortId).single();
    const older = (payload: Record<string, unknown>) => admin.from("order_events").insert({
      brewery_id: order!.brewery_id, order_id: shortId, actor: warehouseCtx.userId, event: "short_pick", created_at: "2026-01-02T00:00:00Z", payload: { line_id: lineId, qty_picked: 5, reason: "Older note", ...payload },
    });
    expect((await older({ resolution: "adjust_down" })).error).toBeNull();
    // keep_owed (retired) left the ordered quantity alone, so it changed nothing the buyer ordered.
    expect((await older({ resolution: "keep_owed" })).error).toBeNull();
    const changes = await buyerChanges();
    expect(changes.map(c => c.changes)).toEqual([[], [{ sku_id: skuId, name: expect.any(String), delta: -2 }]]);
    expect(JSON.stringify(changes)).not.toMatch(/Older note/);
    expect((await staffChanges()).map(r => r.note)).toEqual(["Two cans crushed by the forklift", "Older note"]);
  });
});

describe("a taproom transfer changed after confirm", () => {
  it("needs a reason code and is listed as a taproom transfer, with no customer", async () => {
    const { order_id: orderId } = await runCommand("create_order", {
      kind: "taproom_transfer", fromLocationId: whId, toLocationId: tapId, lines: [{ skuId, qty: 4 }],
    }, adminCtx) as { order_id: string };
    await runCommand("submit_order", { orderId }, adminCtx);
    await runCommand("confirm_order", { orderId }, adminCtx);
    await expect(runCommand("adjust_order_lines", { orderId, expectedLines: orderLineBaseline(orderId), reason: "Tap room full", lines: [{ skuId, qty: 3 }] }, adminCtx))
      .rejects.toThrow(/reason code is required/);
    await runCommand("adjust_order_lines", { orderId, expectedLines: orderLineBaseline(orderId), reasonCode: "brewery_error", lines: [{ skuId, qty: 3 }] }, adminCtx);
    const { rows } = await runCommand("list_order_changes", { reasonCode: "brewery_error" }, adminCtx) as { rows: Record<string, unknown>[] };
    expect(rows).toEqual([expect.objectContaining({ order_id: orderId, kind: "taproom_transfer", customer_id: null, customer_name: null })]);
  });
});

it("adjust_order_lines accepts exactly ORDER_CHANGE_REASONS", () => {
  const live = sql("select pg_get_functiondef('private.adjust_order_lines_impl(uuid,jsonb,text,text)'::regprocedure)", true).join("\n");
  const list = live.match(/p_reason_code <> all \(array\[([^\]]+)\]\)/)?.[1];
  expect(list?.split(",").map(code => code.trim().replace(/^'|'$/g, ""))).toEqual([...ORDER_CHANGE_REASONS]);
});
