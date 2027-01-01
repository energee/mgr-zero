// tests/staff-draft-keeps-release.test.ts — a buyer's pre-order
// draft keeps its release when staff save Edit draft without changing a line.
// A release's remaining quantity is counted from order_lines.release_id
// (docs/plans/portal-release-windows.md, "Remaining quantity"), so a dropped
// release lets the next buyer order beer that is already spoken for.
import { beforeAll, describe, expect, it } from "vitest";
import { admin, asUser, makeBrewery, makeCustomerUser, makeStaffCtx, orderLineBaseline, priceSku, seedCatalog, seedCustomer, seedLocation } from "./helpers";
import { runCommand } from "../lib/commands/registry";
import "../lib/commands/all";

let breweryId: string, saleChannelId: string, shipToId: string;
let adminCtx: Awaited<ReturnType<typeof makeStaffCtx>>, salesCtx: typeof adminCtx;
let buyer: { db: Awaited<ReturnType<typeof asUser>>; userId: string; breweryId: string; roles: ["customer"]; customerId: string };

beforeAll(async () => {
  breweryId = (await makeBrewery()).id;
  [adminCtx, salesCtx] = await Promise.all([makeStaffCtx(breweryId, "admin"), makeStaffCtx(breweryId, "sales")]);
  const warehouse = await seedLocation(breweryId);
  await runCommand("set_portal_fulfillment_source", { locationId: warehouse.id }, adminCtx);
  const customer = await seedCustomer(breweryId);
  ({ saleChannelId, shipToId } = customer);
  const user = await makeCustomerUser(customer.customerId);
  buyer = { db: await asUser(user.email), userId: user.id, breweryId, roles: ["customer"], customerId: customer.customerId };
});

/** A planned-batch release of 4, and a buyer's saved draft that takes all 4 from it. */
async function draftOnWholeRelease(name: string) {
  const sku = await seedCatalog(breweryId, { product: name, sku: `${name} case` });
  await priceSku(breweryId, { saleChannelId, brandId: sku.brandId, formatId: sku.formatId, cents: 1000 });
  const { data: batch } = await admin.from("batches").insert({ brewery_id: breweryId, intended_brand_id: sku.brandId, planned_on: "2030-01-02", planned_bbl: 10, created_by: adminCtx.userId }).select("id").single().throwOnError();
  const { releases: [release] } = await runCommand("release_sku", { batchId: batch!.id, shipsFrom: "2030-01-16", lines: [{ skuId: sku.skuId, qty: 4 }] }, salesCtx) as { releases: { id: string }[] };
  const { order_id: orderId } = await runCommand("portal_create_order", { shipToId, requestedShipDate: "2030-02-01", lines: [{ skuId: sku.skuId, qty: 4, releaseId: release.id }] }, buyer) as { order_id: string };
  return { skuId: sku.skuId, releaseId: release.id, orderId };
}

/** What Edit draft sends when staff press Save draft without changing anything. */
async function staffSavesUnchanged(orderId: string) {
  const { lines } = await runCommand("get_order", { orderId }, salesCtx) as { lines: { sku_id: string; qty_ordered: number }[] };
  await runCommand("update_draft_order", { orderId, lines: lines.map(l => ({ skuId: l.sku_id, qty: Number(l.qty_ordered) })) }, salesCtx);
}

async function savedLines(orderId: string) {
  const { data } = await admin.from("order_lines").select("sku_id, qty_ordered, release_id").eq("order_id", orderId).throwOnError();
  return data!.map(l => ({ skuId: l.sku_id, qty: Number(l.qty_ordered), releaseId: l.release_id }));
}

/** One more unit of a release whose 4 are already submitted. */
const orderOneMore = (d: { skuId: string; releaseId: string }) =>
  runCommand("portal_quote_order", { shipToId, requestedShipDate: "2030-02-01", lines: [{ skuId: d.skuId, qty: 1, releaseId: d.releaseId }] }, buyer);

describe("a buyer's pre-order draft", () => {
  it("without a staff edit it keeps its release, and submitting it uses the release up", async () => {
    const d = await draftOnWholeRelease("Untouched Tripel");
    expect(await savedLines(d.orderId)).toEqual([{ skuId: d.skuId, qty: 4, releaseId: d.releaseId }]);
    await runCommand("portal_submit_order", { orderId: d.orderId }, buyer);
    await expect(orderOneMore(d)).rejects.toThrow(/left/);
  });

  it("keeps its release when staff save Edit draft unchanged", async () => {
    const d = await draftOnWholeRelease("Edited Eisbock");
    await staffSavesUnchanged(d.orderId);
    expect(await savedLines(d.orderId)).toEqual([{ skuId: d.skuId, qty: 4, releaseId: d.releaseId }]);
  });

  it("keeps its release when staff change the quantity, and loses it when the buyer's own save leaves it out", async () => {
    const d = await draftOnWholeRelease("Resized Rauchbier");
    await runCommand("update_draft_order", { orderId: d.orderId, lines: [{ skuId: d.skuId, qty: 3 }] }, salesCtx);
    expect(await savedLines(d.orderId)).toEqual([{ skuId: d.skuId, qty: 3, releaseId: d.releaseId }]);
    await runCommand("portal_update_draft_order", { orderId: d.orderId, expectedLines: orderLineBaseline(d.orderId), shipToId, lines: [{ skuId: d.skuId, qty: 3 }] }, buyer);
    expect(await savedLines(d.orderId)).toEqual([{ skuId: d.skuId, qty: 3, releaseId: null }]);
  });

  it("keeps its release when the staff member also has a portal login for that customer", async () => {
    const d = await draftOnWholeRelease("Dual Role Dubbel");
    const dualCtx = await makeStaffCtx(breweryId, "sales");
    await admin.from("customer_users").insert({ customer_id: buyer.customerId, user_id: dualCtx.userId }).throwOnError();
    await runCommand("update_draft_order", { orderId: d.orderId, lines: [{ skuId: d.skuId, qty: 4 }] }, dualCtx);
    expect(await savedLines(d.orderId)).toEqual([{ skuId: d.skuId, qty: 4, releaseId: d.releaseId }]);
  });

  it("still uses the release up when it is submitted after an unchanged staff save", async () => {
    const d = await draftOnWholeRelease("Oversold Oktoberfest");
    await staffSavesUnchanged(d.orderId);
    await runCommand("portal_submit_order", { orderId: d.orderId }, buyer);
    await expect(orderOneMore(d)).rejects.toThrow(/left/);
  });
});
