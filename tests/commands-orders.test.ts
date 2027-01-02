// tests/commands-orders.test.ts — registry wiring for order commands: roles, validation, rpc passthrough.
import { describe, it, expect, beforeAll } from "vitest";
import { allowFractionalOrders, orderLineBaseline, admin, closePgSessions, ins, makeBrewery, makeStaffCtx, pgSession, seedCatalog, seedLocation, seedCustomer, priceSku, sql, staffSession } from "./helpers";
import { runCommand } from "../lib/commands/registry";
import "../lib/commands/all";
import { toConfirmOrderViewProps, type ConfirmOrderSnapshot } from "../lib/mgr/confirm-order-view";

let b: { id: string }, adminCtx: Awaited<ReturnType<typeof makeStaffCtx>>, brewerCtx: Awaited<ReturnType<typeof makeStaffCtx>>;
let customerId: string, shipToId: string, whId: string, skuId: string;

beforeAll(async () => {
  b = await makeBrewery();
  allowFractionalOrders(b.id);
  adminCtx = await makeStaffCtx(b.id, "admin");
  brewerCtx = await makeStaffCtx(b.id, "brewer");
  whId = (await seedLocation(b.id)).id;
  const cat = await seedCatalog(b.id);
  skuId = cat.skuId;
  const cust = await seedCustomer(b.id);
  ({ customerId, shipToId } = cust);
  await priceSku(b.id, { saleChannelId: cust.saleChannelId, brandId: cat.brandId, formatId: cat.formatId, cents: 3600 });
});

describe("order commands", () => {
  it("judges the source against submitted, short-picked and in-transit commitments, then physical stock after receipt", async () => {
    const source = await seedLocation(b.id, { name: "Commitment warehouse" });
    const tap = await seedLocation(b.id, { name: "Commitment taproom", uses: ["taproom"] });
    const cat = await seedCatalog(b.id, { product: "Commitment Pale", sku: "Commitment case" });
    await runCommand("record_movement", { skuId: cat.skuId, locationId: source.id, binId: source.binId, qty: 10, type: "opening_balance" }, adminCtx);
    const { order_id: orderId } = await runCommand("create_order", {
      kind: "taproom_transfer", fromLocationId: source.id, toLocationId: tap.id, lines: [{ skuId: cat.skuId, qty: 10 }],
    }, adminCtx) as { order_id: string };
    await runCommand("submit_order", { orderId }, adminCtx);
    const sales = await makeStaffCtx(b.id, "sales");
    const read = async () => {
      const snapshot = await runCommand("get_order", { orderId }, sales) as ConfirmOrderSnapshot;
      return { snapshot, model: toConfirmOrderViewProps({ ...snapshot, locations: [{ id: source.id, name: "Commitment warehouse" }] }) };
    };
    const check = async (physical: number, committed: number) => {
      const { snapshot, model } = await read();
      expect(snapshot.sourceOnHand).toEqual([{ sku_id: cat.skuId, qty: physical }]);
      expect(snapshot.sourceTransferCommitted).toEqual([{ sku_id: cat.skuId, qty: committed }]);
      expect(model.lines[0].warning).toBe("Short at Commitment warehouse");
      expect(model.lines[0].detail).toContain(`${physical - committed} uncommitted at Commitment warehouse`);
      return snapshot;
    };
    const { transferId } = await runCommand("create_stock_transfer", {
      fromLocationId: source.id, toLocationId: tap.id, lines: [{ skuId: cat.skuId, qty: 10, fromBinId: source.binId, toBinId: tap.binId }],
    }, adminCtx) as { transferId: string };
    const submitted = await check(10, 10);
    expect(submitted.atp).toEqual([expect.objectContaining({ sku_id: cat.skuId, qty: 10 })]);
    // The source is fully committed, but the staff member may still confirm after review.
    await runCommand("confirm_order", { orderId, expectedLines: orderLineBaseline(orderId) }, sales);
    expect((await read()).snapshot.order.status).toBe("confirmed");
    const { lines: [line] } = await runCommand("get_stock_transfer", { transferId }, adminCtx) as { lines: { id: string }[] };
    await runCommand("record_stock_transfer_pick", { transferId, picks: [{ lineId: line.id, qty: 6 }] }, adminCtx);
    await check(10, 6);
    const { routeId } = await runCommand("save_route", { deliveryDate: "2026-09-15", stops: [{ stockTransferId: transferId, stopNo: 1 }] }, adminCtx) as { routeId: string };
    await runCommand("depart_route", { routeId }, adminCtx);
    await check(10, 6);
    const { data: stop } = await admin.from("deliveries").select("id").eq("route_id", routeId).single();
    await runCommand("confirm_delivery", { deliveryId: stop!.id, signedBy: "Synthetic receiver" }, adminCtx);
    await runCommand("receive_stock_transfer", { transferId, lines: [{ lineId: line.id, qty: 6 }] }, adminCtx);
    const received = await read();
    expect(received.snapshot.sourceOnHand).toEqual([{ sku_id: cat.skuId, qty: 4 }]);
    expect(received.snapshot.sourceTransferCommitted).toEqual([]);
    expect(received.model.lines[0].warning).toBe("Short at Commitment warehouse");
  });

  it("excludes incoming, other-source and cancelled transfers, and caps over-picks while omitted lines commit zero", async () => {
    const source = await seedLocation(b.id, { name: "Source under review" });
    const other = await seedLocation(b.id, { name: "Separate source" });
    const tap = await seedLocation(b.id, { name: "Destination", uses: ["taproom"] });
    const skus = await Promise.all(["Picked", "Omitted"].map(name => seedCatalog(b.id, { product: name, sku: `${name} case` })));
    for (const location of [source, other]) for (const { skuId } of skus) {
      await runCommand("record_movement", { skuId, locationId: location.id, binId: location.binId, qty: 10, type: "opening_balance" }, adminCtx);
    }
    const { order_id: orderId } = await runCommand("create_order", {
      kind: "taproom_transfer", fromLocationId: source.id, toLocationId: tap.id, lines: skus.map(({ skuId }) => ({ skuId, qty: 10 })),
    }, adminCtx) as { order_id: string };
    await runCommand("submit_order", { orderId }, adminCtx);
    const send = async (from: typeof source, to: typeof tap, qty = 10) => (await runCommand("create_stock_transfer", {
      fromLocationId: from.id, toLocationId: to.id,
      lines: skus.map(({ skuId }) => ({ skuId, qty, fromBinId: from.binId, toBinId: to.binId })),
    }, adminCtx) as { transferId: string }).transferId;
    const read = () => runCommand("get_order", { orderId }, adminCtx) as Promise<ConfirmOrderSnapshot>;
    await send(other, source);
    await send(other, tap);
    expect((await read()).sourceTransferCommitted).toEqual([]);
    expect((await read()).sourceOnHand).toEqual(expect.arrayContaining(skus.map(({ skuId }) => ({ sku_id: skuId, qty: 10 }))));
    const cancelled = await send(source, tap);
    const beforeCancel = toConfirmOrderViewProps({ ...await read(), locations: [{ id: source.id, name: source.name }] });
    expect(beforeCancel.lines.every(line => line.warning === `Short at ${source.name}`)).toBe(true);
    await runCommand("cancel_stock_transfer", { transferId: cancelled, reason: "Duplicate" }, adminCtx);
    const afterCancel = await read();
    expect(afterCancel.sourceTransferCommitted).toEqual([]);
    expect(toConfirmOrderViewProps({ ...afterCancel, locations: [] }).shortageNote).toBeNull();
    const transferId = await send(source, tap, 6);
    const { lines } = await runCommand("get_stock_transfer", { transferId }, adminCtx) as { lines: { id: string; sku_id: string }[] };
    await runCommand("record_stock_transfer_pick", { transferId, picks: [{ lineId: lines.find(l => l.sku_id === skus[0].skuId)!.id, qty: 8 }] }, adminCtx);
    const picked = await read();
    expect(picked.sourceTransferCommitted).toEqual(expect.arrayContaining([
      { sku_id: skus[0].skuId, qty: 6 }, { sku_id: skus[1].skuId, qty: 0 },
    ]));
    const model = toConfirmOrderViewProps({ ...picked, locations: [{ id: source.id, name: "Source under review" }] });
    expect(model.lines.find(l => l.key === picked.lines.find(line => line.sku_id === skus[0].skuId)!.id)?.warning).toBe("Short at Source under review");
    expect(model.lines.find(l => l.key === picked.lines.find(line => line.sku_id === skus[1].skuId)!.id)?.warning).toBeUndefined();
  });

  it("create_order → submit → confirm → get_order shows lines + events", async () => {
    const created = await runCommand("create_order", {
      kind: "wholesale", customerId, shipToId, fromLocationId: whId,
      lines: [{ skuId, qty: 5 }],
    }, adminCtx) as { order_id: string };
    await runCommand("submit_order", { orderId: created.order_id }, adminCtx);
    await runCommand("confirm_order", { orderId: created.order_id }, adminCtx);
    const full = await runCommand("get_order", { orderId: created.order_id }, adminCtx) as
      { order: { status: string }; lines: unknown[]; events: { event: string }[] };
    expect(full.order.status).toBe("confirmed");
    expect(full.lines.length).toBe(1);
    expect(full.events.map(e => e.event)).toEqual(["created", "submitted", "confirmed"]);
  });
  it("draft edits replace headers and lines and preserve, clear or set requested date", async () => {
    const created = await runCommand("create_order", {
      kind: "wholesale", customerId, shipToId, fromLocationId: whId,
      requestedShipDate: "2026-10-12", note: "Keep this note", lines: [{ skuId, qty: 5 }],
    }, adminCtx) as { order_id: string };
    const secondShipTo = await runCommand("upsert_ship_to", { customerId, label: "Second dock", city: "Columbus", state: "OH", address1: "42 River St", zip: "43215" }, adminCtx) as { id: string };
    const orderId = created.order_id;
    const edit = { orderId, shipToId: secondShipTo.id, poNumber: "PO-edited", lines: [{ skuId, qty: 2.5 }] };
    await runCommand("update_draft_order", edit, adminCtx);
    const read = () => runCommand("get_order", { orderId }, adminCtx) as Promise<{ order: { status: string; ship_to_id: string; po_number: string; requested_ship_date: string | null; note: string }; lines: { qty_ordered: number; unit_price_cents: number }[] }>;
    const saved = await read();
    expect(saved.order).toMatchObject({ status: "draft", ship_to_id: secondShipTo.id, po_number: "PO-edited", requested_ship_date: "2026-10-12", note: "Keep this note" });
    expect(saved.lines).toHaveLength(1);
    expect(Number(saved.lines[0].qty_ordered)).toBe(2.5);
    expect(saved.lines[0].unit_price_cents).toBe(3600);
    await runCommand("update_draft_order", { ...edit, requestedShipDate: null, poNumber: "" }, adminCtx);
    expect((await read()).order).toMatchObject({ requested_ship_date: null, po_number: "" });
    await runCommand("update_draft_order", { ...edit, requestedShipDate: "2026-10-19" }, adminCtx);
    expect((await read()).order.requested_ship_date).toBe("2026-10-19");
    await runCommand("submit_order", { orderId }, adminCtx);
    await expect(runCommand("update_draft_order", edit, adminCtx)).rejects.toThrow(/order is/);
    await runCommand("confirm_order", { orderId }, adminCtx);
    await expect(runCommand("update_draft_order", edit, adminCtx)).rejects.toThrow(/order is/);
  });
  it("brewer role cannot create orders", async () => {
    await expect(runCommand("create_order", {
      kind: "wholesale", customerId, shipToId, fromLocationId: whId, lines: [{ skuId, qty: 1 }],
    }, brewerCtx)).rejects.toThrow(/permission denied/);
  });
  it("rejects empty lines", async () => {
    await expect(runCommand("create_order", {
      kind: "wholesale", customerId, shipToId, fromLocationId: whId, lines: [],
    }, adminCtx)).rejects.toMatchObject({ code: "invalid_input" });
  });
  it("rejects blank cancellation reasons through commands and direct RPC without changing the draft", async () => {
    const created = await runCommand("create_order", {
      kind: "wholesale", customerId, shipToId, fromLocationId: whId, lines: [{ skuId, qty: 1 }],
    }, adminCtx) as { order_id: string };
    for (const reason of ["", "   ", "\t\r\n", "\u00a0\u2003"]) {
      await expect(runCommand("cancel_order", { orderId: created.order_id, reason }, adminCtx)).rejects.toMatchObject({ code: "invalid_input" });
      const result = await adminCtx.db.rpc("cancel_order", { p_order: created.order_id, p_reason: reason, p_request_id: crypto.randomUUID() });
      expect(result.error?.code).toBe("22023");
    }
    const unchanged = await runCommand("get_order", { orderId: created.order_id }, adminCtx) as { order: { status: string }; events: { event: string }[] };
    expect(unchanged.order.status).toBe("draft");
    expect(unchanged.events.map(event => event.event)).toEqual(["created"]);
  });

  it("trims a new cancellation reason and preserves the raw request identity on replay", async () => {
    const created = await runCommand("create_order", {
      kind: "wholesale", customerId, shipToId, fromLocationId: whId, lines: [{ skuId, qty: 1 }],
    }, adminCtx) as { order_id: string };
    const input = { orderId: created.order_id, reason: " \tCustomer changed plans\n " };
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const first = await runCommand("cancel_order", input, adminCtx, execution);
    expect(await runCommand("cancel_order", input, adminCtx, execution)).toEqual(first);
    await expect(runCommand("cancel_order", { ...input, reason: input.reason.trim() }, adminCtx, execution)).rejects.toThrow();
    const saved = await runCommand("get_order", { orderId: created.order_id }, adminCtx) as { order: { status: string }; events: { event: string; payload: { reason?: string } }[] };
    expect(saved.order.status).toBe("cancelled");
    expect(saved.events.filter(event => event.event === "cancelled")).toEqual([expect.objectContaining({ payload: { reason: "Customer changed plans" } })]);
  });

  it.each(["   ", " \tHistorical reason\n "])("replays historical raw cancellation reason %j before new-write validation", async reason => {
    const created = await runCommand("create_order", {
      kind: "wholesale", customerId, shipToId, fromLocationId: whId, lines: [{ skuId, qty: 1 }],
    }, adminCtx) as { order_id: string };
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const payload = JSON.stringify({ order: created.order_id, reason }).replaceAll("'", "''");
    const result = { order_id: created.order_id };
    sql(`
      select private.claim_command_request_for('${adminCtx.userId}', '${b.id}', 'cancel_order', '${execution.requestId}', '${payload}'::jsonb);
      update public.orders set status = 'cancelled' where id = '${created.order_id}';
      select private.complete_command_request_for('${adminCtx.userId}', '${execution.requestId}', '${JSON.stringify(result)}'::jsonb);
    `, true);
    expect(await runCommand("cancel_order", { orderId: created.order_id, reason }, adminCtx, execution)).toEqual(result);
  });

  it("rejects a quantity with a third decimal, which the line would round", async () => {
    const lines = [{ skuId, qty: 1.999 }];
    await expect(runCommand("create_order", { kind: "wholesale", customerId, shipToId, fromLocationId: whId, lines }, adminCtx)).rejects.toMatchObject({ code: "invalid_input" });
    const orderId = crypto.randomUUID(), lineId = crypto.randomUUID();
    await expect(runCommand("record_pick", { orderId, picks: [{ lineId, qty: 1.999 }] }, adminCtx)).rejects.toMatchObject({ code: "invalid_input" });
    await expect(runCommand("resolve_short_pick", { orderId, lineId, qtyPicked: 1.999, reason: "short", resolution: "adjust_down" }, adminCtx)).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("get_order gives each line its barrels per unit, and names a SKU only the history mentions", async () => {
    const other = await seedCatalog(b.id, { product: "Removed", sku: "Removed case", bblPerUnit: 0.0645 });
    await priceSku(b.id, { saleChannelId: sql(`select sale_channel_id from public.customers where id='${customerId}'`)[0], brandId: other.brandId, formatId: other.formatId, cents: 3600 });
    const { order_id: orderId } = await runCommand("create_order", {
      kind: "wholesale", customerId, shipToId, fromLocationId: whId, lines: [{ skuId, qty: 5 }, { skuId: other.skuId, qty: 3 }],
    }, adminCtx) as { order_id: string };
    await runCommand("submit_order", { orderId }, adminCtx);
    await runCommand("confirm_order", { orderId }, adminCtx);
    const read = () => runCommand("get_order", { orderId }, adminCtx) as Promise<{ lines: { id: string; sku_id: string; qty_ordered: number; bbl_per_unit: number }[]; eventSkus: { id: string; brands: { name: string } }[] }>;
    const before = await read();
    expect(before.lines.map(line => Number(line.bbl_per_unit))).toEqual([0.0645, 0.0645]);
    expect(before.eventSkus).toEqual([]);
    await runCommand("adjust_order_lines", {
      orderId, expectedLines: Object.fromEntries(before.lines.map(line => [line.id, Number(line.qty_ordered)])),
      lines: [{ skuId, qty: 5 }], reasonCode: "customer_request",
    }, adminCtx);
    expect((await read()).eventSkus).toEqual([expect.objectContaining({ id: other.skuId, brands: expect.objectContaining({ name: "Removed" }) })]);
  });

  it("list_orders filters by status", async () => {
    const { rows } = await runCommand("list_orders", { status: "confirmed" }, adminCtx) as { rows: { status: string }[] };
    expect(rows.every(r => r.status === "confirmed")).toBe(true);
  });
});

describe("adjustment reasons", () => {
  async function orderAt(status: "submitted" | "confirmed" | "picked") {
    const { order_id: orderId } = await runCommand("create_order", {
      kind: "wholesale", customerId, shipToId, fromLocationId: whId, lines: [{ skuId, qty: 5 }],
    }, adminCtx) as { order_id: string };
    await runCommand("submit_order", { orderId }, adminCtx);
    if (status !== "submitted") await runCommand("confirm_order", { orderId }, adminCtx);
    if (status === "picked") {
      const lineId = sql(`select id from public.order_lines where order_id='${orderId}'`)[0];
      await runCommand("record_pick", { orderId, picks: [{ lineId, qty: 5 }] }, adminCtx);
    }
    return orderId;
  }

  function snapshot(orderId: string) {
    return sql(`select jsonb_build_object(
      'order', (select to_jsonb(o) from public.orders o where id='${orderId}'),
      'lines', (select jsonb_agg(to_jsonb(l) order by id) from public.order_lines l where order_id='${orderId}'),
      'allocations', (select jsonb_agg(to_jsonb(a) order by id) from public.allocations a where ref in (select id from public.order_lines where order_id='${orderId}')),
      'events', (select jsonb_agg(to_jsonb(e) order by id) from public.order_events e where order_id='${orderId}'),
      'deposits', (select jsonb_agg(to_jsonb(d) order by id) from public.order_deposit_lines d where order_id='${orderId}')
    )::text`);
  }

  it.each(["submitted", "confirmed", "picked"] as const)("refuses blank reasons atomically on a %s order through commands and RPC", async status => {
    const orderId = await orderAt(status);
    const before = snapshot(orderId);
    for (const reason of ["", "   ", "\t\r\n", "\u00a0\u2003", "\ufeff\u3000"]) {
      const requestId = crypto.randomUUID();
      await expect(runCommand("adjust_order_lines", { orderId, expectedLines: orderLineBaseline(orderId), reason, lines: [{ skuId, qty: 2 }] }, adminCtx, { requestId, correlationId: requestId }))
        .rejects.toMatchObject({ code: "invalid_input" });
      expect(sql(`select count(*) from private.command_requests where request_id='${requestId}'`)).toEqual(["0"]);
      const rpc = await adminCtx.db.rpc("adjust_order_lines", { p_order: orderId, p_expected_lines: orderLineBaseline(orderId), p_lines: [{ sku_id: skuId, qty: 2 }], p_reason: reason, p_request_id: requestId, });
      expect(rpc.error).toMatchObject({ code: "22023", message: "a reason is required" });
      expect(sql(`select count(*) from private.command_requests where request_id='${requestId}'`)).toEqual(["0"]);
      expect(snapshot(orderId)).toEqual(before);
    }
    expect(() => sql(`set local role authenticated; set local request.jwt.claim.sub='${adminCtx.userId}';
      select public.adjust_order_lines('${orderId}', '[{"sku_id":"${skuId}","qty":2}]', null, '${crypto.randomUUID()}', null, '${JSON.stringify(orderLineBaseline(orderId))}')`, true))
      .toThrow(/a reason is required/);
    expect(snapshot(orderId)).toEqual(before);
  });

  it.each(["command", "rpc"] as const)("stores trimmed valid reasons through %s and replays the original payload", async path => {
    // Free text is the pre-order path; after confirm a change also needs a code.
    const orderId = await orderAt("submitted");
    const reason = " \t\u00a0Customer cut\u2003\n ";
    const requestId = crypto.randomUUID();
    const input = { orderId, expectedLines: orderLineBaseline(orderId), reason, lines: [{ skuId, qty: 2 }] };
    const invoke = () => path === "command"
      ? runCommand("adjust_order_lines", input, adminCtx, { requestId, correlationId: requestId })
      : adminCtx.db.rpc("adjust_order_lines", { p_order: orderId, p_expected_lines: input.expectedLines, p_lines: [{ sku_id: skuId, qty: 2 }], p_reason: reason, p_request_id: requestId }).then(result => { expect(result.error).toBeNull(); return result.data; });
    const saved = await invoke();
    expect(await invoke()).toEqual(saved);
    expect(sql(`select payload->>'reason' from public.order_events where order_id='${orderId}' and event='lines_adjusted'`)).toEqual(["Customer cut"]);
    expect(sql(`select qty_ordered from public.order_lines where order_id='${orderId}'`)).toEqual(["2.00"]);
    await expect(runCommand("adjust_order_lines", { ...input, reason: "Customer cut" }, adminCtx, { requestId, correlationId: requestId })).rejects.toMatchObject({ code: "conflict" });
  });

  it.each(["   ", " \tOriginal reason\n "])("replays historical raw reason %j before new-write validation", async reason => {
    const orderId = await orderAt("submitted");
    const requestId = crypto.randomUUID();
    const payload = { order: orderId, lines: [{ sku_id: skuId, qty: 2 }], reason };
    const result = { order_id: orderId, warnings: [], historical: true };
    sql(`insert into private.command_requests(actor_id,brewery_id,request_id,command_name,payload_hash,result)
      values('${adminCtx.userId}','${b.id}','${requestId}','adjust_order_lines',
        extensions.digest('${JSON.stringify(payload)}'::jsonb::text,'sha256'),'${JSON.stringify(result)}'::jsonb)`);
    const before = snapshot(orderId);
    expect(await runCommand("adjust_order_lines", { orderId, reason, lines: [{ skuId, qty: 2 }] }, adminCtx, { requestId, correlationId: requestId })).toEqual(result);
    const rpc = await adminCtx.db.rpc("adjust_order_lines", { p_order: orderId, p_lines: payload.lines, p_reason: reason, p_request_id: requestId });
    expect(rpc.error).toBeNull();
    expect(rpc.data).toEqual(result);
    expect(snapshot(orderId)).toEqual(before);
  });

  // Phase C: a change after confirm names one fixed reason code; a pre-order keeps free text.
  it.each(["confirmed", "picked"] as const)("refuses a %s change without a reason code, atomically", async status => {
    const orderId = await orderAt(status);
    const before = snapshot(orderId);
    await expect(runCommand("adjust_order_lines", { orderId, expectedLines: orderLineBaseline(orderId), reason: "Customer cut", lines: [{ skuId, qty: 2 }] }, adminCtx))
      .rejects.toMatchObject({ code: "bad_request", message: expect.stringMatching(/reason code is required/) });
    expect(snapshot(orderId)).toEqual(before);
  });

  it("stores the code and an optional note after confirm; other needs a note", async () => {
    const orderId = await orderAt("confirmed");
    await expect(runCommand("adjust_order_lines", { orderId, expectedLines: orderLineBaseline(orderId), reasonCode: "other", reason: "  ", lines: [{ skuId, qty: 2 }] }, adminCtx))
      .rejects.toMatchObject({ code: "bad_request", message: expect.stringMatching(/note is required/) });
    await expect(runCommand("adjust_order_lines", { orderId, expectedLines: orderLineBaseline(orderId), reasonCode: "lost", lines: [{ skuId, qty: 2 }] }, adminCtx))
      .rejects.toMatchObject({ code: "invalid_input" });
    await runCommand("adjust_order_lines", { orderId, expectedLines: orderLineBaseline(orderId), reasonCode: "damaged", lines: [{ skuId, qty: 4 }] }, adminCtx);
    await runCommand("adjust_order_lines", { orderId, expectedLines: orderLineBaseline(orderId), reasonCode: "other", reason: " Forklift ", lines: [{ skuId, qty: 3 }] }, adminCtx);
    expect(sql(`select payload->>'reason_code' || ':' || coalesce(payload->>'reason', '-') from public.order_events
      where order_id='${orderId}' and event='lines_adjusted' order by created_at`)).toEqual(["damaged:-", "other:Forklift"]);
  });

  it("refuses a reason code on a submitted (pre-order) change", async () => {
    const orderId = await orderAt("submitted");
    await expect(runCommand("adjust_order_lines", { orderId, expectedLines: orderLineBaseline(orderId), reasonCode: "short", reason: "Low stock", lines: [{ skuId, qty: 2 }] }, adminCtx))
      .rejects.toMatchObject({ code: "bad_request", message: expect.stringMatching(/only after confirm/) });
    await runCommand("adjust_order_lines", { orderId, expectedLines: orderLineBaseline(orderId), reason: "Low stock", lines: [{ skuId, qty: 2 }] }, adminCtx);
  });

  it("needs a reason or a reason code before any write, naming the reason field", async () => {
    const orderId = await orderAt("submitted");
    const requestId = crypto.randomUUID();
    await expect(runCommand("adjust_order_lines", { orderId, expectedLines: orderLineBaseline(orderId), lines: [{ skuId, qty: 2 }] }, adminCtx, { requestId, correlationId: requestId }))
      .rejects.toMatchObject({ code: "invalid_input", issues: [expect.objectContaining({ path: ["reason"] })] });
    expect(sql(`select count(*) from private.command_requests where request_id='${requestId}'`)).toEqual(["0"]);
  });

  it("refuses the same SKU twice in one adjustment, through the command and the RPC, before any write", async () => {
    const orderId = await orderAt("confirmed");
    const before = snapshot(orderId);
    await expect(runCommand("adjust_order_lines", { orderId, expectedLines: orderLineBaseline(orderId), reasonCode: "short", lines: [{ skuId, qty: 2 }, { skuId, qty: 1 }] }, adminCtx))
      .rejects.toMatchObject({ code: "invalid_input" });
    const rpc = await adminCtx.db.rpc("adjust_order_lines", {
      p_order: orderId, p_expected_lines: orderLineBaseline(orderId), p_lines: [{ sku_id: skuId, qty: 2 }, { sku_id: skuId, qty: 1 }], p_reason: null, p_reason_code: "short", p_request_id: crypto.randomUUID(),
    } as never);
    expect(rpc.error?.message).toMatch(/same SKU twice/);
    expect(snapshot(orderId)).toEqual(before);
  });

  it("refuses the same SKU id in two letter cases, through the command and the RPC, before any write", async () => {
    const orderId = await orderAt("confirmed");
    const before = snapshot(orderId);
    const upper = skuId.toUpperCase();
    await expect(runCommand("adjust_order_lines", { orderId, expectedLines: orderLineBaseline(orderId), reasonCode: "short", lines: [{ skuId, qty: 2 }, { skuId: upper, qty: 1 }] }, adminCtx))
      .rejects.toMatchObject({ code: "invalid_input" });
    const rpc = await adminCtx.db.rpc("adjust_order_lines", {
      p_order: orderId, p_expected_lines: orderLineBaseline(orderId), p_lines: [{ sku_id: skuId, qty: 2 }, { sku_id: upper, qty: 1 }], p_reason: null, p_reason_code: "short", p_request_id: crypto.randomUUID(),
    } as never);
    expect(rpc.error?.message).toMatch(/same SKU twice/);
    expect(snapshot(orderId)).toEqual(before);
  });

  it("words a change in stored quantities, so a three-place quantity reads as its two-place line", async () => {
    const orderId = await orderAt("confirmed");
    // The command refuses a third decimal; events written before it did still hold one, as this direct RPC writes.
    const adjust = () => adminCtx.db.rpc("adjust_order_lines", {
      p_order: orderId, p_expected_lines: orderLineBaseline(orderId), p_lines: [{ sku_id: skuId, qty: 2.555 }], p_reason_code: "damaged", p_reason: null, p_request_id: crypto.randomUUID(),
    });
    expect((await adjust()).error).toBeNull();
    // Re-sending the same 2.555 changes nothing, so it is not listed as a -0.005 change.
    expect((await adjust()).error).toBeNull();
    const { rows } = await runCommand("list_order_changes", {}, adminCtx) as { rows: { order_id: string; changes: { delta: number }[] }[] };
    expect(rows.filter(r => r.order_id === orderId).map(r => r.changes.map(c => c.delta))).toEqual([[], [-2.44]]);
  });

  it("replays a historical code-less change on a confirmed order unchanged", async () => {
    const orderId = await orderAt("confirmed");
    const requestId = crypto.randomUUID();
    const payload = { order: orderId, lines: [{ sku_id: skuId, qty: 2 }], reason: "buyer call" };
    const result = { order_id: orderId, warnings: [], historical: true };
    sql(`insert into private.command_requests(actor_id,brewery_id,request_id,command_name,payload_hash,result)
      values('${adminCtx.userId}','${b.id}','${requestId}','adjust_order_lines',
        extensions.digest('${JSON.stringify(payload)}'::jsonb::text,'sha256'),'${JSON.stringify(result)}'::jsonb)`);
    const before = snapshot(orderId);
    expect(await runCommand("adjust_order_lines", { orderId, reason: "buyer call", lines: [{ skuId, qty: 2 }] }, adminCtx, { requestId, correlationId: requestId })).toEqual(result);
    expect(snapshot(orderId)).toEqual(before);
  });
});

it("names the destination taproom on the order, the Orders list and the pick sheet", async () => {
  const tap = await seedLocation(b.id, { name: "Tap destination", uses: ["taproom"] });
  const { order_id: orderId } = await runCommand("create_replenishment_order", { fromLocationId: whId, toLocationId: tap.id, lines: [{ skuId, qty: 1 }] }, adminCtx) as { order_id: string };
  type Named = { id: string; to_location: { name: string } | null };
  const { order } = await runCommand("get_order", { orderId }, adminCtx) as { order: Named };
  const { rows } = await runCommand("list_orders", { limit: 200 }, adminCtx) as { rows: Named[] };
  const sheet = await runCommand("daily_pick_sheet", {}, adminCtx) as Named[];
  for (const named of [order, ...[rows, sheet].map(list => list.find(row => row.id === orderId))]) expect(named?.to_location).toEqual({ name: "Tap destination" });
});

describe("taproom pars", () => {
  let taproomCtx: typeof adminCtx;
  beforeAll(async () => { taproomCtx = await makeStaffCtx(b.id, "taproom"); });

  /** Replenishment's rows. Taproom cannot read orders or transfers, so taproom_on_order adds them up for its Beer page: both must give one figure (#2525). */
  async function suggestionsSeenByBoth(locationId: string) {
    const rows = await runCommand("replenishment_suggestions", { locationId }, adminCtx) as { skuId: string; sku: string; par: number; onOrder: number; suggested: number }[];
    const { taproomStock } = await runCommand("get_beer_overview", {}, taproomCtx) as { taproomStock: { skuId: string; locationId: string; onOrder: number }[] };
    for (const { skuId, onOrder } of rows) {
      expect(taproomStock.find(beer => beer.skuId === skuId && beer.locationId === locationId)?.onOrder, "on the way for Taproom").toBe(onOrder);
    }
    return rows;
  }

  it("refuses stale par changes and creation but replays a completed save without restoring it (#2931)", async () => {
    const tap = await seedLocation(b.id, { name: "Cove", uses: ["taproom"] });
    const { skuId } = await seedCatalog(b.id, { product: "Cove", sku: "Cove case" });
    const input = { locationId: tap.id, skuId, parQty: 2 };
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const original = await runCommand("set_taproom_par", input, adminCtx, execution);
    await runCommand("set_taproom_par", { ...input, parQty: 3 }, adminCtx);
    await runCommand("update_sku", { skuId, active: false }, adminCtx);
    expect(await runCommand("set_taproom_par", input, adminCtx, execution)).toEqual(original);
    for (const parQty of [0, 5]) {
      await expect(runCommand("set_taproom_par", { ...input, parQty }, adminCtx)).rejects.toThrow(/switched off.*refresh/i);
    }
    const other = await seedLocation(b.id, { name: "Bay", uses: ["taproom"] });
    await expect(runCommand("set_taproom_par", { ...input, locationId: other.id }, adminCtx)).rejects.toThrow(/switched off.*refresh/i);
    await runCommand("update_sku", { skuId, active: true }, adminCtx);
    expect(await runCommand("replenishment_suggestions", { locationId: tap.id }, adminCtx)).toMatchObject([{ skuId, par: 3 }]);
    expect(await runCommand("replenishment_suggestions", { locationId: other.id }, adminCtx)).toEqual([]);
  });

  it.each(["save", "switch"] as const)("serializes concurrent par and package changes with %s first (#2931)", async first => {
    const tap = await seedLocation(b.id, { name: `Race ${first}`, uses: ["taproom"] });
    const { skuId } = await seedCatalog(b.id, { product: `Race ${first}`, sku: `Race ${first} case` });
    await runCommand("set_taproom_par", { locationId: tap.id, skuId, parQty: 3 }, adminCtx);
    const save = { text: "select set_taproom_par($1,$2,$3,5,$4)", values: [b.id, tap.id, skuId, crypto.randomUUID()] };
    const retire = { text: "select update_sku($1,$2,false,null,$3,p_keep_upc => true)", values: [b.id, skuId, crypto.randomUUID()] };
    try {
      const winner = await staffSession(adminCtx.userId);
      const waiter = await staffSession(adminCtx.userId);
      const observer = await pgSession();
      await winner.query(first === "save" ? save : retire);
      const pid = (await waiter.query("select pg_backend_pid() as pid")).rows[0].pid;
      const pending = waiter.query(first === "save" ? retire : save).then(() => null, (error: Error) => error);
      await expect.poll(async () => (await observer.query("select cardinality(pg_blocking_pids($1)) > 0 as blocked", [pid])).rows[0].blocked).toBe(true);
      await winner.query("commit");
      const error = await pending;
      if (first === "save") expect(error).toBeNull();
      else expect(error?.message).toMatch(/switched off/i);
      await waiter.query(error ? "rollback" : "commit");
    } finally {
      await closePgSessions();
    }
    await runCommand("update_sku", { skuId, active: true }, adminCtx);
    expect(await runCommand("replenishment_suggestions", { locationId: tap.id }, adminCtx)).toMatchObject([{ skuId, par: first === "save" ? 5 : 3 }]);
  });

  it("par 0 removes the replenishment target (#472)", async () => {
    const tap = await seedLocation(b.id, { name: "Tap par", uses: ["taproom"] });
    await runCommand("set_taproom_par", { locationId: tap.id, skuId, parQty: 4 }, adminCtx);
    const before = await runCommand("replenishment_suggestions", { locationId: tap.id }, adminCtx) as { skuId: string; par: number }[];
    expect(before.map(s => [s.skuId, s.par])).toEqual([[skuId, 4]]);
    await runCommand("set_taproom_par", { locationId: tap.id, skuId, parQty: 0 }, adminCtx);
    expect(await runCommand("replenishment_suggestions", { locationId: tap.id }, adminCtx)).toEqual([]);
  });

  it("says what the other locations hold of each par beer, and what is still available (#2792)", async () => {
    const tap = await seedLocation(b.id, { name: "Tap sources", uses: ["taproom"] });
    const main = await seedLocation(b.id, { name: "Source warehouse" });
    const shed = await seedLocation(b.id, { name: "Source shed", uses: ["storage"] });
    const { skuId: beer } = await seedCatalog(b.id, { product: "Sourced beer" });
    const { skuId: none } = await seedCatalog(b.id, { product: "Unbrewed beer" });
    for (const [at, qty] of [[main, 9], [shed, 2], [tap, 1]] as const) await ins("inventory_movements", {
      brewery_id: b.id, sku_id: beer, location_id: at.id, bin_id: at.binId, qty, type: "opening_balance", created_by: adminCtx.userId });
    for (const sku of [beer, none]) await runCommand("set_taproom_par", { locationId: tap.id, skuId: sku, parQty: 4 }, adminCtx);
    await runCommand("create_replenishment_order", { fromLocationId: main.id, toLocationId: tap.id, lines: [{ skuId: beer, qty: 5 }] }, adminCtx);
    const rows = await runCommand("replenishment_suggestions", { locationId: tap.id }, adminCtx) as { skuId: string; onHand: number; available: number; elsewhere: { locationId: string; qty: number }[] }[];
    const row = rows.find(r => r.skuId === beer)!;
    expect(row).toMatchObject({ onHand: 1, available: 7 });
    expect(row.elsewhere.toSorted((x, y) => y.qty - x.qty)).toEqual([{ locationId: main.id, qty: 9 }, { locationId: shed.id, qty: 2 }]);
    expect(rows.find(r => r.skuId === none)).toMatchObject({ onHand: 0, available: 0, elsewhere: [] });
  });

  it("does not suggest a switched-off package, and suggests it again with the same par when it is switched on (#2878)", async () => {
    const tap = await seedLocation(b.id, { name: "Pier taproom", uses: ["taproom"] });
    const kept = await seedCatalog(b.id, { product: "Pier Lager", sku: "Pier case" });
    const retired = await seedCatalog(b.id, { product: "Pier Stout", sku: "Pier stout case" });
    for (const { skuId } of [kept, retired]) await runCommand("set_taproom_par", { locationId: tap.id, skuId, parQty: 3 }, adminCtx);
    await runCommand("create_replenishment_order", { fromLocationId: whId, toLocationId: tap.id, lines: [{ skuId: retired.skuId, qty: 1 }] }, adminCtx);
    const suggestions = async () => {
      const rows = await suggestionsSeenByBoth(tap.id);
      return Object.fromEntries(rows.map(({ sku, par, onOrder, suggested }) => [sku, { par, onOrder, suggested }]));
    };
    const keptRow = { "Pier case": { par: 3, onOrder: 0, suggested: 3 } };
    const bothRows = { ...keptRow, "Pier stout case": { par: 3, onOrder: 1, suggested: 2 } };
    expect(await suggestions()).toEqual(bothRows);
    // The stout still on its way does not keep its row. Beer still shows it coming to Taproom, without a par (#2525).
    await runCommand("update_sku", { skuId: retired.skuId, active: false }, adminCtx);
    expect(await suggestions()).toEqual(keptRow);
    const { taproomStock } = await runCommand("get_beer_overview", {}, taproomCtx) as { taproomStock: { skuId: string; locationId: string; par: number | null; onOrder: number }[] };
    expect(taproomStock.find(beer => beer.skuId === retired.skuId && beer.locationId === tap.id)).toMatchObject({ par: null, onOrder: 1 });
    await runCommand("update_sku", { skuId: retired.skuId, active: true }, adminCtx);
    expect(await suggestions()).toEqual(bothRows);
  });

  it("tracks an incoming stock transfer alongside orders until cancellation or receipt", async () => {
    const source = await seedLocation(b.id, { name: "Dispatch" });
    const tap = await seedLocation(b.id, { name: "Dock taproom", uses: ["taproom"] });
    const other = await seedLocation(b.id, { name: "Annex taproom", uses: ["taproom"] });
    const sales = await makeStaffCtx(b.id, "sales");
    const { skuId } = await seedCatalog(b.id, { product: "Dock Lager", sku: "Dock case" });
    await runCommand("record_movement", { skuId, locationId: source.id, binId: source.binId, qty: 20, type: "opening_balance" }, adminCtx);
    await runCommand("set_taproom_par", { locationId: tap.id, skuId, parQty: 10 }, adminCtx);
    await runCommand("create_replenishment_order", { fromLocationId: source.id, toLocationId: tap.id, lines: [{ skuId, qty: 1 }] }, adminCtx);
    const transfer = async (to: typeof tap) => (await runCommand("create_stock_transfer", {
      fromLocationId: source.id, toLocationId: to.id, lines: [{ skuId, qty: 6, fromBinId: source.binId, toBinId: to.binId }],
    }, adminCtx) as { transferId: string }).transferId;
    const check = async (onHand: number, onOrder: number, suggested: number) => {
      expect(await runCommand("replenishment_suggestions", { locationId: tap.id }, sales)).toMatchObject([{ onHand, onOrder, suggested }]);
    };
    await transfer(other);
    await check(0, 1, 9);
    const cancelled = await transfer(tap);
    await check(0, 7, 3);
    await runCommand("cancel_stock_transfer", { transferId: cancelled, reason: "Duplicate" }, adminCtx);
    await check(0, 1, 9);
    const transferId = await transfer(tap);
    const { lines: [line] } = await runCommand("get_stock_transfer", { transferId }, adminCtx) as { lines: { id: string }[] };
    await runCommand("record_stock_transfer_pick", { transferId, picks: [{ lineId: line.id, qty: 4 }] }, adminCtx);
    await check(0, 5, 5);
    const { routeId } = await runCommand("save_route", { deliveryDate: "2026-09-15", stops: [{ stockTransferId: transferId, stopNo: 1 }] }, adminCtx) as { routeId: string };
    await runCommand("depart_route", { routeId }, adminCtx);
    await check(0, 5, 5);
    const { data: stop } = await admin.from("deliveries").select("id").eq("route_id", routeId).single();
    await runCommand("confirm_delivery", { deliveryId: stop!.id, signedBy: "Sam" }, adminCtx);
    await runCommand("receive_stock_transfer", { transferId, lines: [{ lineId: line.id, qty: 4 }] }, adminCtx);
    await check(4, 1, 5);
  });

  it("does not offer the source's beer again while a transfer is taking it away (#2792)", async () => {
    const source = await seedLocation(b.id, { name: "Truck source" });
    const tap = await seedLocation(b.id, { name: "Truck taproom", uses: ["taproom"] });
    const other = await seedLocation(b.id, { name: "Truck annex", uses: ["taproom"] });
    const { skuId } = await seedCatalog(b.id, { product: "Truck Lager" });
    await runCommand("record_movement", { skuId, locationId: source.id, binId: source.binId, qty: 9, type: "opening_balance" }, adminCtx);
    await runCommand("set_taproom_par", { locationId: tap.id, skuId, parQty: 10 }, adminCtx);
    const transfer = async (to: typeof tap, qty: number) => {
      const { transferId } = await runCommand("create_stock_transfer", { fromLocationId: source.id, toLocationId: to.id, lines: [{ skuId, qty, fromBinId: source.binId, toBinId: to.binId }] }, adminCtx) as { transferId: string };
      const { lines } = await runCommand("get_stock_transfer", { transferId }, adminCtx) as { lines: { id: string }[] };
      return { transferId, lineId: lines[0].id };
    };
    const check = async (onHand: number, onOrder: number, atSource: number) => {
      const [row] = await runCommand("replenishment_suggestions", { locationId: tap.id }, adminCtx) as { onHand: number; onOrder: number; elsewhere: { locationId: string; qty: number }[] }[];
      expect(row).toMatchObject({ onHand, onOrder });
      expect(row.elsewhere.find(place => place.locationId === source.id)?.qty).toBe(atSource);
    };
    const here = await transfer(tap, 6);
    await check(0, 6, 3);
    // Beer on its way to another taproom is not here, and not at the source either.
    const there = await transfer(other, 2);
    await check(0, 6, 1);
    await runCommand("record_stock_transfer_pick", { transferId: here.transferId, picks: [{ lineId: here.lineId, qty: 4 }] }, adminCtx);
    await check(0, 4, 3);
    await runCommand("cancel_stock_transfer", { transferId: there.transferId, reason: "Duplicate" }, adminCtx);
    await check(0, 4, 5);
    // Receiving takes it out of the source's stock, so it comes off once, not twice.
    await runCommand("receive_stock_transfer", { transferId: here.transferId, lines: [{ lineId: here.lineId, qty: 4 }] }, adminCtx);
    await check(4, 0, 5);
  });

  it("counts only receivable beer when the pick exceeds one request and omits another", async () => {
    const source = await seedLocation(b.id, { name: "Bulk store" });
    const tap = await seedLocation(b.id, { name: "Hill taproom", uses: ["taproom"] });
    const picked = await seedCatalog(b.id, { product: "Hill Lager", sku: "Hill case" });
    const omitted = await seedCatalog(b.id, { product: "Bay Amber", sku: "Bay case" });
    const skus = [picked.skuId, omitted.skuId];
    for (const skuId of skus) {
      await runCommand("record_movement", { skuId, locationId: source.id, binId: source.binId, qty: 20, type: "opening_balance" }, adminCtx);
      await runCommand("set_taproom_par", { locationId: tap.id, skuId, parQty: 10 }, adminCtx);
    }
    const { transferId } = await runCommand("create_stock_transfer", {
      fromLocationId: source.id, toLocationId: tap.id,
      lines: skus.map(skuId => ({ skuId, qty: 6, fromBinId: source.binId, toBinId: tap.binId })),
    }, adminCtx) as { transferId: string };
    const { lines } = await runCommand("get_stock_transfer", { transferId }, adminCtx) as { lines: { id: string; sku_id: string }[] };
    await runCommand("record_stock_transfer_pick", { transferId, picks: [{ lineId: lines.find(line => line.sku_id === picked.skuId)!.id, qty: 8 }] }, adminCtx);
    expect(await runCommand("replenishment_suggestions", { locationId: tap.id }, adminCtx)).toEqual(expect.arrayContaining([
      expect.objectContaining({ skuId: picked.skuId, onOrder: 6, suggested: 4 }),
      expect.objectContaining({ skuId: omitted.skuId, onOrder: 0, suggested: 10 }),
    ]));
  });

  it("does not suggest what open orders already bring to this taproom", async () => {
    const tap = await seedLocation(b.id, { name: "Tap restock", uses: ["taproom"] });
    const other = await seedLocation(b.id, { name: "Other tap", uses: ["taproom"] });
    await runCommand("set_taproom_par", { locationId: tap.id, skuId, parQty: 6 }, adminCtx);
    const suggestion = async () => {
      const [row] = await suggestionsSeenByBoth(tap.id);
      return [row.onOrder, row.suggested];
    };
    const replenish = async (toLocationId: string, qty: number) => (await runCommand("create_replenishment_order",
      { fromLocationId: whId, toLocationId, lines: [{ skuId, qty }] }, adminCtx) as { order_id: string }).order_id;
    await replenish(other.id, 5);
    expect(await suggestion()).toEqual([0, 6]);

    const orderId = await replenish(tap.id, 4);
    expect(await suggestion()).toEqual([4, 2]);
    // A short pick brings only what was picked.
    const { lines } = await runCommand("get_order", { orderId }, adminCtx) as { lines: { id: string }[] };
    await runCommand("record_pick", { orderId, picks: [{ lineId: lines[0].id, qty: 3 }] }, adminCtx);
    expect(await suggestion()).toEqual([3, 3]);
    // Adding another beer reopens the order for picking; the short count still stands until its own line is raised.
    const extra = (await seedCatalog(b.id, { product: "Added beer" })).skuId;
    const adjust = (qty: number) => runCommand("adjust_order_lines", { orderId, expectedLines: orderLineBaseline(orderId), reasonCode: "customer_request", lines: [{ skuId, qty }, { skuId: extra, qty: 1 }] }, adminCtx);
    await adjust(4);
    expect(await suggestion()).toEqual([3, 3]);
    await adjust(5);
    expect(await suggestion()).toEqual([5, 1]);

    const { order_id: draft } = await runCommand("create_order", { kind: "taproom_transfer", fromLocationId: whId, toLocationId: tap.id, lines: [{ skuId, qty: 9 }] }, adminCtx) as { order_id: string };
    expect(await suggestion()).toEqual([5, 1]);
    await runCommand("submit_order", { orderId: draft }, adminCtx);
    expect(await suggestion()).toEqual([14, 0]);
    await runCommand("cancel_order", { orderId: draft, reason: "Not needed" }, adminCtx);
    expect(await suggestion()).toEqual([5, 1]);
  });

  it("shows Taproom the same stock transfers on the way as Replenishment, in every status", async () => {
    const source = await seedLocation(b.id, { name: "Bay store" });
    const tap = await seedLocation(b.id, { name: "Bay taproom", uses: ["taproom"] });
    const other = await seedLocation(b.id, { name: "Cove taproom", uses: ["taproom"] });
    const skus: string[] = [];
    for (const name of ["Bay short", "Bay over", "Bay left out"]) {
      const { skuId } = await seedCatalog(b.id, { product: name, sku: name });
      skus.push(skuId);
      await runCommand("record_movement", { skuId, locationId: source.id, binId: source.binId, qty: 40, type: "opening_balance" }, adminCtx);
      await runCommand("set_taproom_par", { locationId: tap.id, skuId, parQty: 20 }, adminCtx);
    }
    const [short, over] = skus;
    const send = async (to: typeof tap) => (await runCommand("create_stock_transfer", {
      fromLocationId: source.id, toLocationId: to.id, lines: skus.map(skuId => ({ skuId, qty: 6, fromBinId: source.binId, toBinId: to.binId })),
    }, adminCtx) as { transferId: string }).transferId;
    const onOrder = async () => {
      const rows = await suggestionsSeenByBoth(tap.id);
      return skus.map(skuId => rows.find(row => row.skuId === skuId)!.onOrder);
    };
    await runCommand("create_replenishment_order", { fromLocationId: source.id, toLocationId: tap.id, lines: [{ skuId: short, qty: 1 }] }, adminCtx);
    await send(other);
    expect(await onOrder(), "to another taproom").toEqual([1, 0, 0]);

    const transferId = await send(tap);
    expect(await onOrder(), "submitted").toEqual([7, 6, 6]);
    const { lines } = await runCommand("get_stock_transfer", { transferId }, adminCtx) as { lines: { id: string; sku_id: string }[] };
    const lineId = (skuId: string) => lines.find(line => line.sku_id === skuId)!.id;
    await runCommand("record_stock_transfer_pick", { transferId, picks: [{ lineId: lineId(short), qty: 4 }, { lineId: lineId(over), qty: 8 }] }, adminCtx);
    expect(await onOrder(), "picked").toEqual([5, 6, 0]);
    const { routeId } = await runCommand("save_route", { deliveryDate: "2026-09-15", stops: [{ stockTransferId: transferId, stopNo: 1 }] }, adminCtx) as { routeId: string };
    await runCommand("depart_route", { routeId }, adminCtx);
    expect(await onOrder(), "in transit").toEqual([5, 6, 0]);
    const { data: stop } = await admin.from("deliveries").select("id").eq("route_id", routeId).single();
    await runCommand("confirm_delivery", { deliveryId: stop!.id, signedBy: "Sam" }, adminCtx);
    await runCommand("receive_stock_transfer", { transferId, lines: [{ lineId: lineId(short), qty: 4 }, { lineId: lineId(over), qty: 6 }] }, adminCtx);
    expect(await onOrder(), "received").toEqual([1, 0, 0]);

    const cancelled = await send(tap);
    expect(await onOrder(), "submitted again").toEqual([7, 6, 6]);
    await runCommand("cancel_stock_transfer", { transferId: cancelled, reason: "Duplicate" }, adminCtx);
    expect(await onOrder(), "cancelled").toEqual([1, 0, 0]);
  });
});

describe("standing taproom allocations", () => {
  it("concurrent sets for the same (location, sku) leave exactly one open allocation", async () => {
    const tap = await seedLocation(b.id, { name: "Tap race", uses: ["taproom"] });
    await Promise.all([
      runCommand("set_standing_allocation", { locationId: tap.id, skuId, qty: 3 }, adminCtx),
      runCommand("set_standing_allocation", { locationId: tap.id, skuId, qty: 5 }, adminCtx),
    ]);
    const { data: open } = await admin.from("allocations").select("id")
      .eq("source", "taproom_standing").eq("ref", tap.id).eq("sku_id", skuId).eq("status", "open");
    expect(open!.length).toBe(1);
  });

  it("refuses a par or allocation finer than two decimals instead of rounding it, so 0.004 never releases one", async () => {
    const tap = await seedLocation(b.id, { name: "Fine tap", uses: ["taproom"] });
    for (const qty of [0.004, 1.234]) {
      await expect(runCommand("set_taproom_par", { locationId: tap.id, skuId, parQty: qty }, adminCtx)).rejects.toMatchObject({ status: 400, code: "invalid_input" });
      await expect(runCommand("set_standing_allocation", { locationId: tap.id, skuId, qty }, adminCtx)).rejects.toMatchObject({ status: 400, code: "invalid_input" });
    }
  });

  it("set creates an open allocation, shows in list, and reduces ATP; qty 0 releases it", async () => {
    const tap = await seedLocation(b.id, { name: "Tap", uses: ["taproom"] });
    const tapId = tap.id;
    await ins("inventory_movements", {
      brewery_id: b.id, sku_id: skuId, location_id: tapId, bin_id: tap.binId, qty: 20, type: "opening_balance", created_by: adminCtx.userId,
    });
    const atpBefore = await runCommand("get_atp", { skuId }, adminCtx) as { sku_id: string; qty: number }[];
    const before = atpBefore.find(r => r.sku_id === skuId)!.qty;

    const set = await runCommand("set_standing_allocation", { locationId: tapId, skuId, qty: 6 }, adminCtx) as { allocation_id: string; status: string };
    expect(set.status).toBe("open");

    const list = await runCommand("list_standing_allocations", { locationId: tapId }, adminCtx) as { id: string; sku_id: string; qty: number }[];
    expect(list.some(a => a.id === set.allocation_id && a.sku_id === skuId && Number(a.qty) === 6)).toBe(true);

    const atpAfter = await runCommand("get_atp", { skuId }, adminCtx) as { sku_id: string; qty: number }[];
    const after = atpAfter.find(r => r.sku_id === skuId)!.qty;
    expect(Number(after)).toBe(Number(before) - 6);

    // Setting again updates the same row rather than creating a second one.
    const setAgain = await runCommand("set_standing_allocation", { locationId: tapId, skuId, qty: 9 }, adminCtx) as { allocation_id: string; status: string };
    expect(setAgain.allocation_id).toBe(set.allocation_id);
    const listAgain = await runCommand("list_standing_allocations", { locationId: tapId }, adminCtx) as { id: string; qty: number }[];
    expect(listAgain.length).toBe(1);
    expect(Number(listAgain[0].qty)).toBe(9);

    const released = await runCommand("set_standing_allocation", { locationId: tapId, skuId, qty: 0 }, adminCtx) as { status: string };
    expect(released.status).toBe("released");
    const listAfterRelease = await runCommand("list_standing_allocations", { locationId: tapId }, adminCtx) as unknown[];
    expect(listAfterRelease.length).toBe(0);
  });

  it("keeps a standing hold visible after switch-off and allows release and a deliberate new hold (#2926)", async () => {
    const tap = await seedLocation(b.id, { name: "Jetty", uses: ["taproom"] });
    const { skuId } = await seedCatalog(b.id, { product: "Jetty", sku: "Jetty case" });
    const input = { locationId: tap.id, skuId, qty: 2 };
    const list = () => runCommand("list_standing_allocations", { locationId: tap.id }, adminCtx);
    const hold = await runCommand("set_standing_allocation", input, adminCtx) as { allocation_id: string };
    await runCommand("update_sku", { skuId, active: false }, adminCtx);
    expect(await list()).toMatchObject([{ id: hold.allocation_id, qty: 2 }]);
    await runCommand("release_allocation", { allocationId: hold.allocation_id }, adminCtx);
    expect(await list()).toEqual([]);
    expect(await runCommand("set_standing_allocation", input, adminCtx)).toMatchObject({ status: "open", warnings: [{ sku_id: skuId, atp: -2 }] });
    expect(await list()).toMatchObject([{ sku_id: skuId, qty: 2 }]);
  });

  it("brewer role cannot set standing allocations", async () => {
    const tap = await seedLocation(b.id, { name: "Tap2", uses: ["taproom"] });
    await expect(runCommand("set_standing_allocation", { locationId: tap.id, skuId, qty: 1 }, brewerCtx)).rejects.toThrow(/permission denied/);
  });

  it("get_order names its shipment's invoice and get_invoice names its order (#1517)", async () => {
    const buyer = await seedCustomer(b.id, { name: "Invoice link buyer" });
    const order = await ins("orders", { brewery_id: b.id, kind: "wholesale", customer_id: buyer.customerId, ship_to_id: buyer.shipToId, sale_channel_id: buyer.saleChannelId, from_location_id: whId, created_by: adminCtx.userId });
    const shipment = await ins("shipments", { brewery_id: b.id, order_id: order.id, created_by: adminCtx.userId });
    const invoice = await ins<{ id: string; invoice_no: number }>("invoices", { brewery_id: b.id, customer_id: buyer.customerId, kind: "invoice", shipment_id: shipment.id, issued_on: "2026-09-02" });
    const read = await runCommand("get_order", { orderId: order.id }, adminCtx) as { order: { order_no: number }; shipment: { invoices: { id: string; invoice_no: number }[] } };
    // A shipment has at most one invoice (invoices.shipment_id is unique); PostgREST still embeds a list.
    expect(read.shipment.invoices).toEqual([{ id: invoice.id, invoice_no: invoice.invoice_no }]);
    const bill = await runCommand("get_invoice", { invoiceId: invoice.id }, adminCtx) as { invoice: { shipments: { orders: { id: string; order_no: number } | null } | null } };
    expect(bill.invoice.shipments?.orders).toEqual({ id: order.id, order_no: read.order.order_no });
  });
});

describe("kegs on tap", () => {
  const available = async (sku: string) => Number((await runCommand("get_atp", { skuId: sku }, adminCtx) as { qty: number }[])[0]?.qty ?? 0);
  const receive = (sku: string, at: { id: string; binId: string }, qty: number) => ins("inventory_movements", {
    brewery_id: b.id, sku_id: sku, location_id: at.id, bin_id: at.binId, qty, type: "opening_balance", created_by: adminCtx.userId });
  const tap = async (sku: string, at: { id: string }) => (await runCommand("tap_keg", { locationId: at.id, keg: { skuId: sku }, openingFill: 1 }, adminCtx) as { id: string }).id;

  it("are not available to sell, and kicking one changes nothing for wholesale", async () => {
    const taproom = await seedLocation(b.id, { name: "Tapped stock", uses: ["taproom"] });
    const keg = await seedCatalog(b.id, { product: "Tapped", sku: "Tapped keg", packageType: "keg", bblPerUnit: .5 });
    await receive(keg.skuId, taproom, 2);
    const interval = await tap(keg.skuId, taproom);
    expect(await available(keg.skuId)).toBe(1);
    await runCommand("kick_keg", { openIntervalId: interval, closeFill: 0, reason: "Kicked empty" }, adminCtx);
    expect(await available(keg.skuId)).toBe(1);
  });

  it("count only against stock at their own location, from the day it is recorded", async () => {
    const taproom = await seedLocation(b.id, { name: "Late paperwork", uses: ["taproom"] }), warehouse = await seedLocation(b.id, { name: "Full of it" });
    const keg = await seedCatalog(b.id, { product: "Late", sku: "Late keg", packageType: "keg", bblPerUnit: .5 });
    await receive(keg.skuId, warehouse, 5);
    await tap(keg.skuId, taproom);
    expect(await available(keg.skuId)).toBe(5);
    await receive(keg.skuId, taproom, 1);
    expect(await available(keg.skuId)).toBe(5);
  });
});
