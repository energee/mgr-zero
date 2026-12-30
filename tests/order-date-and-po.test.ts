// tests/order-date-and-po.test.ts — set_order_date_and_po moves the requested
// ship date, customer PO and ship-to of a submitted, confirmed or picked order,
// records what changed, and leaves lines, prices and allocations alone.
import { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { DB, admin, asUser, ins, makeBrewery, makeCustomerUser, makeStaffCtx, priceSku, seedCatalog, seedCustomer, seedLocation, sql } from "./helpers";
import { runCommand } from "@/lib/commands/registry";
import "@/lib/commands/all";

let adminCtx: Awaited<ReturnType<typeof makeStaffCtx>>;
let breweryId: string, whId: string, customerId: string, shipToId: string, ohioId: string, skuId: string;

beforeAll(async () => {
  breweryId = (await makeBrewery()).id;
  adminCtx = await makeStaffCtx(breweryId, "admin");
  const wh = await seedLocation(breweryId);
  whId = wh.id;
  const cat = await seedCatalog(breweryId, { sku: "Dated keg", packageType: "keg", bblPerUnit: 0.5 });
  skuId = cat.skuId;
  const cust = await seedCustomer(breweryId);
  ({ customerId, shipToId } = cust);
  ohioId = (await ins("ship_tos", { brewery_id: breweryId, customer_id: customerId, label: "Ohio dock", state: "OH" })).id;
  await priceSku(breweryId, { saleChannelId: cust.saleChannelId, brandId: cat.brandId, formatId: cat.formatId, cents: 4000 });
  await ins("inventory_movements", { brewery_id: breweryId, sku_id: skuId, location_id: whId, bin_id: wh.binId, qty: 100, type: "opening_balance", created_by: adminCtx.userId });
});

type Stage = "draft" | "submitted" | "confirmed" | "picked" | "shipped";

/** A wholesale order moved on to `stage`, dated 2030-01-10 with PO "PO-1". */
async function order(stage: Stage) {
  const { order_id: orderId } = await runCommand("create_order", {
    kind: "wholesale", customerId, shipToId, fromLocationId: whId, requestedShipDate: "2030-01-10", poNumber: "PO-1", lines: [{ skuId, qty: 2 }],
  }, adminCtx) as { order_id: string };
  if (stage === "draft") return orderId;
  await runCommand("submit_order", { orderId }, adminCtx);
  if (stage === "submitted") return orderId;
  await runCommand("confirm_order", { orderId }, adminCtx);
  if (stage === "confirmed") return orderId;
  const { data: line } = await admin.from("order_lines").select("id").eq("order_id", orderId).single();
  await runCommand("record_pick", { orderId, picks: [{ lineId: line!.id, qty: 2 }] }, adminCtx);
  if (stage === "shipped") await runCommand("ship_order", { orderId, ship: [{ lineId: line!.id, qty: 2 }], invoiceTiming: "now" }, adminCtx);
  return orderId;
}

const header = async (orderId: string) =>
  (await admin.from("orders").select("requested_ship_date, po_number").eq("id", orderId).single()).data;
const changes = async (orderId: string) =>
  (await admin.from("order_events").select("payload").eq("order_id", orderId).eq("event", "details_changed").order("created_at")).data!.map((e) => e.payload);
const rest = async (orderId: string) => {
  const { data } = await admin.from("orders").select("status, ship_to_id, pickup, needs_restock, repick_since, order_lines(*)").eq("id", orderId).single();
  const { data: allocations } = await admin.from("allocations").select("*").in("ref", data!.order_lines.map((l) => l.id)).order("id");
  return { ...data, allocations };
};

describe("set_order_date_and_po", () => {
  it.each(["submitted", "confirmed", "picked"] as const)("moves the date and PO of a %s order and nothing else", async (stage) => {
    const orderId = await order(stage);
    const before = await rest(orderId);
    const input = { orderId, requestedShipDate: "2030-01-17", poNumber: "  PO-2 " };
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const result = await runCommand("set_order_date_and_po", input, adminCtx, execution);
    expect(await header(orderId)).toEqual({ requested_ship_date: "2030-01-17", po_number: "PO-2" });
    expect(await rest(orderId)).toEqual(before);
    // A replay answers as before, and saving the same values again records nothing.
    expect(await runCommand("set_order_date_and_po", input, adminCtx, execution)).toEqual(result);
    await runCommand("set_order_date_and_po", input, adminCtx);
    expect(await changes(orderId)).toEqual([{
      before: { requested_ship_date: "2030-01-10", po_number: "PO-1", ship_to: "main" }, requested_ship_date: "2030-01-17", po_number: "PO-2", ship_to: "main",
    }]);
  });

  it.each(["submitted", "confirmed", "picked"] as const)("changes and clears only a %s order's note, recording who and what without duplicate events", async stage => {
    const sales = await makeStaffCtx(breweryId, "sales");
    const orderId = await order(stage);
    const saved = await rest(orderId);
    const edit = (note: string, requestId = crypto.randomUUID()) => runCommand("set_order_date_and_po", { orderId, note }, sales, { requestId, correlationId: crypto.randomUUID() });
    const id = crypto.randomUUID();
    await edit("Call first", id);
    await edit("Call first", id);
    await expect(edit("Replacement", id)).rejects.toThrow();
    await edit("Call first");
    await runCommand("set_order_date_and_po", { orderId, poNumber: "PO-2" }, adminCtx);
    const current = () => admin.from("orders").select("note").eq("id", orderId).single().throwOnError();
    expect((await current()).data.note).toBe("Call first");
    await edit("Side door");
    await edit("");
    expect((await current()).data.note).toBeNull();
    expect(await rest(orderId)).toEqual(saved);
    const { data } = await admin.from("order_events").select("actor,payload").eq("order_id", orderId).eq("event", "details_changed").order("created_at").throwOnError();
    expect(data).toMatchObject([
      { actor: sales.userId, payload: { before: { note: null }, note: "Call first" } },
      { actor: adminCtx.userId, payload: { po_number: "PO-2" } },
      { actor: sales.userId, payload: { before: { note: "Call first" }, note: "Side door" } },
      { actor: sales.userId, payload: { before: { note: "Side door" }, note: null } },
    ]);
  });

  it("keeps whatever is not sent, so a date change on a stale page cannot put back an old PO", async () => {
    const orderId = await order("submitted");
    await runCommand("set_order_date_and_po", { orderId, poNumber: "PO-2" }, adminCtx);
    await runCommand("set_order_date_and_po", { orderId, requestedShipDate: "2030-01-17" }, adminCtx);
    expect(await header(orderId)).toEqual({ requested_ship_date: "2030-01-17", po_number: "PO-2" });
  });

  it("treats an empty draft note as absent for both the comparison and history", async () => {
    const orderId = await order("submitted");
    sql(`update public.orders set note = '' where id = '${orderId}'`);
    await runCommand("set_order_date_and_po", { orderId, note: " " }, adminCtx);
    expect(await changes(orderId)).toEqual([]);
    await runCommand("set_order_date_and_po", { orderId, note: "Ring bell" }, adminCtx);
    expect(await changes(orderId)).toMatchObject([{ before: { note: null }, note: "Ring bell" }]);
  });

  it("records no PO change when the stored PO was blank text", async () => {
    const orderId = await order("submitted");
    // The portal cart and Edit draft store an empty PO as "".
    sql(`update public.orders set po_number = '' where id = '${orderId}'`);
    await runCommand("set_order_date_and_po", { orderId, requestedShipDate: "2030-01-10", poNumber: "" }, adminCtx);
    expect(await changes(orderId)).toEqual([]);
    await runCommand("set_order_date_and_po", { orderId, requestedShipDate: "2030-01-17", poNumber: "" }, adminCtx);
    expect(await changes(orderId)).toEqual([{ before: { requested_ship_date: "2030-01-10", po_number: null, ship_to: "main" }, requested_ship_date: "2030-01-17", po_number: null, ship_to: "main" }]);
  });

  it("does not hold beer released from packaged stock to the release's date", async () => {
    const orderId = await order("submitted");
    const { releases: [release] } = await runCommand("release_sku", { shipsFrom: "2030-01-10", lines: [{ skuId, qty: 5 }] }, adminCtx) as { releases: { id: string }[] };
    sql(`update public.order_lines set release_id = '${release.id}' where order_id = '${orderId}'`);
    await runCommand("set_order_date_and_po", { orderId, requestedShipDate: "2030-01-05" }, adminCtx);
    expect((await header(orderId))!.requested_ship_date).toBe("2030-01-05");
    await runCommand("set_order_date_and_po", { orderId, requestedShipDate: null }, adminCtx);
    expect((await header(orderId))!.requested_ship_date).toBeNull();
  });

  it("clears both when they are null or blank", async () => {
    const orderId = await order("submitted");
    await runCommand("set_order_date_and_po", { orderId, requestedShipDate: null, poNumber: " " }, adminCtx);
    expect(await header(orderId)).toEqual({ requested_ship_date: null, po_number: null });
  });

  it("refuses a draft, which Edit draft changes, and a shipped or cancelled order", async () => {
    const cancelled = await order("submitted");
    await runCommand("cancel_order", { orderId: cancelled, reason: "Closed" }, adminCtx);
    const refused = [[await order("draft"), /order is draft/], [await order("shipped"), /order is shipped/], [cancelled, /order is cancelled/]] as const;
    for (const [orderId, reason] of refused) {
      await expect(runCommand("set_order_date_and_po", { orderId, requestedShipDate: "2030-01-17", poNumber: "PO-2" }, adminCtx)).rejects.toThrow(reason);
      expect(await header(orderId)).toEqual({ requested_ship_date: "2030-01-10", po_number: "PO-1" });
    }
  });

  it("dates a taproom transfer, which has no customer PO", async () => {
    const taproom = await seedLocation(breweryId, { name: "Taproom", uses: ["taproom"] });
    const { order_id: orderId } = await runCommand("create_order", { kind: "taproom_transfer", fromLocationId: whId, toLocationId: taproom.id, lines: [{ skuId, qty: 1 }] }, adminCtx) as { order_id: string };
    await runCommand("submit_order", { orderId }, adminCtx);
    await runCommand("set_order_date_and_po", { orderId, requestedShipDate: "2030-01-17" }, adminCtx);
    expect(await header(orderId)).toEqual({ requested_ship_date: "2030-01-17", po_number: null });
    await expect(runCommand("set_order_date_and_po", { orderId, requestedShipDate: "2030-01-17", poNumber: "PO-2" }, adminCtx)).rejects.toThrow(/no customer PO/);
    await expect(runCommand("set_order_date_and_po", { orderId, shipToId }, adminCtx)).rejects.toThrow(/no ship-to/);
    await runCommand("set_order_date_and_po", { orderId, note: "Back bar" }, adminCtx);
    expect((await changes(orderId)).at(-1)).toMatchObject({ note: "Back bar" });
  });

  it("keeps a pre-order on or after its release's ship date until the batch is packaged or cancelled", async () => {
    await runCommand("set_portal_fulfillment_source", { locationId: whId }, adminCtx);
    const { data: sku } = await admin.from("skus").select("brand_id").eq("id", skuId).single();
    const batch = await ins("batches", { brewery_id: breweryId, intended_brand_id: sku!.brand_id, planned_on: "2030-01-02", planned_bbl: 10, created_by: adminCtx.userId });
    const { releases: [release] } = await runCommand("release_sku", { batchId: batch.id, wholesaleBbl: 6, shipsFrom: "2030-01-16", lines: [{ skuId }] }, adminCtx) as { releases: { id: string }[] };
    const user = await makeCustomerUser(customerId);
    const buyer = { db: await asUser(user.email), userId: user.id, breweryId, roles: ["customer"] as ["customer"], customerId };
    const { quoteId } = await runCommand("portal_quote_order", { shipToId, requestedShipDate: "2030-02-01", poNumber: "PO-1", lines: [{ skuId, qty: 2, releaseId: release.id }] }, buyer) as { quoteId: string };
    const { order_id: orderId } = await runCommand("portal_submit_quote", { quoteId }, buyer) as { order_id: string };

    const move = (requestedShipDate: string | null, poNumber = "PO-1") => runCommand("set_order_date_and_po", { orderId, requestedShipDate, poNumber }, adminCtx);
    await expect(move("2030-01-15")).rejects.toThrow(/Dated keg ships from 2030-01-16; choose a requested date on or after it/);
    await expect(move(null)).rejects.toThrow(/ships from 2030-01-16/);
    await move("2030-01-16");
    expect(await header(orderId)).toEqual({ requested_ship_date: "2030-01-16", po_number: "PO-1" });
    // A release moved later never blocks a PO-only change.
    sql(`update public.releases set ships_from = '2030-03-01' where id = '${release.id}'`);
    await move("2030-01-16", "PO-9");
    await expect(move("2030-01-17")).rejects.toThrow(/ships from 2030-03-01/);
    // A scheduled run has packaged nothing yet, and a closed one only the SKUs it filled.
    const run = await ins("packaging_runs", { brewery_id: breweryId, brand_id: sku!.brand_id, batch_id: batch.id, planned_on: "2030-01-15", created_by: adminCtx.userId });
    await expect(move("2030-01-17")).rejects.toThrow(/ships from 2030-03-01/);
    sql(`update public.packaging_runs set closed_at = now() where id = '${run.id}'`);
    await expect(move("2030-01-17")).rejects.toThrow(/ships from 2030-03-01/);
    await ins("packaging_run_outputs", { brewery_id: breweryId, run_id: run.id, sku_id: skuId, qty_planned: 5, qty_actual: 5 });
    await move("2030-01-14", "PO-9");
    expect(await header(orderId)).toEqual({ requested_ship_date: "2030-01-14", po_number: "PO-9" });
    sql(`update public.packaging_runs set cancelled_at = now(), closed_at = null where id = '${run.id}'`);
    await expect(move("2030-01-13")).rejects.toThrow(/ships from 2030-03-01/);
    // A cancelled batch no longer sets the date: the order ships from other stock.
    sql(`update public.batches set cancelled_at = now() where id = '${batch.id}'`);
    await move("2030-01-12", "PO-9");
    expect(await header(orderId)).toEqual({ requested_ship_date: "2030-01-12", po_number: "PO-9" });
  });
});

describe("set_order_date_and_po ship-to", () => {
  const shipTo = async (orderId: string) => (await admin.from("orders").select("ship_to_id").eq("id", orderId).single()).data!.ship_to_id;
  const removedTo = async (orderId: string) =>
    (await admin.from("inventory_movements").select("dest_state").eq("ref", orderId).eq("type", "sale_removal")).data!.map((m) => m.dest_state);
  const shipLines = async (orderId: string) =>
    (await admin.from("order_lines").select("id").eq("order_id", orderId)).data!.map((l) => ({ line_id: l.id, qty_shipped: 2 }));

  it.each(["submitted", "confirmed", "picked"] as const)("moves only the ship-to of a %s order", async (stage) => {
    const orderId = await order(stage);
    const before = await rest(orderId);
    await runCommand("set_order_date_and_po", { orderId, shipToId: ohioId }, adminCtx);
    expect(await rest(orderId)).toEqual({ ...before, ship_to_id: ohioId });
    expect(await header(orderId)).toEqual({ requested_ship_date: "2030-01-10", po_number: "PO-1" });
    expect(await changes(orderId)).toEqual([{
      before: { requested_ship_date: "2030-01-10", po_number: "PO-1", ship_to: "main" }, requested_ship_date: "2030-01-10", po_number: "PO-1", ship_to: "Ohio dock",
    }]);
    // An omitted ship-to keeps the saved one.
    await runCommand("set_order_date_and_po", { orderId, poNumber: "PO-2" }, adminCtx);
    expect(await shipTo(orderId)).toBe(ohioId);
  });

  it("moves the ship-to of a pickup order, which stays a pickup", async () => {
    const orderId = await order("confirmed");
    await runCommand("set_order_pickup", { orderId, pickup: true }, adminCtx);
    const before = await rest(orderId);
    await runCommand("set_order_date_and_po", { orderId, shipToId: ohioId }, adminCtx);
    expect(await rest(orderId)).toEqual({ ...before, ship_to_id: ohioId });
  });

  it("refuses another customer's ship-to, and any ship-to once the order is shipped", async () => {
    const other = await seedCustomer(breweryId, { name: "Other bar" });
    const orderId = await order("submitted");
    await expect(runCommand("set_order_date_and_po", { orderId, shipToId: other.shipToId }, adminCtx)).rejects.toThrow(/ship-to not found/);
    const shipped = await order("shipped");
    await expect(runCommand("set_order_date_and_po", { orderId: shipped, shipToId: ohioId }, adminCtx)).rejects.toThrow(/order is shipped/);
    expect([await shipTo(orderId), await shipTo(shipped)]).toEqual([shipToId, shipToId]);
  });

  // Whichever takes the order first finishes first, so the removal's state is always the shipped order's.
  it.each(["the change", "Ship"] as const)("agrees with the removal when %s runs first and the other is waiting", async (first) => {
    const orderId = await order("picked");
    const change = { text: "select public.set_order_date_and_po(p_order => $1, p_requested => null, p_clear_requested => false, p_po => null, p_ship_to => $2, p_request_id => $3)", values: [orderId, ohioId, crypto.randomUUID()] };
    const ship = { text: "select public.ship_order(p_order => $1, p_ship => $2::jsonb, p_carrier => null, p_tracking => null, p_request_id => $3)", values: [orderId, JSON.stringify(await shipLines(orderId)), crypto.randomUUID()] };
    const [leading, waiting] = first === "Ship" ? [ship, change] : [change, ship];
    const holder = new Client({ connectionString: DB }), waiter = new Client({ connectionString: DB });
    await Promise.all([holder.connect(), waiter.connect()]);
    let pending: Promise<unknown> | undefined;
    try {
      for (const client of [holder, waiter]) {
        await client.query("set statement_timeout='8s'; set role authenticated");
        await client.query("select set_config('request.jwt.claim.sub',$1,false)", [adminCtx.userId]);
      }
      const pid = (await waiter.query("select pg_backend_pid() pid")).rows[0].pid;
      await holder.query("begin");
      await holder.query(leading);
      pending = waiter.query(waiting).then(() => "done", (error: Error) => error.message);
      await expect.poll(() => sql(`select wait_event_type from pg_stat_activity where pid=${pid}`), { timeout: 3000 }).toContain("Lock");
      await holder.query("commit");
      expect(await pending).toBe(first === "Ship" ? "order is shipped" : "done");
    } finally {
      await holder.query("rollback");
      await Promise.allSettled([pending, holder.end(), waiter.end()]);
    }
    expect(await shipTo(orderId)).toBe(first === "Ship" ? shipToId : ohioId);
    expect(await removedTo(orderId)).toEqual([first === "Ship" ? "PA" : "OH"]);
  });
});
