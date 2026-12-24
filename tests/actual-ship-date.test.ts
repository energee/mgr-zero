// ship_order's shippedOn: an order entered after it left is dated the day it left.
import { beforeAll, expect, it } from "vitest";
import { admin, ins, makeBrewery, makeStaffCtx, priceSku, seedCatalog, seedCustomer, seedLocation, sql } from "./helpers";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import "@/lib/commands/all";

const ZONE = "Pacific/Kiritimati";
/** The brewery's day, `back` days ago. */
const day = (back: number) => sql(`select ((now() at time zone '${ZONE}')::date - ${back})::text`, true)[0];

type Fixture = { breweryId: string; ctx: Ctx; location: Awaited<ReturnType<typeof seedLocation>>; customer: Awaited<ReturnType<typeof seedCustomer>>; catalog: Awaited<ReturnType<typeof seedCatalog>> };

/** A brewery with 10 returnable kegs on hand since `stockedOn`. */
async function fixture(stockedOn = day(20)): Promise<Fixture> {
  const brewery = await makeBrewery();
  sql(`update breweries set timezone='${ZONE}' where id='${brewery.id}'`);
  const ctx = await makeStaffCtx(brewery.id);
  const location = await seedLocation(brewery.id);
  const customer = await seedCustomer(brewery.id);
  expect((await admin.from("customers").update({ payment_terms: "net30" }).eq("id", customer.customerId)).error).toBeNull();
  const catalog = await seedCatalog(brewery.id, { bblPerUnit: 0.5, packageType: "keg" });
  const pool = await ins("keg_pools", { brewery_id: brewery.id, name: "Fleet", kind: "owned", deposit_cents: 2500 });
  expect((await admin.from("skus").update({ container_source: "owned_fleet", keg_pool_id: pool.id }).eq("id", catalog.skuId)).error).toBeNull();
  await priceSku(brewery.id, { ...catalog, saleChannelId: customer.saleChannelId, cents: 1000 });
  await stock({ breweryId: brewery.id, ctx, location, customer, catalog }, 10, stockedOn);
  return { breweryId: brewery.id, ctx, location, customer, catalog };
}
const stock = (f: Fixture, qty: number, occurredOn: string, binId = f.location.binId) =>
  ins("inventory_movements", { brewery_id: f.breweryId, sku_id: f.catalog.skuId, location_id: f.location.id, bin_id: binId,
    qty, type: qty > 0 ? "opening_balance" : "loss", occurred_on: occurredOn, created_by: f.ctx.userId });

async function picked(f: Fixture, qty = 2, kind: "wholesale" | "taproom_transfer" = "wholesale") {
  const { order_id: orderId } = await runCommand("create_order", { kind, fromLocationId: f.location.id, lines: [{ skuId: f.catalog.skuId, qty }],
    ...(kind === "wholesale" ? { customerId: f.customer.customerId, shipToId: f.customer.shipToId } : { toLocationId: (await seedLocation(f.breweryId, { uses: ["taproom"], name: "Taproom" })).id }) }, f.ctx) as { order_id: string };
  await runCommand("submit_order", { orderId }, f.ctx);
  await runCommand("confirm_order", { orderId }, f.ctx);
  const line = (await admin.from("order_lines").select("id").eq("order_id", orderId).single()).data!;
  await runCommand("record_pick", { orderId, picks: [{ lineId: line.id, qty }] }, f.ctx);
  return { orderId, ship: [{ lineId: line.id, qty }] };
}
async function expectNothingShipped(orderId: string) {
  expect((await admin.from("shipments").select("id").eq("order_id", orderId)).data).toEqual([]);
  expect((await admin.from("inventory_movements").select("id").eq("ref", orderId)).data).toEqual([]);
  expect((await admin.from("orders").select("status").eq("id", orderId).single()).data).toEqual({ status: "picked" });
}

let f: Fixture;
beforeAll(async () => { f = await fixture(); });

it("dates the stock removal, invoice, due date, shipment and shells on the day it left, and keeps when it was entered", async () => {
  const order = await picked(f);
  const shippedOn = day(5);
  const requestId = crypto.randomUUID(), execution = { requestId, correlationId: requestId };
  const input = { ...order, shippedOn };
  const result = await runCommand("ship_order", input, f.ctx, execution) as { invoice_id: string };
  expect(await runCommand("ship_order", input, f.ctx, execution)).toEqual(result);
  await expect(runCommand("ship_order", { ...order, shippedOn: day(4) }, f.ctx, execution)).rejects.toThrow();
  expect(sql(`select concat_ws('|', i.issued_on, i.due_on - i.issued_on, m.occurred_on,
      (sh.shipped_at at time zone '${ZONE}')::date, (o.shipped_at at time zone '${ZONE}')::date, (k.at at time zone '${ZONE}')::date,
      bool_and(i.created_at > now() - interval '1 hour' and m.created_at = i.created_at and sh.created_at = i.created_at and k.created_at = i.created_at))
    from orders o join shipments sh on sh.order_id=o.id join invoices i on i.shipment_id=sh.id
    join inventory_movements m on m.ref=o.id join keg_events k on k.shipment_id=sh.id
    where o.id='${order.orderId}' group by i.issued_on, i.due_on, m.occurred_on, sh.shipped_at, o.shipped_at, k.at`, true))
    .toEqual([[shippedOn, 30, shippedOn, shippedOn, shippedOn, shippedOn, "t"].join("|")]);
});

it("treats today as an ordinary shipment and refuses a future day", async () => {
  const order = await picked(f, 1);
  await expect(runCommand("ship_order", { ...order, shippedOn: day(-1) }, f.ctx)).rejects.toThrow("a shipment cannot be dated in the future");
  await expectNothingShipped(order.orderId);
  await runCommand("ship_order", { ...order, shippedOn: day(0) }, f.ctx);
  expect(sql(`select (sh.shipped_at = sh.created_at)::text from shipments sh where sh.order_id='${order.orderId}'`, true)).toEqual(["true"]);
});

it("refuses a day the beer was not on hand, across bins and on every later day", async () => {
  const g = await fixture(day(6));
  const order = await picked(g, 4);
  await expect(runCommand("ship_order", { ...order, shippedOn: day(7) }, g.ctx)).rejects.toThrow(/had only 0 on hand on/);
  // 10 held, 8 lost three days ago, 8 found today: on hand now, but not on the days between.
  await stock(g, -8, day(3));
  const second = (await ins("bins", { brewery_id: g.breweryId, location_id: g.location.id, name: "Second" })).id;
  await stock(g, 8, day(0), second);
  const [{ lineId }] = order.ship;
  const ship = [{ lineId, qty: 4, sources: [{ binId: g.location.binId, lotId: null, qty: 2 }, { binId: second, lotId: null, qty: 2 }] }];
  await expect(runCommand("ship_order", { orderId: order.orderId, ship, shippedOn: day(5) }, g.ctx)).rejects.toThrow(/had only 2 on hand on/);
  await expectNothingShipped(order.orderId);
  await runCommand("ship_order", { orderId: order.orderId, ship, shippedOn: day(0) }, g.ctx);
});

it("refuses a day inside or before a filed period, and before the books opened", async () => {
  const g = await fixture();
  const order = await picked(g);
  await ins("report_filings", { brewery_id: g.breweryId, jurisdiction: "PA", period_start: day(12), period_end: day(8), figures: {}, filed_at: new Date().toISOString(), filed_by: g.ctx.userId });
  for (const back of [15, 10, 8]) {
    await expect(runCommand("ship_order", { ...order, shippedOn: day(back) }, g.ctx)).rejects.toThrow("a report is filed for a period ending on or after");
  }
  sql(`update breweries set books_opened_on='${day(5)}' where id='${g.breweryId}'`);
  await expect(runCommand("ship_order", { ...order, shippedOn: day(6) }, g.ctx)).rejects.toThrow("the books opened on");
  await expectNothingShipped(order.orderId);
  await runCommand("ship_order", { ...order, shippedOn: day(5) }, g.ctx);
});

it("defers an on-delivery invoice but still dates the removal", async () => {
  const order = await picked(f, 1);
  const result = await runCommand("ship_order", { ...order, invoiceTiming: "on_delivery", shippedOn: day(2) }, f.ctx) as { invoice_id: string | null };
  expect(result.invoice_id).toBeNull();
  expect((await admin.from("inventory_movements").select("occurred_on").eq("ref", order.orderId)).data).toEqual([{ occurred_on: day(2) }]);
});

it("refuses an earlier day for a taproom transfer", async () => {
  const order = await picked(f, 1, "taproom_transfer");
  await expect(runCommand("ship_order", { ...order, shippedOn: day(2) }, f.ctx)).rejects.toThrow("a taproom transfer is dated the day it is completed");
  await expectNothingShipped(order.orderId);
});
