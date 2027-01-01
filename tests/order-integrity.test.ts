import { beforeAll, describe, expect, it } from "vitest";
import { admin, ins, makeBrewery, makeStaffCtx, seedCatalog, seedCustomer, seedLocation, priceSku } from "./helpers";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import "@/lib/commands/all";

let seller: Ctx, picker: Ctx;
let customerId: string, shipToId: string, saleChannelId: string, locationId: string, binId: string, taproomId: string, taproomBinId: string, skuId: string, otherSkuId: string;
beforeAll(async () => {
  const brewery = await makeBrewery();
  seller = await makeStaffCtx(brewery.id, "sales");
  picker = await makeStaffCtx(brewery.id, "warehouse");
  ({ customerId, shipToId, saleChannelId } = await seedCustomer(brewery.id));
  ({ id: locationId, binId } = await seedLocation(brewery.id));
  ({ id: taproomId, binId: taproomBinId } = await seedLocation(brewery.id, { name: "Taproom", uses: ["taproom"] }));
  const pool = await ins("keg_pools", { brewery_id: brewery.id, name: "Integrity fleet", kind: "owned", deposit_cents: 2500 });
  for (const name of ["Integrity", "Other integrity"]) {
    const cat = await seedCatalog(brewery.id, { product: name, sku: name, format: name, packageType: "keg", bblPerUnit: 0.5 });
    await admin.from("skus").update({ container_source: "owned_fleet", keg_pool_id: pool.id }).eq("id", cat.skuId).throwOnError();
    await priceSku(brewery.id, { saleChannelId, brandId: cat.brandId, formatId: cat.formatId, cents: 12000 });
    await ins("inventory_movements", { brewery_id: brewery.id, sku_id: cat.skuId, location_id: locationId, bin_id: binId, qty: 50, type: "opening_balance", created_by: picker.userId });
    if (!skuId) skuId = cat.skuId; else otherSkuId = cat.skuId;
  }
});

async function order(status: "submitted" | "confirmed", twoLines = false, kind: "wholesale" | "taproom_transfer" = "wholesale") {
  const { order_id: orderId } = await runCommand("create_order", {
    kind, ...(kind === "wholesale" ? { customerId, shipToId } : { toLocationId: taproomId }), fromLocationId: locationId,
    lines: [{ skuId, qty: 3 }, ...(twoLines ? [{ skuId: otherSkuId, qty: 2 }] : [])],
  }, seller) as { order_id: string };
  await runCommand("submit_order", { orderId }, seller);
  if (status === "confirmed") await runCommand("confirm_order", { orderId }, seller);
  const lines = (await admin.from("order_lines").select("id,sku_id,qty_ordered").eq("order_id", orderId).throwOnError()).data;
  return { orderId, lines, expectedLines: Object.fromEntries(lines.map(line => [line.id, Number(line.qty_ordered)])) };
}

describe("order integrity", () => {
  // #2756: a draft save replaces every line, so the last of two open Edit drafts used to win.
  it("refuses a draft save from an older page, replays the first one, and saves from the current lines", async () => {
    const { order_id: orderId } = await runCommand("create_order", {
      kind: "wholesale", customerId, shipToId, fromLocationId: locationId, lines: [{ skuId, qty: 20 }],
    }, seller) as { order_id: string };
    const read = async () => {
      const { order, lines } = await runCommand("get_order", { orderId }, seller) as { order: { po_number: string | null }; lines: { id: string; qty_ordered: number }[] };
      return { po: order.po_number, qty: lines.map(line => line.qty_ordered), expectedLines: Object.fromEntries(lines.map(line => [line.id, line.qty_ordered])) };
    };
    const { expectedLines } = await read();
    const requestId = crypto.randomUUID();
    const execution = { requestId, correlationId: requestId };
    const first = { orderId, expectedLines, lines: [{ skuId, qty: 33 }] };
    const saved = await runCommand("update_draft_order", first, seller, execution);
    await expect(runCommand("update_draft_order", { orderId, expectedLines, poNumber: "PO-55", lines: [{ skuId, qty: 20 }] }, seller))
      .rejects.toMatchObject({ status: 409, code: "conflict", message: "This draft was changed after you opened it. Reload the page, then make your change again." });
    const current = await read();
    expect(current).toMatchObject({ po: null, qty: [33] });
    expect(await runCommand("update_draft_order", first, seller, execution)).toEqual(saved);
    // A save that keeps every quantity still replaces the lines, so its PO is not overwritten either.
    await runCommand("update_draft_order", { orderId, expectedLines: current.expectedLines, poNumber: "PO-77", lines: [{ skuId, qty: 33 }] }, seller);
    await expect(runCommand("update_draft_order", { orderId, expectedLines: current.expectedLines, poNumber: "", lines: [{ skuId, qty: 40 }] }, seller)).rejects.toMatchObject({ code: "conflict" });
    expect(await read()).toMatchObject({ po: "PO-77", qty: [33] });
    await runCommand("update_draft_order", { orderId, lines: [{ skuId, qty: 5 }] }, seller);
    expect((await read()).qty).toEqual([5]);
  });

  it.each(["submitted", "confirmed"] as const)("refuses a stale full %s replacement and preserves both the concurrent quantity and added line", async status => {
    const original = await order(status);
    const reason = status === "confirmed" ? { reasonCode: "customer_request" } : { reason: "Buyer changed order" };
    const first = { orderId: original.orderId, expectedLines: original.expectedLines, ...reason, lines: [{ skuId, qty: 4 }, { skuId: otherSkuId, qty: 2 }] };
    const requestId = crypto.randomUUID();
    const execution = { requestId, correlationId: requestId };
    const saved = await runCommand("adjust_order_lines", first, seller, execution);
    await expect(runCommand("adjust_order_lines", { ...first, lines: [{ skuId, qty: 1 }] }, seller)).rejects.toThrow(/changed.*reload/i);
    const after = (await admin.from("order_lines").select("sku_id,qty_ordered").eq("order_id", original.orderId).order("sku_id").throwOnError()).data;
    expect(after).toEqual([{ sku_id: skuId, qty_ordered: 4 }, { sku_id: otherSkuId, qty_ordered: 2 }].sort((a, b) => a.sku_id.localeCompare(b.sku_id)));
    expect(await runCommand("adjust_order_lines", first, seller, execution)).toEqual(saved);
    await expect(runCommand("adjust_order_lines", first, picker)).rejects.toMatchObject({ code: "permission_denied" });
  });

  // #2755: Confirm reserves beer and emails the buyers, so it takes only the lines the seller reviewed.
  it.each([60, 1])("refuses to confirm lines a coworker changed to %i, and confirms the current ones", async qty => {
    const original = await order("submitted");
    await runCommand("adjust_order_lines", { orderId: original.orderId, expectedLines: original.expectedLines, reason: "Buyer called", lines: [{ skuId, qty }] }, seller);
    await expect(runCommand("confirm_order", { orderId: original.orderId, expectedLines: original.expectedLines }, seller))
      .rejects.toMatchObject({ status: 409, code: "conflict", message: "This order was changed after you opened it. Reload the page, then review the lines before confirming." });
    const saved = async () => ({
      status: (await admin.from("orders").select("status").eq("id", original.orderId).single().throwOnError()).data?.status,
      reserved: (await admin.from("allocations").select("qty").eq("ref", original.lines[0].id).throwOnError()).data,
      events: (await admin.from("order_events").select("id").eq("order_id", original.orderId).eq("event", "confirmed").throwOnError()).data?.length,
    });
    expect(await saved()).toEqual({ status: "submitted", reserved: [], events: 0 });
    await runCommand("confirm_order", { orderId: original.orderId, expectedLines: { [original.lines[0].id]: qty } }, seller);
    expect(await saved()).toEqual({ status: "confirmed", reserved: [{ qty }], events: 1 });
  });

  it("refuses to confirm when a line was added or removed, and replays a confirm after the lines change", async () => {
    const original = await order("submitted", true);
    const [first] = original.lines;
    await expect(runCommand("confirm_order", { orderId: original.orderId, expectedLines: { [first.id]: first.qty_ordered } }, seller)).rejects.toMatchObject({ code: "conflict" });
    await expect(runCommand("confirm_order", { orderId: original.orderId, expectedLines: { ...original.expectedLines, [crypto.randomUUID()]: 1 } }, seller)).rejects.toMatchObject({ code: "conflict" });
    for (const [confirmed, input] of [[original, { expectedLines: original.expectedLines }], [await order("submitted"), {}]] as const) {
      const requestId = crypto.randomUUID();
      const execution = { requestId, correlationId: requestId };
      const saved = await runCommand("confirm_order", { orderId: confirmed.orderId, ...input }, seller, execution);
      await runCommand("adjust_order_lines", { orderId: confirmed.orderId, expectedLines: confirmed.expectedLines, reasonCode: "customer_request", lines: [{ skuId, qty: 9 }] }, seller);
      expect(await runCommand("confirm_order", { orderId: confirmed.orderId, ...input }, seller, execution)).toEqual(saved);
    }
  });

  // A beer switched off after the order was placed keeps the price it was ordered at, so it must not block the other lines.
  it.each(["submitted", "confirmed"] as const)("edits another line of a %s order that holds a switched-off beer, and still refuses to add one", async status => {
    const { orderId, lines, expectedLines } = await order(status, true);
    const single = await order(status);
    const reason = status === "confirmed" ? { reasonCode: "customer_request" as const } : { reason: "Buyer changed order" };
    await admin.from("skus").update({ active: false }).eq("id", otherSkuId).throwOnError();
    try {
      await runCommand("adjust_order_lines", { orderId, expectedLines, ...reason, lines: [{ skuId, qty: 4 }, { skuId: otherSkuId, qty: 2 }] }, seller);
      const after = (await admin.from("order_lines").select("id,sku_id,qty_ordered,unit_price_cents").eq("order_id", orderId).throwOnError()).data!;
      expect(after).toHaveLength(2);
      expect(after).toEqual(expect.arrayContaining(lines!.map(line => ({
        id: line.id, sku_id: line.sku_id, qty_ordered: line.sku_id === skuId ? 4 : 2, unit_price_cents: 12000,
      }))));
      await expect(runCommand("adjust_order_lines", { orderId: single.orderId, expectedLines: single.expectedLines, ...reason, lines: [{ skuId, qty: 3 }, { skuId: otherSkuId, qty: 1 }] }, seller))
        .rejects.toThrow(/not active and priced/);
    } finally {
      await admin.from("skus").update({ active: true }).eq("id", otherSkuId).throwOnError();
    }
  });

  it("rejects a missing baseline for a fresh replacement", async () => {
    const original = await order("submitted");
    const result = await seller.db.rpc("adjust_order_lines", { p_order: original.orderId, p_lines: [{ sku_id: skuId, qty: 1 }], p_reason: "Buyer changed order", p_request_id: crypto.randomUUID() });
    expect(result.error?.message).toMatch(/reload/i);
    expect((await admin.from("order_lines").select("qty_ordered").eq("order_id", original.orderId).single().throwOnError()).data?.qty_ordered).toBe(3);
  });

  it("atomically refuses stale picks containing a deleted line, without saving surviving counts or a picked event", async () => {
    const original = await order("confirmed", true);
    const stale = original.lines.map(line => ({ lineId: line.id, qty: 1 }));
    await runCommand("adjust_order_lines", { orderId: original.orderId, expectedLines: original.expectedLines, reasonCode: "customer_request", lines: [{ skuId, qty: 3 }] }, seller);
    await expect(runCommand("record_pick", { orderId: original.orderId, picks: stale }, picker)).rejects.toThrow(/order was changed after you opened it/);
    expect((await admin.from("order_lines").select("qty_picked").eq("order_id", original.orderId).single().throwOnError()).data?.qty_picked).toBeNull();
    expect((await admin.from("order_events").select("id").eq("order_id", original.orderId).eq("event", "picked").throwOnError()).data).toEqual([]);
    const line = original.lines.find(line => line.sku_id === skuId)!;
    await runCommand("record_pick", { orderId: original.orderId, picks: [{ lineId: line.id, qty: 3 }] }, picker);
    expect((await admin.from("orders").select("status").eq("id", original.orderId).single().throwOnError()).data?.status).toBe("picked");
  });

  // #2707: the picker's count answers the quantity on screen, so a changed one is counted again, never cut or marked short.
  const CHANGED = "This order was changed after you opened it. Check the current lines and counts before saving again.";
  const state = async (orderId: string) => ({
    status: (await admin.from("orders").select("status").eq("id", orderId).single().throwOnError()).data?.status,
    line: (await admin.from("order_lines").select("qty_ordered,qty_picked").eq("order_id", orderId).eq("sku_id", skuId).single().throwOnError()).data,
  });
  const setOrdered = async (orderId: string, qty: number) => {
    const { lines } = await runCommand("get_order", { orderId }, seller) as { lines: { id: string; qty_ordered: number }[] };
    await runCommand("adjust_order_lines", { orderId, expectedLines: Object.fromEntries(lines.map(line => [line.id, line.qty_ordered])), reasonCode: "customer_request", lines: [{ skuId, qty }] }, seller);
  };
  const short = (o: { orderId: string; lines: { id: string }[] }, ordered?: number) =>
    ({ orderId: o.orderId, lineId: o.lines[0].id, qtyPicked: 1, ordered, reason: "One keg dented", resolution: "adjust_down" });
  const pick = (o: { orderId: string; lines: { id: string }[] }, ordered?: number, qty = 3) =>
    ({ orderId: o.orderId, picks: [{ lineId: o.lines[0].id, qty, ordered }] });

  it.each([6, 2])("refuses a pick and a short pick counted against 3 after the order went to %i, and saves nothing", async ordered => {
    const original = await order("confirmed");
    await setOrdered(original.orderId, ordered);
    const conflict = { status: 409, code: "conflict", message: CHANGED };
    await expect(runCommand("resolve_short_pick", short(original, 3), picker)).rejects.toMatchObject(conflict);
    await expect(runCommand("record_pick", pick(original, 3), picker)).rejects.toMatchObject(conflict);
    expect(await state(original.orderId)).toEqual({ status: "confirmed", line: { qty_ordered: ordered, qty_picked: null } });
    expect((await admin.from("allocations").select("qty").eq("ref", original.lines[0].id).eq("status", "open").throwOnError()).data).toEqual([{ qty: ordered }]);
    await runCommand("record_pick", pick(original, ordered, ordered), picker);
    expect(await state(original.orderId)).toEqual({ status: "picked", line: { qty_ordered: ordered, qty_picked: ordered } });
  });

  it.each(["wholesale", "taproom_transfer"] as const)("refuses to ship a %s order raised and picked again since its lines were read, and posts nothing", async kind => {
    const original = await order("confirmed", false, kind);
    const [line] = original.lines;
    await runCommand("record_pick", pick(original, 3), picker);
    await setOrdered(original.orderId, 6);
    await runCommand("record_pick", pick(original, 6, 6), picker);
    const ship = (qty: number, ordered?: number) => ({ orderId: original.orderId, ship: [{ lineId: line.id, qty, ordered, shortReason: qty < 6 ? "One keg dented" : undefined, sources: [{ binId, lotId: null, qty, toBinId: kind === "taproom_transfer" ? taproomBinId : undefined }] }] });
    await expect(runCommand("ship_order", ship(3, 3), picker)).rejects.toMatchObject({
      status: 409, code: "conflict", message: "This order was changed after you opened it. Check the current lines and counts before shipping.",
    });
    expect((await state(original.orderId)).status).toBe("picked");
    expect((await admin.from("inventory_movements").select("id").eq("ref", original.orderId).throwOnError()).data).toEqual([]);
    await runCommand("ship_order", ship(6, 6), picker);
    const moved = (await admin.from("inventory_movements").select("qty").eq("ref", original.orderId).throwOnError()).data!.map(row => Number(row.qty)).sort((a, b) => a - b);
    expect(moved).toEqual(kind === "wholesale" ? [-6] : [-6, 6]);
  });

  it.each(["wholesale", "taproom_transfer"] as const)("refuses a stale %s pick, then allows a reviewed partial shipment and its replay", async kind => {
    const original = await order("confirmed", false, kind);
    const { orderId } = original;
    const lineId = original.lines[0].id;
    await setOrdered(orderId, 10);
    await runCommand("record_pick", pick(original, 10, 6), picker);
    const ship = (picked: number) => ({ orderId, ship: [{
      lineId, ordered: 10, picked, qty: 6,
      shortReason: kind === "wholesale" ? "Four kegs held back" : undefined,
      sources: [{ binId, lotId: null, qty: 6, toBinId: kind === "taproom_transfer" ? taproomBinId : undefined }],
    }] });
    const stale = ship(6);
    await runCommand("record_pick", pick(original, 10, 10), picker);
    await expect(runCommand("ship_order", stale, picker)).rejects.toMatchObject({
      status: 409, code: "conflict", message: "This order was changed after you opened it. Check the current lines and counts before shipping.",
    });
    expect(await state(orderId)).toEqual({ status: "picked", line: { qty_ordered: 10, qty_picked: 10 } });
    expect((await admin.from("allocations").select("status").eq("ref", lineId).throwOnError()).data).toContainEqual({ status: "open" });
    expect((await admin.from("shipments").select("id,invoices(id)").eq("order_id", orderId).throwOnError()).data).toEqual([]);
    const movements = async () => (await admin.from("inventory_movements").select("qty").eq("ref", orderId).order("qty").throwOnError()).data;
    expect(await movements()).toEqual([]);

    const requestId = crypto.randomUUID();
    const execution = { requestId, correlationId: requestId };
    const saved = await runCommand("ship_order", ship(10), picker, execution);
    expect(await runCommand("ship_order", ship(10), picker, execution)).toEqual(saved);
    expect(await movements()).toEqual(kind === "wholesale" ? [{ qty: -6 }] : [{ qty: -6 }, { qty: 6 }]);
    expect((await admin.from("orders").select("status,needs_restock").eq("id", orderId).single().throwOnError()).data)
      .toEqual({ status: "shipped", needs_restock: true });
  });

  it("still ships without the reviewed quantity", async () => {
    const original = await order("confirmed");
    await runCommand("record_pick", pick(original), picker);
    await runCommand("ship_order", { orderId: original.orderId, ship: [{ lineId: original.lines[0].id, qty: 3 }] }, picker);
    expect((await state(original.orderId)).status).toBe("shipped");
  });

  it("refuses a short pick on a line that was taken off the order", async () => {
    const original = await order("confirmed", true);
    const removed = original.lines.filter(line => line.sku_id === otherSkuId);
    await setOrdered(original.orderId, 3);
    await expect(runCommand("resolve_short_pick", short({ ...original, lines: removed }, 2), picker)).rejects.toMatchObject({ code: "conflict", message: CHANGED });
  });

  it("replays a finished pick or short pick after a later raise, and still takes both without the reviewed quantity", async () => {
    const finished = { record_pick: pick, resolve_short_pick: short };
    for (const command of ["record_pick", "resolve_short_pick"] as const) {
      const original = await order("confirmed");
      const requestId = crypto.randomUUID();
      const execution = { requestId, correlationId: requestId };
      const saved = await runCommand(command, finished[command](original, 3), picker, execution);
      await setOrdered(original.orderId, 6);
      expect(await runCommand(command, finished[command](original, 3), picker, execution)).toEqual(saved);
      expect((await state(original.orderId)).line).toEqual({ qty_ordered: 6, qty_picked: null });
      await runCommand(command, finished[command](original), picker);
      expect((await state(original.orderId)).line).toEqual(command === "record_pick" ? { qty_ordered: 6, qty_picked: 3 } : { qty_ordered: 1, qty_picked: 1 });
    }
  });

  it("keeps the frozen deposit price but lowers the order deposit and invoice after a three-to-two short pick", async () => {
    const original = await order("confirmed");
    const lineId = original.lines[0].id;
    const requestId = crypto.randomUUID();
    const input = { orderId: original.orderId, lineId, qtyPicked: 2, reason: "One keg damaged", resolution: "adjust_down" };
    await runCommand("resolve_short_pick", input, picker, { requestId, correlationId: requestId });
    expect((await admin.from("order_deposit_lines").select("qty_ordered,unit_price_cents").eq("order_line_id", lineId).single().throwOnError()).data).toEqual({ qty_ordered: 2, unit_price_cents: 2500 });
    await runCommand("resolve_short_pick", input, picker, { requestId, correlationId: requestId });
    const { invoice_id: invoiceId } = await runCommand("ship_order", { orderId: original.orderId, ship: [{ lineId, qty: 2 }] }, picker) as { invoice_id: string };
    expect((await admin.from("invoice_lines").select("qty,amount_cents").eq("invoice_id", invoiceId).eq("kind", "keg_deposit").single().throwOnError()).data).toEqual({ qty: 2, amount_cents: 5000 });
  });
});
