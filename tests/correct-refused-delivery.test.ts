// tests/correct-refused-delivery.test.ts — an Admin corrects beer a driver
// marked refused by mistake. The refusal stays on record; the correction only
// clears what is still outstanding and, when the invoice is written at delivery,
// bills it. The standard for "right" is the same stop recorded as Delivered.
import { afterEach, describe, expect, it } from "vitest";
import { admin, asUser, closePgSessions, ins, insertFixture, makeBrewery, makeCustomerUser, makeStaffCtx, priceSku, seedCustomer, seedLocation, sql, staffSession } from "./helpers";
import { runCommand } from "@/lib/commands/registry";
import type { TodayItem } from "@/lib/commands/today";
import "@/lib/commands/all";

afterEach(closePgSessions);

type Fixture = Awaited<ReturnType<typeof setup>>;
type Timing = "now" | "on_delivery";
type Correction = { deliveryId: string; reason: string; lines: { orderLineId: string; qty: number }[] };

/** A brewery whose customer buys a returnable keg (with a deposit) and a one-way keg (with a fee). */
async function setup() {
  const brewery = await makeBrewery();
  const ctx = await makeStaffCtx(brewery.id, "admin");
  const wh = await seedLocation(brewery.id);
  const customer = await seedCustomer(brewery.id, { state: "NY" });
  await admin.from("sale_channels").update({ one_way_keg_fee_cents: 1000 }).eq("id", customer.saleChannelId).throwOnError();
  const brand = await ins("brands", { brewery_id: brewery.id, name: "Correction Pils" });
  const pool = await ins("keg_pools", { brewery_id: brewery.id, name: "Fleet", kind: "owned", deposit_cents: 3000 });
  await runCommand("record_keg_event", { poolId: pool.id, kegSize: "sixth_bbl", qty: 50, reason: "acquired", locationId: wh.id, binId: wh.binId }, ctx);
  const sku = async (name: string, poolId: string | null) => {
    const format = await ins("formats", { brewery_id: brewery.id, name, basis: "packaged", package_type: "keg", keg_size: "sixth_bbl", bbl_per_unit: 0.1667 });
    const row = await ins("skus", { brewery_id: brewery.id, brand_id: brand.id, format_id: format.id, name, keg_pool_id: poolId, container_source: poolId ? "owned_fleet" : null });
    await priceSku(brewery.id, { saleChannelId: customer.saleChannelId, brandId: brand.id, formatId: format.id, cents: 9000 });
    await ins("inventory_movements", { brewery_id: brewery.id, sku_id: row.id, location_id: wh.id, bin_id: wh.binId, qty: 50, type: "opening_balance", created_by: ctx.userId });
    return row.id;
  };
  return { brewery, ctx, wh, customer, returnable: await sku("Returnable", pool.id), oneWay: await sku("One-way", null) };
}

/** Takes a draft order to fully picked. */
async function pick(f: Fixture, orderId: string) {
  await runCommand("submit_order", { orderId }, f.ctx);
  await runCommand("confirm_order", { orderId }, f.ctx);
  const lines = (await admin.from("order_lines").select("id, sku_id, qty_ordered").eq("order_id", orderId).throwOnError()).data!;
  await runCommand("record_pick", { orderId, picks: lines.map(l => ({ lineId: l.id, qty: Number(l.qty_ordered) })) }, f.ctx);
  return lines;
}
/** Ships everything on a picked order. */
async function ship(f: Fixture, orderId: string, lines: Awaited<ReturnType<typeof pick>>, invoiceTiming: Timing) {
  await runCommand("ship_order", { orderId, ship: lines.map(l => ({ lineId: l.id, qty: Number(l.qty_ordered) })), invoiceTiming }, f.ctx);
  return (await admin.from("shipments").select("id").eq("order_id", orderId).single().throwOnError()).data!.id;
}

/** An order of 4 returnable and 3 one-way kegs, taken through its stop with `refused` kegs of each marked refused. */
async function deliver(f: Fixture, timing: Timing, refused: { returnable?: number; oneWay?: number } = {}) {
  const { order_id: orderId } = await runCommand("create_order", {
    kind: "wholesale", customerId: f.customer.customerId, shipToId: f.customer.shipToId, fromLocationId: f.wh.id,
    lines: [{ skuId: f.returnable, qty: 4 }, { skuId: f.oneWay, qty: 3 }],
  }, f.ctx) as { order_id: string };
  const lines = await pick(f, orderId);
  const shipmentId = await ship(f, orderId, lines, timing);
  const { routeId } = await runCommand("save_route", { deliveryDate: "2026-10-20", stops: [{ shipmentId, stopNo: 1 }] }, f.ctx) as { routeId: string };
  await runCommand("depart_route", { routeId }, f.ctx);
  const deliveryId = (await admin.from("deliveries").select("id").eq("route_id", routeId).single().throwOnError()).data!.id;
  const returnableLine = lines.find(l => l.sku_id === f.returnable)!.id, oneWayLine = lines.find(l => l.sku_id === f.oneWay)!.id;
  const marked = [{ orderLineId: returnableLine, qty: refused.returnable ?? 0 }, { orderLineId: oneWayLine, qty: refused.oneWay ?? 0 }].filter(l => l.qty > 0);
  await runCommand("confirm_delivery", { deliveryId, signedBy: "Pat", refused: marked, ...(marked.length ? { reason: "customer_refused" } : {}) }, f.ctx);
  return { orderId, shipmentId, routeId, deliveryId, returnableLine, oneWayLine };
}
type Stop = Awaited<ReturnType<typeof deliver>>;

/** Physically check refused returnable kegs back into the bin they shipped from. */
async function checkIn(f: Fixture, stop: Stop, qty: number) {
  const sources = await runCommand("get_invoice_return_sources", { deliveryId: stop.deliveryId }, f.ctx) as { id: string; sku_id: string }[];
  const movementId = sources.find(source => source.sku_id === f.returnable)!.id;
  await runCommand("check_in_refused_return", { deliveryId: stop.deliveryId, locationId: f.wh.id, lines: [{ orderLineId: stop.returnableLine, sources: [{ movementId, binId: f.wh.binId, qty, damaged: false }] }] }, f.ctx);
}

const correct = (f: Fixture, stop: Stop, lines: Correction["lines"], ctx = f.ctx) =>
  runCommand("correct_refused_delivery", { deliveryId: stop.deliveryId, reason: "Driver tapped the wrong line", lines }, ctx) as Promise<{ invoice_id: string | null }>;
const outstanding = async (f: Fixture, stop: Stop) =>
  (await runCommand("list_refused_returns", { deliveryId: stop.deliveryId }, f.ctx) as { sku_name: string; outstanding_qty: number }[])
    .map(row => [row.sku_name, Number(row.outstanding_qty)]).sort();
const invoiceOf = async (stop: Stop) =>
  (await admin.from("invoices").select("*").eq("shipment_id", stop.shipmentId).eq("kind", "invoice").maybeSingle().throwOnError()).data;
/** Close a stop's invoice as staff do in MGR, or as sync records a change made in QuickBooks. */
async function closeInvoice(f: Fixture, stop: Stop, state: "written_off" | "voided" | "deleted") {
  const { id } = (await invoiceOf(stop))!;
  if (state === "written_off") return runCommand("write_off_invoice", { invoiceId: id, reason: "Uncollectable" }, f.ctx);
  sql(`update public.invoices set qbo_invoice_id = 'qbo-${id}', qbo_sync_status = 'pushed', qbo_remote_state = '${state}' where id = '${id}'`, true);
}
const billed = (stop: Pick<Stop, "shipmentId">) => sql(`select l.kind, coalesce(s.name, os.name), l.qty, l.unit_price_cents, l.amount_cents, l.description
  from public.invoice_lines l join public.invoices i on i.id = l.invoice_id
  left join public.skus s on s.id = l.sku_id left join public.order_lines ol on ol.id = l.order_line_id left join public.skus os on os.id = ol.sku_id
  where i.shipment_id = '${stop.shipmentId}' order by 1, 2`);

/** Everything a delivery leaves behind, with names in place of ids so two breweries compare. */
async function books(f: Fixture, stop: Stop) {
  const today = sql(`select private.brewery_today('${f.brewery.id}')`)[0];
  const invoice = await invoiceOf(stop);
  return {
    onHand: sql(`select s.name, sum(m.qty) from public.inventory_movements m join public.skus s on s.id = m.sku_id where m.brewery_id = '${f.brewery.id}' group by 1 order by 1`),
    movements: sql(`select s.name, m.type, m.qty, m.tax_treatment, m.dest_state from public.inventory_movements m join public.skus s on s.id = m.sku_id where m.brewery_id = '${f.brewery.id}' order by 1, 2, 3`),
    shells: sql(`select reason, qty, location_id is null, customer_id is null from public.keg_events where brewery_id = '${f.brewery.id}' order by 1, 2`),
    invoice: invoice && { issued_on: invoice.issued_on, due_on: invoice.due_on }, lines: billed(stop),
    states: sql(`select state, kind, event_date, volume_bbl, sales_cents, source_status, tax_treatment from private.destination_state_facts('${f.brewery.id}', '${today}', '${today}') order by 1, 2, 4, 5`),
    report: sql(`select private.generate_compliance_report('${f.brewery.id}', 'TTB', '${today}', '${today}')->'figures' #- '{stateTransactions}'`),
    outstanding: await outstanding(f, stop),
    today: (await runCommand("get_today", {}, f.ctx) as TodayItem[]).filter(item => item.subjectId === stop.deliveryId),
    route: (await runCommand("list_routes", { id: stop.routeId }, f.ctx) as { routes: { stops: { outstanding_qty: number }[] }[] }).routes[0].stops.map(s => s.outstanding_qty),
  };
}

describe("correct_refused_delivery", () => {
  it.each(["now", "on_delivery"] as const)("leaves stock, kegs, billing, state facts and tasks as Delivered would have (%s)", async (timing) => {
    const [delivered, corrected] = await Promise.all([setup(), setup()]);
    const right = await deliver(delivered, timing);
    const wrong = await deliver(corrected, timing, { returnable: 4, oneWay: 2 });
    expect(await outstanding(corrected, wrong)).toEqual([["One-way", 2], ["Returnable", 4]]);
    await correct(corrected, wrong, [{ orderLineId: wrong.returnableLine, qty: 4 }, { orderLineId: wrong.oneWayLine, qty: 2 }]);
    const expected = await books(delivered, right);
    expect(expected.lines).toHaveLength(4); // two beers, one deposit, one fee
    expect(await books(corrected, wrong)).toEqual(expected);
  });

  it("bills a stop recorded as wholly refused, once, and adds later corrections to that invoice", async () => {
    const f = await setup();
    const stop = await deliver(f, "on_delivery", { returnable: 4, oneWay: 3 });
    expect(await invoiceOf(stop)).toBeNull();
    const first = await correct(f, stop, [{ orderLineId: stop.returnableLine, qty: 1 }]);
    const invoice = await invoiceOf(stop);
    expect(first.invoice_id).toBe(invoice!.id);
    expect(billed(stop)).toEqual(["sku|Returnable|1.00|9000|9000|Returnable", "keg_deposit|Returnable|1.00|3000|3000|Fleet deposit"]);
    expect(await outstanding(f, stop)).toEqual([["One-way", 3], ["Returnable", 3]]);
    await correct(f, stop, [{ orderLineId: stop.returnableLine, qty: 2 }, { orderLineId: stop.oneWayLine, qty: 1 }]);
    expect(await invoiceOf(stop)).toEqual(invoice);
    expect(billed(stop).map(row => row.split("|").slice(0, 3))).toEqual([
      ["sku", "One-way", "1.00"], ["sku", "Returnable", "3.00"], ["keg_deposit", "Returnable", "3.00"], ["one_way_keg_fee", "One-way", "1.00"],
    ]);
  });

  it("does not change an invoice written at ship", async () => {
    const f = await setup();
    const stop = await deliver(f, "now", { returnable: 2 });
    const before = [await invoiceOf(stop), sql(`select id, qty, amount_cents from public.invoice_lines where invoice_id = '${(await invoiceOf(stop))!.id}' order by id`)];
    // Money already settled at ship is no reason to refuse: nothing is billed.
    await runCommand("record_invoice_payment", { invoiceId: (before[0] as { id: string }).id, amountCents: 100, receivedOn: sql(`select private.brewery_today('${f.brewery.id}')`)[0], method: "check" }, f.ctx);
    await correct(f, stop, [{ orderLineId: stop.returnableLine, qty: 2 }]);
    expect([await invoiceOf(stop), sql(`select id, qty, amount_cents from public.invoice_lines where invoice_id = '${(await invoiceOf(stop))!.id}' order by id`)]).toEqual(before);
    expect(await outstanding(f, stop)).toEqual([]);
    // Corrected beer that comes back later is an ordinary return: all 4 kegs, not only the 2 the driver marked accepted.
    const beer = sql(`select l.id from public.invoice_lines l join public.invoices i on i.id = l.invoice_id where i.shipment_id = '${stop.shipmentId}' and l.sku_id = '${f.returnable}'`)[0];
    await runCommand("return_shipment", { invoiceId: (await invoiceOf(stop))!.id, locationId: f.wh.id, reason: "unsold", lines: [{ invoiceLineId: beer, qty: 4 }] }, f.ctx);
  });

  // A closed invoice changes how refused beer comes back (check-in, no credit), not what a correction does.
  it.each(["written_off", "voided", "deleted"] as const)("bills nothing and ends as Delivered would have when the invoice written at ship was %s", async (state) => {
    const [delivered, corrected] = await Promise.all([setup(), setup()]);
    const right = await deliver(delivered, "now");
    const wrong = await deliver(corrected, "now", { returnable: 4, oneWay: 2 });
    await closeInvoice(delivered, right, state);
    await closeInvoice(corrected, wrong, state);
    expect(await runCommand("get_delivery_stop", { deliveryId: wrong.deliveryId }, corrected.ctx)).toMatchObject({ delivery: { needs_credit: false } });
    const before = [await invoiceOf(wrong), billed(wrong)];
    expect((await books(corrected, wrong)).today).toEqual([expect.objectContaining({ reason: "refused_return" })]);
    await correct(corrected, wrong, [{ orderLineId: wrong.returnableLine, qty: 4 }, { orderLineId: wrong.oneWayLine, qty: 2 }]);
    expect(await books(corrected, wrong)).toEqual(await books(delivered, right));
    expect([await invoiceOf(wrong), billed(wrong)]).toEqual(before);
    expect(sql(`select count(*) from public.invoices where brewery_id = '${corrected.brewery.id}'`)).toEqual(["1"]);
  });

  it("splits one refusal between a credit, a correction and a check-in after its invoice is written off", async () => {
    const f = await setup();
    const stop = await deliver(f, "now", { returnable: 4 });
    const beer = sql(`select l.id from public.invoice_lines l join public.invoices i on i.id = l.invoice_id where i.shipment_id = '${stop.shipmentId}' and l.sku_id = '${f.returnable}'`)[0];
    await runCommand("return_shipment", { invoiceId: (await invoiceOf(stop))!.id, refusedDeliveryId: stop.deliveryId, locationId: f.wh.id, reason: "unsold", lines: [{ invoiceLineId: beer, qty: 1 }] }, f.ctx);
    await closeInvoice(f, stop, "written_off");
    await expect(correct(f, stop, [{ orderLineId: stop.returnableLine, qty: 4 }])).rejects.toThrow(/only 3 .* still outstanding/i);
    await correct(f, stop, [{ orderLineId: stop.returnableLine, qty: 1 }]);
    await expect(checkIn(f, stop, 3)).rejects.toThrow(/outstanding/i);
    await checkIn(f, stop, 2);
    expect(await outstanding(f, stop)).toEqual([]);
    // 50 opened, 4 shipped, 3 came back: the customer holds the one corrected keg.
    const after = await books(f, stop);
    expect(after.onHand).toContain("Returnable|49.00");
    expect(sql(`select sum(case when reason = 'shipped' then -qty else qty end) from public.keg_events where brewery_id = '${f.brewery.id}' and reason in ('shipped', 'returned')`)).toEqual(["-1"]);
  });

  it("keeps the driver's record and adds the correction to the order's history and the stop", async () => {
    const f = await setup();
    const stop = await deliver(f, "on_delivery", { returnable: 2 });
    const original = async () => [
      sql(`select to_jsonb(d) from public.deliveries d where id = '${stop.deliveryId}'`),
      sql(`select id, qty_refused from public.order_lines where order_id = '${stop.orderId}' order by id`),
      sql(`select to_jsonb(e) from public.order_events e where order_id = '${stop.orderId}' and event = 'delivered'`),
    ];
    const before = await original();
    const { invoice_id } = await correct(f, stop, [{ orderLineId: stop.returnableLine, qty: 1 }]);
    expect(await original()).toEqual(before);
    const lines = [{ order_line_id: stop.returnableLine, qty: 1 }];
    const events = (await admin.from("order_events").select("actor, payload").eq("order_id", stop.orderId).eq("event", "refusal_corrected").throwOnError()).data;
    expect(events).toEqual([{ actor: f.ctx.userId, payload: { delivery_id: stop.deliveryId, lines, reason: "Driver tapped the wrong line", invoice_id } }]);
    expect(await runCommand("get_delivery_stop", { deliveryId: stop.deliveryId }, f.ctx)).toMatchObject({
      lines: expect.arrayContaining([expect.objectContaining({ id: stop.returnableLine, qty: 4, refused: 2, corrected: 1 })]),
      corrections: [{ reason: "Driver tapped the wrong line", lines }],
    });
    // The buyer sees what they kept.
    const buyer = await asUser((await makeCustomerUser(f.customer.customerId)).email);
    const seen = (await buyer.rpc("portal_order_rows", { p_order: stop.orderId }).single().throwOnError()).data!;
    expect(seen.order_lines).toContainEqual(expect.objectContaining({ id: stop.returnableLine, qty_shipped: 4, qty_refused: 1 }));
  });

  it("is refused to everyone but an Admin of that brewery, by the database", async () => {
    const f = await setup();
    const stop = await deliver(f, "on_delivery", { returnable: 2 });
    const others = await Promise.all([
      makeStaffCtx(f.brewery.id, ["warehouse", "sales", "brewer", "taproom"]),
      makeStaffCtx((await makeBrewery()).id, "admin"),
    ]);
    for (const other of others) {
      const { error } = await other.db.rpc("correct_refused_delivery", {
        p_delivery: stop.deliveryId, p_lines: [{ order_line_id: stop.returnableLine, qty: 2 }], p_reason: "Mine", p_request_id: crypto.randomUUID(),
      });
      expect(error?.message).toMatch(/permission/i);
    }
    await expect(correct(f, stop, [{ orderLineId: stop.returnableLine, qty: 2 }], others[0])).rejects.toMatchObject({ status: 403 });
    expect(await outstanding(f, stop)).toEqual([["Returnable", 2]]);
  });

  it("rejects a blank reason, a bad quantity, an unknown line and an open or transfer stop", async () => {
    const f = await setup();
    const stop = await deliver(f, "on_delivery", { returnable: 2 });
    const raw = async (lines: unknown, reason = "Mistake", delivery = stop.deliveryId) => (await f.ctx.db.rpc("correct_refused_delivery", {
      p_delivery: delivery, p_lines: lines as never, p_reason: reason, p_request_id: crypto.randomUUID(),
    })).error?.message ?? "accepted";
    const line = { order_line_id: stop.returnableLine, qty: 1 };
    expect(await raw([line], "  ")).toMatch(/reason/i);
    for (const lines of [[], null, {}, [{ ...line, qty: 0 }], [{ ...line, qty: -1 }], [{ ...line, qty: null }], [{ ...line, qty: "NaN" }], [{ ...line, qty: 0.001 }]]) {
      expect(await raw(lines)).toMatch(/quantity|at least one line/i);
    }
    expect(await raw([{ ...line, qty: 0.5 }])).toMatch(/whole kegs/i);
    expect(await raw([line, line])).toMatch(/duplicate/i);
    expect(await raw([{ ...line, qty: 3 }])).toMatch(/only 2 .* still outstanding/i);
    expect(await raw([{ order_line_id: stop.oneWayLine, qty: 1 }])).toMatch(/nothing.*outstanding/i);
    expect(await raw([{ order_line_id: crypto.randomUUID(), qty: 1 }])).toMatch(/line not found/i);
    const { id: transferId } = await ins("stock_transfers", { brewery_id: f.brewery.id, from_location_id: f.wh.id, to_location_id: (await seedLocation(f.brewery.id, { name: "Annex" })).id, created_by: f.ctx.userId });
    const transferStop = await ins("deliveries", { brewery_id: f.brewery.id, route_id: stop.routeId, stop_no: 2, stock_transfer_id: transferId, delivered_at: new Date().toISOString(), outcome: "refused" });
    expect(await raw([line], "Mistake", transferStop.id)).toMatch(/customer stop/i);
    expect(await outstanding(f, stop)).toEqual([["Returnable", 2]]);
  });

  it("corrects only what is not checked in, credited or on a reorder that has not shipped", async () => {
    const f = await setup();
    const checkedIn = await deliver(f, "on_delivery", { returnable: 2 });
    await checkIn(f, checkedIn, 1);
    await expect(correct(f, checkedIn, [{ orderLineId: checkedIn.returnableLine, qty: 2 }])).rejects.toThrow(/only 1 .* still outstanding/i);
    await correct(f, checkedIn, [{ orderLineId: checkedIn.returnableLine, qty: 1 }]);
    await expect(correct(f, checkedIn, [{ orderLineId: checkedIn.returnableLine, qty: 1 }])).rejects.toThrow(/nothing.*outstanding/i);

    const credited = await deliver(f, "now", { returnable: 1 });
    const beer = sql(`select l.id from public.invoice_lines l join public.invoices i on i.id = l.invoice_id where i.shipment_id = '${credited.shipmentId}' and l.sku_id = '${f.returnable}'`)[0];
    await runCommand("return_shipment", { invoiceId: (await invoiceOf(credited))!.id, refusedDeliveryId: credited.deliveryId, locationId: f.wh.id, reason: "unsold", lines: [{ invoiceLineId: beer, qty: 1 }] }, f.ctx);
    await expect(correct(f, credited, [{ orderLineId: credited.returnableLine, qty: 1 }])).rejects.toThrow(/nothing.*outstanding/i);

    const reordered = await deliver(f, "now", { returnable: 3, oneWay: 1 });
    const draft = await runCommand("reorder_refused_delivery", { orderId: reordered.orderId }, f.ctx) as { order_id: string };
    await expect(correct(f, reordered, [{ orderLineId: reordered.returnableLine, qty: 1 }])).rejects.toThrow(/ORD-\d{4}.*reorder/i);
    // A reorder raised for new demand holds it too. Lowering it to what the customer really refused frees the rest.
    const setDraft = (qty: number) => runCommand("update_draft_order", { orderId: draft.order_id, shipToId: f.customer.shipToId, lines: [{ skuId: f.returnable, qty }] }, f.ctx);
    await setDraft(10);
    await expect(correct(f, reordered, [{ orderLineId: reordered.returnableLine, qty: 1 }])).rejects.toThrow(/ORD-\d{4}.*reorder/i);
    await setDraft(1);
    await expect(correct(f, reordered, [{ orderLineId: reordered.returnableLine, qty: 3 }])).rejects.toThrow(/ORD-\d{4}.*reorder/i);
    await correct(f, reordered, [{ orderLineId: reordered.returnableLine, qty: 2 }, { orderLineId: reordered.oneWayLine, qty: 1 }]);
    await setDraft(10);
    await runCommand("cancel_order", { orderId: draft.order_id, reason: "Customer has it" }, f.ctx);
    await correct(f, reordered, [{ orderLineId: reordered.returnableLine, qty: 1 }]);
    expect(await outstanding(f, reordered)).toEqual([]);
  });

  // The customer kept the first delivery and received the reorder, so holds and pays for both.
  it.each(["now", "on_delivery"] as const)("corrects a refusal once its reorder has shipped, as if the customer had simply ordered more (%s)", async (timing) => {
    const [ordered, reordered] = await Promise.all([setup(), setup()]);
    const right = await deliver(ordered, timing);
    const more = await runCommand("create_order", {
      kind: "wholesale", customerId: ordered.customer.customerId, shipToId: ordered.customer.shipToId, fromLocationId: ordered.wh.id, lines: [{ skuId: ordered.returnable, qty: 2 }],
    }, ordered.ctx) as { order_id: string };
    const moreShipment = await ship(ordered, more.order_id, await pick(ordered, more.order_id), "now");

    const wrong = await deliver(reordered, timing, { returnable: 2 });
    const { order_id: reorderId } = await runCommand("reorder_refused_delivery", { orderId: wrong.orderId }, reordered.ctx) as { order_id: string };
    const picked = await pick(reordered, reorderId);
    // Until it ships, the reorder can still be lowered or cancelled.
    await expect(correct(reordered, wrong, [{ orderLineId: wrong.returnableLine, qty: 2 }])).rejects.toThrow(/ORD-\d{4}.*reorder/i);
    const reorderShipment = await ship(reordered, reorderId, picked, "now");
    const reorderBill = billed({ shipmentId: reorderShipment });
    await correct(reordered, wrong, [{ orderLineId: wrong.returnableLine, qty: 2 }]);

    expect(await books(reordered, wrong)).toEqual(await books(ordered, right));
    expect(billed({ shipmentId: reorderShipment })).toEqual(reorderBill);
    expect(reorderBill).toEqual(billed({ shipmentId: moreShipment }));
  });

  it("reorders only what is still refused after a correction", async () => {
    const f = await setup();
    const stop = await deliver(f, "on_delivery", { returnable: 3, oneWay: 1 });
    await correct(f, stop, [{ orderLineId: stop.returnableLine, qty: 1 }, { orderLineId: stop.oneWayLine, qty: 1 }]);
    const draft = await runCommand("reorder_refused_delivery", { orderId: stop.orderId }, f.ctx) as { order_id: string };
    expect(sql(`select s.name, l.qty_ordered from public.order_lines l join public.skus s on s.id = l.sku_id where l.order_id = '${draft.order_id}'`)).toEqual(["Returnable|2.00"]);
    const whole = await deliver(f, "on_delivery", { returnable: 1 });
    await correct(f, whole, [{ orderLineId: whole.returnableLine, qty: 1 }]);
    await expect(runCommand("reorder_refused_delivery", { orderId: whole.orderId }, f.ctx)).rejects.toThrow(/no refused delivery quantities/i);
  });

  it("never changes a delivery invoice that is sent, voided, deleted, paid, credited, written off or in a filed period", async () => {
    const f = await setup();
    const today = sql(`select private.brewery_today('${f.brewery.id}')`)[0];
    const connection = await ins<{ id: string; realm_id: string }>("qbo_connections", { brewery_id: f.brewery.id, realm_id: `realm-${f.brewery.id}`, state: "connected", granted_scopes: ["com.intuit.quickbooks.accounting"], credential_version: 1 });
    const push = (invoiceId: string, status: string) => insertFixture("qbo_pushes", { brewery_id: f.brewery.id, invoice_id: invoiceId, connection_id: connection.id, realm_id: connection.realm_id,
      entity_type: "Invoice", provider_request_id: crypto.randomUUID(), request_body: "{}", local_snapshot: {}, attempt_reason: "initial", status,
      ...(status === "pushed" ? { qbo_entity_id: invoiceId, response: {}, finished_at: new Date().toISOString() } : {}) });
    const cases: [string, RegExp, (invoiceId: string) => unknown][] = [
      ["pending push", /QuickBooks/, id => push(id, "pending")],
      ["earlier push", /QuickBooks/, id => push(id, "pushed")],
      ["QuickBooks id", /QuickBooks/, id => sql(`update public.invoices set qbo_invoice_id = 'qbo-${id}' where id = '${id}'`, true)],
      ["void in QuickBooks", /QuickBooks/, id => sql(`update public.invoices set qbo_invoice_id = 'qbo-${id}', qbo_remote_state = 'voided' where id = '${id}'`, true)],
      ["deletion in QuickBooks", /QuickBooks/, id => sql(`update public.invoices set qbo_invoice_id = 'qbo-${id}', qbo_remote_state = 'deleted' where id = '${id}'`, true)],
      ["part payment", /payment/, id => runCommand("record_invoice_payment", { invoiceId: id, amountCents: 100, receivedOn: today, method: "check" }, f.ctx)],
      ["credit", /credit/, id => runCommand("return_shipment", { invoiceId: id, locationId: f.wh.id, reason: "unsold", lines: [{ invoiceLineId: sql(`select id from public.invoice_lines where invoice_id = '${id}' and sku_id = '${f.returnable}'`)[0], qty: 1 }] }, f.ctx)],
      ["write-off", /written off/, id => runCommand("write_off_invoice", { invoiceId: id, reason: "Uncollectable" }, f.ctx)],
      ["filed period", /filed/, id => sql(`update public.invoices set issued_on = '2025-01-15' where id = '${id}';
        insert into public.report_filings (brewery_id, jurisdiction, period_start, period_end, figures, filed_at) values ('${f.brewery.id}', 'TTB', '2025-01-01', '2025-01-31', '{}', now())`, true)],
    ];
    for (const [name, message, close] of cases) {
      const stop = await deliver(f, "on_delivery", { returnable: 2 });
      const invoice = (await invoiceOf(stop))!;
      await close(invoice.id);
      const before = [await invoiceOf(stop), billed(stop)];
      const refusal = await correct(f, stop, [{ orderLineId: stop.returnableLine, qty: 2 }]).then(() => "", (error: Error) => error.message);
      expect(refusal, name).toMatch(message);
      expect(refusal, name).toContain("Check in this beer, then ship only what was delivered on a new order");
      expect([await invoiceOf(stop), billed(stop)], name).toEqual(before);
      expect(await outstanding(f, stop), name).toEqual([["Returnable", 2]]);
    }
  });

  // What MGR tells staff to do to bill the beer when the first invoice can no longer bill it.
  it.each(["on_delivery", "now"] as const)("ends with the same stock and a new invoice when a closed one is replaced by check-in and a reorder (%s)", async (timing) => {
    // Two of four kegs were really refused. The other brewery's driver marked all four.
    const [right, late] = await Promise.all([setup(), setup()]);
    const refusal = await deliver(right, timing, { returnable: 2 });
    await closeInvoice(right, refusal, "voided");
    await checkIn(right, refusal, 2);
    const stop = await deliver(late, timing, { returnable: 4 });
    await closeInvoice(late, stop, "voided");
    await checkIn(late, stop, 4);
    const { order_id: orderId } = await runCommand("reorder_refused_delivery", { orderId: stop.orderId }, late.ctx) as { order_id: string };
    // The draft holds all four, so staff take off what the customer really refused.
    await runCommand("update_draft_order", { orderId, shipToId: late.customer.shipToId, lines: [{ skuId: late.returnable, qty: 2 }] }, late.ctx);
    const shipmentId = await ship(late, orderId, await pick(late, orderId), "now");
    const stock = (f: Fixture) => [
      sql(`select s.name, sum(m.qty) from public.inventory_movements m join public.skus s on s.id = m.sku_id where m.brewery_id = '${f.brewery.id}' group by 1 order by 1`),
      sql(`select sum(case when reason = 'shipped' then -qty else qty end) from public.keg_events where brewery_id = '${f.brewery.id}'`),
    ];
    expect(stock(late)).toEqual(stock(right));
    // Both on-delivery breweries bill two returnable and three one-way kegs in all. At ship, the voided invoice bills none.
    const total = (f: Fixture) => sql(`select sum(amount_cents) from public.invoice_lines where brewery_id = '${f.brewery.id}'`);
    if (timing === "on_delivery") expect(total(late)).toEqual(total(right));
    expect(billed({ shipmentId })).toEqual(["sku|Returnable|2.00|9000|18000|Returnable", "keg_deposit|Returnable|2.00|3000|6000|Fleet deposit"]);
  });

  it("bills once for a repeated request and for two Admins at the same time", async () => {
    const f = await setup();
    const stop = await deliver(f, "on_delivery", { returnable: 4, oneWay: 3 });
    const requestId = crypto.randomUUID();
    const input = { deliveryId: stop.deliveryId, reason: "Driver tapped the wrong line", lines: [{ orderLineId: stop.returnableLine, qty: 1 }] };
    const send = () => runCommand("correct_refused_delivery", input, f.ctx, { requestId, correlationId: requestId });
    expect(await send()).toEqual(await send());
    expect(await outstanding(f, stop)).toEqual([["One-way", 3], ["Returnable", 3]]);

    const second = await makeStaffCtx(f.brewery.id, "admin");
    const [one, two] = [await staffSession(f.ctx.userId), await staffSession(second.userId)];
    const call = [stop.deliveryId, JSON.stringify([{ order_line_id: stop.oneWayLine, qty: 3 }]), "Both saw it"];
    await one.query("select public.correct_refused_delivery($1,$2::jsonb,$3,$4)", [...call, crypto.randomUUID()]);
    const pid = (await two.query("select pg_backend_pid() pid")).rows[0].pid;
    const waiting = two.query("select public.correct_refused_delivery($1,$2::jsonb,$3,$4)", [...call, crypto.randomUUID()]);
    waiting.catch(() => {});
    await expect.poll(() => sql(`select wait_event_type from pg_stat_activity where pid = ${pid}`)[0], { timeout: 5000 }).toBe("Lock");
    await one.query("commit");
    await expect(waiting).rejects.toThrow(/nothing.*outstanding/i);
    expect(sql(`select count(*) from public.invoices where shipment_id = '${stop.shipmentId}'`)).toEqual(["1"]);
    expect(billed(stop).filter(row => row.startsWith("sku|One-way"))).toEqual([expect.stringContaining("|3.00|")]);
  });
});
