// tests/order-whole-quantities.test.ts — the Admin setting that allows fractional
// order quantities: off refuses them, on allows them for packages, never for kegs.
import { beforeEach, describe, expect, it } from "vitest";
import { makeBrewery, makeStaffCtx, orderLineBaseline, priceSku, seedCatalog, seedCustomer, seedLocation, sql } from "./helpers";
import { runCommand } from "../lib/commands/registry";
import "../lib/commands/all";

let brewery: { id: string }, ctx: Awaited<ReturnType<typeof makeStaffCtx>>;
let customer: Awaited<ReturnType<typeof seedCustomer>>, warehouseId: string, skuId: string, formatId: string;

const setFractional = (enabled: boolean) => runCommand("set_fractional_order_quantities", { enabled }, ctx);
const WHOLE = /whole units.*Settings/;

async function createOrder(qty: number): Promise<string> {
  const { order_id } = await runCommand("create_order", {
    kind: "wholesale", customerId: customer.customerId, shipToId: customer.shipToId, fromLocationId: warehouseId, lines: [{ skuId, qty }],
  }, ctx) as { order_id: string };
  return order_id;
}
async function confirmOrder(qty: number): Promise<{ orderId: string; lineId: string }> {
  const orderId = await createOrder(qty);
  await runCommand("submit_order", { orderId }, ctx);
  await runCommand("confirm_order", { orderId }, ctx);
  return { orderId, lineId: sql(`select id from public.order_lines where order_id='${orderId}'`)[0] };
}
const adjust = (orderId: string, qty: number) => runCommand("adjust_order_lines", {
  orderId, expectedLines: orderLineBaseline(orderId), lines: [{ skuId, qty }], reasonCode: "damaged",
}, ctx);
const pick = (orderId: string, lineId: string, qty: number) => runCommand("record_pick", { orderId, picks: [{ lineId, qty }] }, ctx);

beforeEach(async () => {
  brewery = await makeBrewery();
  ctx = await makeStaffCtx(brewery.id, "admin");
  warehouseId = (await seedLocation(brewery.id)).id;
  const catalog = await seedCatalog(brewery.id);
  ({ skuId, formatId } = catalog);
  customer = await seedCustomer(brewery.id);
  await priceSku(brewery.id, { saleChannelId: customer.saleChannelId, brandId: catalog.brandId, formatId, cents: 3600 });
});

describe("fractional order quantities", () => {
  it("are refused for a new brewery at every step that sets one", async () => {
    await expect(createOrder(2.5)).rejects.toThrow(WHOLE);
    const { orderId, lineId } = await confirmOrder(5);
    await expect(adjust(orderId, 4.5)).rejects.toThrow(WHOLE);
    await expect(pick(orderId, lineId, 4.5)).rejects.toThrow(WHOLE);
    await expect(runCommand("resolve_short_pick", { orderId, lineId, qtyPicked: 4.5, reason: "short", resolution: "adjust_down" }, ctx)).rejects.toThrow(WHOLE);
    await pick(orderId, lineId, 5);
    expect(() => sql(`update public.order_lines set qty_shipped = 4.5 where id='${lineId}'`)).toThrow(/whole units/);
  });

  it("are allowed for packages, but never for kegs, once an Admin turns the setting on", async () => {
    await setFractional(true);
    const { orderId, lineId } = await confirmOrder(2.5);
    await adjust(orderId, 2.25);
    await pick(orderId, lineId, 2.25);
    sql(`update public.formats set package_type='keg', keg_size='half_bbl', units_per_case=null where id='${formatId}'`);
    await expect(createOrder(1.5)).rejects.toThrow(/whole kegs/);
  });

  it("already on an order can be kept, picked and shipped after the setting is turned off", async () => {
    await setFractional(true);
    const { orderId, lineId } = await confirmOrder(2.5);
    await setFractional(false);
    await adjust(orderId, 2.5);
    await expect(pick(orderId, lineId, 1.5)).rejects.toThrow(WHOLE);
    await pick(orderId, lineId, 2.5);
    sql(`update public.order_lines set qty_shipped = 2.5 where id='${lineId}'`);
  });

  it("can be turned on only by an Admin", async () => {
    const sales = await makeStaffCtx(brewery.id, "sales");
    await expect(runCommand("set_fractional_order_quantities", { enabled: true }, sales)).rejects.toMatchObject({ code: "permission_denied" });
  });
});
