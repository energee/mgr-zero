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

  it("keeps a saved pick, by recount or short pick, after the setting is turned off", async () => {
    await setFractional(true);
    const { orderId, lineId } = await confirmOrder(5);
    await pick(orderId, lineId, 2.5);
    await setFractional(false);
    await pick(orderId, lineId, 2.5);
    await runCommand("resolve_short_pick", { orderId, lineId, qtyPicked: 2.5, reason: "short", resolution: "adjust_down" }, ctx);
    expect(sql(`select qty_ordered from public.order_lines where id='${lineId}'`)).toEqual(["2.50"]);
  });

  it("reorders exactly the part of a case that was refused, and only that", async () => {
    const { orderId, lineId } = await confirmOrder(2);
    sql(`update public.orders set status='shipped', shipped_at=now() where id='${orderId}'; update public.order_lines set qty_picked=2, qty_shipped=2, qty_refused=0.5 where id='${lineId}'`);
    const draft = await runCommand("reorder_refused_delivery", { orderId }, ctx) as { order_id: string };
    expect(sql(`select qty_ordered from public.order_lines where order_id='${draft.order_id}'`)).toEqual(["0.50"]);
    await expect(createOrder(0.5)).rejects.toThrow(WHOLE);
  });

  it("lets a draft edit keep the fraction it was reordered with, but not enter a new one", async () => {
    const { orderId, lineId } = await confirmOrder(2);
    sql(`update public.orders set status='shipped', shipped_at=now() where id='${orderId}'; update public.order_lines set qty_picked=2, qty_shipped=2, qty_refused=0.5 where id='${lineId}'`);
    const draft = await runCommand("reorder_refused_delivery", { orderId }, ctx) as { order_id: string };
    const save = (qty: number) => runCommand("update_draft_order", { orderId: draft.order_id, requestedShipDate: "2027-01-15", lines: [{ skuId, qty }] }, ctx);
    await save(0.5);
    expect(sql(`select o.requested_ship_date, l.qty_ordered from public.orders o join public.order_lines l on l.order_id = o.id where o.id='${draft.order_id}'`)).toEqual(["2027-01-15|0.50"]);
    await expect(save(0.25)).rejects.toThrow(WHOLE);
    await save(1);
    await expect(save(0.5)).rejects.toThrow(WHOLE);
  });

  it("suggests replenishment an order can take", async () => {
    const taproom = await seedLocation(brewery.id, { name: "Taproom", uses: ["taproom"] });
    sql(`insert into public.taproom_pars (brewery_id, location_id, sku_id, par_qty) values ('${brewery.id}', '${taproom.id}', '${skuId}', 2.25)`);
    const suggested = async () => (await runCommand("replenishment_suggestions", { locationId: taproom.id }, ctx) as { suggested: number }[]).map(row => row.suggested);
    expect(await suggested()).toEqual([3]);
    await setFractional(true);
    expect(await suggested()).toEqual([2.25]);
    sql(`update public.formats set package_type='keg', keg_size='half_bbl', units_per_case=null where id='${formatId}'`);
    expect(await suggested()).toEqual([3]);
  });

  it("never name another brewery's SKU in the refusal", async () => {
    const foreign = await seedCatalog((await makeBrewery()).id, { sku: "Secret case" });
    const error = await runCommand("create_order", {
      kind: "taproom_transfer", fromLocationId: warehouseId, toLocationId: (await seedLocation(brewery.id, { name: "Taproom", uses: ["taproom"] })).id,
      lines: [{ skuId: foreign.skuId, qty: 2.5 }],
    }, ctx).catch((caught: Error) => caught) as Error;
    expect(error).toBeInstanceOf(Error);
    expect(error.message).not.toContain("Secret case");
  });

  it("can be turned on only by an Admin", async () => {
    const sales = await makeStaffCtx(brewery.id, "sales");
    await expect(runCommand("set_fractional_order_quantities", { enabled: true }, sales)).rejects.toMatchObject({ code: "permission_denied" });
  });
});
