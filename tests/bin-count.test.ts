// tests/bin-count.test.ts — record_bin_count: one count of the beer in a warehouse bin, saved whole or not at all.
import { beforeEach, expect, it } from "vitest";
import { admin, ins, makeBrewery, makeStaffCtx, seedCatalog, seedCustomer, seedLocation, sql } from "./helpers";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import "@/lib/commands/all";

type Beer = { skuId: string; brandId: string };
let breweryId: string, ctx: Ctx, place: { locationId: string; binId: string }, pils: Beer, stout: Beer, lotId: string;
const day = (back: number) => sql(`select ((now() at time zone timezone)::date - ${back})::text from breweries where id='${breweryId}'`, true)[0];
const stock = (beer: Beer, qty: number, extra: object = {}) => ins("inventory_movements", {
  brewery_id: breweryId, sku_id: beer.skuId, location_id: place.locationId, bin_id: place.binId, qty,
  type: qty > 0 ? "opening_balance" : "loss", occurred_on: day(9), created_by: ctx.userId, ...extra });
const adjustments = () => sql(`select concat_ws('|', sku_id, coalesce(lot_id::text, 'none'), trim_scale(qty), occurred_on, note) from inventory_movements
  where brewery_id='${breweryId}' and type='adjustment' order by qty`, true);
const line = (beer: Beer, qtyBefore: number, qty: number, lot: string | null = null) => ({ skuId: beer.skuId, lotId: lot, qtyBefore, qty });
const count = (lines: object[], extra: object = {}, requestId: string = crypto.randomUUID()) =>
  runCommand("record_bin_count", { binId: place.binId, lines, ...extra }, ctx, { requestId, correlationId: requestId });

beforeEach(async () => {
  breweryId = (await makeBrewery()).id;
  ctx = await makeStaffCtx(breweryId, "warehouse");
  const location = await seedLocation(breweryId);
  place = { locationId: location.id, binId: location.binId };
  pils = await seedCatalog(breweryId, { product: "Pils", sku: "Pils case", bblPerUnit: 0.1 });
  stout = await seedCatalog(breweryId, { product: "Stout", sku: "Stout case", bblPerUnit: 0.1 });
  const run = await ins("packaging_runs", { brewery_id: breweryId, brand_id: pils.brandId, planned_on: day(9), created_by: ctx.userId });
  lotId = (await ins("lots", { brewery_id: breweryId, packaging_run_id: run.id, brand_id: pils.brandId, code: "BIN-LOT", packaged_on: day(9) })).id;
  await stock(pils, 10, { lot_id: lotId });
  await stock(pils, 4);
  await stock(stout, 6);
});

it("posts one adjustment per line that differs, by lot, and replays the same request once", async () => {
  const requestId = crypto.randomUUID();
  const lines = [line(pils, 10, 8, lotId), line(pils, 4, 5), line(stout, 6, 6)];
  const saved = await count(lines, {}, requestId);
  expect(saved).toEqual({ counted: 3, adjusted: 2 });
  expect(await count(lines, {}, requestId)).toEqual(saved);
  expect(adjustments()).toEqual([`${pils.skuId}|${lotId}|-2|${day(0)}|Bin count`, `${pils.skuId}|none|1|${day(0)}|Bin count`]);
});

it("saves nothing when stock moved after the sheet was opened", async () => {
  await stock(stout, -1);
  await expect(count([line(pils, 10, 8, lotId), line(stout, 6, 5)])).rejects.toMatchObject({ status: 409, message: "Stock changed while you counted: Stout case is now 5. Count each beer that changed again." });
  expect(adjustments()).toEqual([]);
});

it("refuses the taproom's own beer, which Weekly count owns", async () => {
  await admin.from("locations").update({ uses: ["warehouse", "taproom"] }).eq("id", place.locationId);
  const owned = "This bin holds the taproom's beer. Use Weekly count.";
  // With no bin marked, every bin here is the taproom's.
  await expect(count([line(stout, 6, 5)])).rejects.toThrow(owned);
  const other = await ins("bins", { brewery_id: breweryId, location_id: place.locationId, name: "Tap cooler", for_taproom: true });
  expect(await count([line(stout, 6, 5)])).toEqual({ counted: 1, adjusted: 1 });
  await admin.from("bins").update({ for_taproom: false }).eq("id", other.id);
  await admin.from("bins").update({ for_taproom: true }).eq("id", place.binId);
  await expect(count([line(stout, 5, 4)])).rejects.toThrow(owned);
});

it("refuses a beer a started packaging run is making, until the run closes or is cancelled", async () => {
  const batch = await ins("batches", { brewery_id: breweryId, intended_brand_id: stout.brandId, planned_on: day(9), planned_bbl: 10, created_by: ctx.userId });
  const start = async () => {
    const run = await ins("packaging_runs", { brewery_id: breweryId, brand_id: stout.brandId, batch_id: batch.id, planned_on: day(0), started_at: new Date().toISOString(), created_by: ctx.userId });
    await ins("packaging_run_outputs", { brewery_id: breweryId, run_id: run.id, sku_id: stout.skuId, qty_planned: 20 });
    return run.id as string;
  };
  const end = async (id: string, how: { closed_at: string } | { cancelled_at: string }) => {
    const { error } = await admin.from("packaging_runs").update(how).eq("id", id);
    if (error) throw error;
  };
  const run = await start();
  await expect(count([line(stout, 6, 26)])).rejects.toThrow("Stout case may be from a packaging run that is still open. Close the run first, or leave this beer blank.");
  // Any package of the run's beer can be added before it closes, so one the run does not list may be from it too.
  await admin.from("packaging_run_outputs").delete().eq("run_id", run).throwOnError();
  await expect(count([line(stout, 6, 26)])).rejects.toThrow("Stout case may be from a packaging run that is still open.");
  expect(await count([line(pils, 4, 3)])).toEqual({ counted: 1, adjusted: 1 });
  await end(run, { closed_at: new Date().toISOString() });
  expect(await count([line(stout, 6, 5)])).toEqual({ counted: 1, adjusted: 1 });
  // A cancelled run keeps its start time and never closes.
  await end(await start(), { cancelled_at: new Date().toISOString() });
  expect(await count([line(stout, 5, 4)])).toEqual({ counted: 1, adjusted: 1 });
});

it("refuses a beer whose emptied tank still has packaging to reconcile", async () => {
  const batch = await ins("batches", { brewery_id: breweryId, intended_brand_id: stout.brandId, planned_on: day(9), planned_bbl: 10, created_by: ctx.userId });
  const vessel = await ins("vessels", { brewery_id: breweryId, name: "BT1", kind: "brite", capacity_bbl: 20 });
  const stay = await ins("vessel_occupancies", { brewery_id: breweryId, vessel_id: vessel.id, batch_id: batch.id, initial_bbl: 10,
    started_at: `${day(5)}T12:00:00Z`, ended_at: `${day(1)}T12:00:00Z`, packaging_pending_on: day(1) });
  await expect(count([line(stout, 6, 26)])).rejects.toThrow("Stout case may be in a tank's packaging that is not reconciled yet. Reconcile it first, or leave this beer blank.");
  expect(await count([line(pils, 4, 3)])).toEqual({ counted: 1, adjusted: 1 });
  // With no brand on the batch, its packages could be any beer.
  await admin.from("batches").update({ intended_brand_id: null }).eq("id", batch.id);
  await expect(count([line(pils, 3, 2)])).rejects.toThrow("Pils case may be in a tank's packaging that is not reconciled yet.");
  await admin.from("vessel_occupancies").update({ packaging_pending_on: null }).eq("id", stay.id);
  expect(await count([line(stout, 6, 5)])).toEqual({ counted: 1, adjusted: 1 });
});

it("refuses a beer on a transfer nobody has received, in the bin it left and the bin it is going to", async () => {
  const taproom = await seedLocation(breweryId, { name: "Taproom", uses: ["taproom"] });
  const transfer = await ins("stock_transfers", { brewery_id: breweryId, from_location_id: place.locationId, to_location_id: taproom.id, created_by: ctx.userId, status: "in_transit" });
  const moving = await ins("stock_transfer_lines", { brewery_id: breweryId, transfer_id: transfer.id, sku_id: stout.skuId, qty: 2, qty_picked: 2, from_bin_id: place.binId, to_bin_id: taproom.binId });
  // Asked for but picked at zero, so none of it left.
  await ins("stock_transfer_lines", { brewery_id: breweryId, transfer_id: transfer.id, sku_id: pils.skuId, qty: 2, qty_picked: 0, from_bin_id: place.binId, to_bin_id: taproom.binId });
  await expect(count([line(stout, 6, 4)])).rejects.toThrow("Stout case is on a transfer that is not finished. Receive it if it arrived, cancel it if it came back, or leave this beer blank.");
  const { data: bins } = await admin.from("bins").select("id").eq("location_id", place.locationId).neq("id", place.binId);
  await admin.from("stock_transfer_lines").update({ from_bin_id: bins![0].id, to_bin_id: place.binId }).eq("id", moving.id);
  await expect(count([line(stout, 6, 8)])).rejects.toThrow("Stout case is on a transfer that is not finished.");
  expect(await count([line(pils, 4, 3)])).toEqual({ counted: 1, adjusted: 1 });
  // Only a route marks a transfer in transit. Without one it may have left already, even before anyone records its
  // pick: the Transfers screen records the pick on Receive.
  await admin.from("stock_transfers").update({ status: "submitted" }).eq("id", transfer.id);
  await admin.from("stock_transfer_lines").update({ qty_picked: null }).eq("id", moving.id);
  await expect(count([line(stout, 6, 8)])).rejects.toThrow("Stout case is on a transfer that is not finished.");
  await admin.from("stock_transfer_lines").update({ qty_picked: 2 }).eq("id", moving.id);
  await admin.from("stock_transfers").update({ status: "picked" }).eq("id", transfer.id);
  await expect(count([line(stout, 6, 8)])).rejects.toThrow("Stout case is on a transfer that is not finished.");
  // On a route that has not departed, it is still here.
  const route = await ins("routes", { brewery_id: breweryId, delivery_date: day(0) });
  await ins("deliveries", { brewery_id: breweryId, route_id: route.id, stock_transfer_id: transfer.id, stop_no: 1 });
  // Left for a later route, it stays in transit but waits here again until the new route departs.
  await admin.from("stock_transfers").update({ status: "in_transit" }).eq("id", transfer.id).throwOnError();
  await expect(count([line(stout, 6, 6)])).resolves.toEqual({ counted: 1, adjusted: 0 });
  await admin.from("routes").update({ departed_at: new Date().toISOString() }).eq("id", route.id).throwOnError();
  await expect(count([line(stout, 6, 6)])).rejects.toThrow("Stout case is on a transfer that is not finished.");
  // Receiving moves nothing for a line the pick left out.
  await admin.from("stock_transfer_lines").update({ qty_picked: null }).eq("id", moving.id).throwOnError();
  expect(await count([line(stout, 6, 6)])).toEqual({ counted: 1, adjusted: 0 });
});

it("refuses a beer a customer refused, until its return is recorded", async () => {
  const customer = await seedCustomer(breweryId);
  const order = await ins("orders", { brewery_id: breweryId, customer_id: customer.customerId, ship_to_id: customer.shipToId, sale_channel_id: customer.saleChannelId, from_location_id: place.locationId, status: "shipped", created_by: ctx.userId });
  const refused = await ins("order_lines", { brewery_id: breweryId, order_id: order.id, sku_id: stout.skuId, qty_ordered: 2, qty_picked: 2, qty_shipped: 2, qty_refused: 2, unit_price_cents: 100 });
  const shipment = await ins("shipments", { brewery_id: breweryId, order_id: order.id, created_by: ctx.userId, invoice_timing: "on_delivery" });
  const route = await ins("routes", { brewery_id: breweryId, delivery_date: day(1) });
  await ins("deliveries", { brewery_id: breweryId, route_id: route.id, shipment_id: shipment.id, stop_no: 1 });
  await expect(count([line(stout, 6, 8)])).rejects.toThrow("Stout case was refused at a delivery and its return is not recorded yet. Record it first, or leave this beer blank.");
  expect(await count([line(pils, 4, 3)])).toEqual({ counted: 1, adjusted: 1 });
  await admin.from("order_lines").update({ qty_refused: 0 }).eq("id", refused.id);
  expect(await count([line(stout, 6, 5)])).toEqual({ counted: 1, adjusted: 1 });
});

it("names every beer it refuses at once, saves none of the count, and lists them before counting", async () => {
  const taproom = await seedLocation(breweryId, { name: "Taproom", uses: ["taproom"] });
  const transfer = await ins("stock_transfers", { brewery_id: breweryId, from_location_id: place.locationId, to_location_id: taproom.id, created_by: ctx.userId, status: "in_transit" });
  await ins("stock_transfer_lines", { brewery_id: breweryId, transfer_id: transfer.id, sku_id: stout.skuId, qty: 2, qty_picked: 2, from_bin_id: place.binId, to_bin_id: taproom.binId });
  const batch = await ins("batches", { brewery_id: breweryId, intended_brand_id: pils.brandId, planned_on: day(9), planned_bbl: 10, created_by: ctx.userId });
  const run = await ins("packaging_runs", { brewery_id: breweryId, brand_id: pils.brandId, batch_id: batch.id, planned_on: day(0), started_at: new Date().toISOString(), created_by: ctx.userId });
  const porter = await seedCatalog(breweryId, { product: "Porter", sku: "Porter case", bblPerUnit: 0.1 });
  await stock(porter, 3);
  const onRun = "Pils case may be from a packaging run that is still open. Close the run first, or leave this beer blank.";
  const moving = "Stout case is on a transfer that is not finished. Receive it if it arrived, cancel it if it came back, or leave this beer blank.";
  const blocks = async (as = ctx) => new Map((await runCommand("get_bin_count_blocks", { binId: place.binId }, as) as { sku_id: string; reason: string }[]).map(row => [row.sku_id, row.reason]));
  // Two lots of one beer are refused for one reason, so it is said once.
  expect(await blocks()).toEqual(new Map([[pils.skuId, onRun], [stout.skuId, moving]]));
  const lines = [line(porter, 3, 2), line(pils, 10, 8, lotId), line(pils, 4, 3), line(stout, 6, 4)];
  await expect(count(lines)).rejects.toMatchObject({ status: 400, message: `${onRun} ${moving}` });
  expect(adjustments()).toEqual([]);
  // A changed beer among them keeps the conflict code.
  await expect(count([line(porter, 5, 5), line(stout, 6, 4)])).rejects.toMatchObject({ status: 409, message: `Stock changed while you counted: Porter case is now 3. Count each beer that changed again. ${moving}` });
  await admin.from("packaging_runs").update({ closed_at: new Date().toISOString() }).eq("id", run.id).throwOnError();
  await admin.from("stock_transfers").update({ status: "cancelled" }).eq("id", transfer.id).throwOnError();
  expect(await blocks()).toEqual(new Map());
  expect(await count(lines)).toEqual({ counted: 4, adjusted: 4 });
  for (const role of ["sales", "brewer", "taproom"] as const) await expect(blocks(await makeStaffCtx(breweryId, role))).rejects.toMatchObject({ status: 403 });
  // Another brewery's bin has nothing to say here.
  const elsewhere = await seedLocation((await makeBrewery()).id);
  expect(await runCommand("get_bin_count_blocks", { binId: elsewhere.binId }, ctx)).toEqual([]);
});

it("dates a late count the day it was taken, unless that beer moved since", async () => {
  expect(await count([line(stout, 6, 5)], { countedOn: day(2) })).toEqual({ counted: 1, adjusted: 1 });
  expect(adjustments()).toEqual([`${stout.skuId}|none|-1|${day(2)}|Bin count`]);
  await stock(pils, -1, { occurred_on: day(1) });
  await expect(count([line(pils, 3, 3)], { countedOn: day(2) })).rejects.toThrow(/Pils case moved after .* so this count cannot be dated that day/);
  await expect(count([line(stout, 5, 4)], { countedOn: day(-1) })).rejects.toThrow("a count cannot be dated in the future");
});

it("names a retired beer it cannot adjust, and accepts one that matches", async () => {
  await admin.from("skus").update({ active: false }).eq("id", stout.skuId);
  expect(await count([line(stout, 6, 6)])).toEqual({ counted: 1, adjusted: 0 });
  await expect(count([line(stout, 6, 5)])).rejects.toThrow("Stout case is retired, so its stock cannot change. Restore it in Catalog, or leave it blank.");
});

it("lets a counted line be undone with Reverse movement", async () => {
  await count([line(stout, 6, 5)]);
  const movementId = sql(`select id from inventory_movements where brewery_id='${breweryId}' and note='Bin count'`, true)[0];
  await runCommand("reverse_inventory_movement", { movementId, note: "Miscounted" }, ctx);
  expect(await count([line(stout, 6, 6)])).toEqual({ counted: 1, adjusted: 0 });
});

it("refuses to count a beer whose stock is a part package", async () => {
  await stock(stout, -0.5);
  await expect(count([line(stout, 5.5, 6)])).rejects.toThrow("MGR has 5.5 of Stout case, and this sheet counts whole packages. Leave it blank and enter any difference with Record movement.");
});

it("refuses a line twice, a part package, and a role that cannot adjust stock", async () => {
  await expect(count([line(stout, 6, 5), line(stout, 6, 4)])).rejects.toThrow("count each beer and lot once");
  await expect(count([line(stout, 6, 5.5)])).rejects.toThrow();
  await expect(count([])).rejects.toThrow();
  const sales = await makeStaffCtx(breweryId, "sales");
  await expect(runCommand("record_bin_count", { binId: place.binId, lines: [line(stout, 6, 5)] }, sales)).rejects.toMatchObject({ status: 403 });
  const elsewhere = await seedLocation((await makeBrewery()).id);
  await expect(count([line(stout, 6, 5)], { binId: elsewhere.binId })).rejects.toThrow("bin not found");
  expect(adjustments()).toEqual([]);
});
