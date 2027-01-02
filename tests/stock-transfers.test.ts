import { assert } from "vitest";
// tests/stock-transfers.test.ts — a stock transfer is a document between two
// locations (spec 2026-09-06 Decision 3), never a third order kind; a move
// inside one location is move_stock_bin and writes no document.
import { afterEach, describe, it, expect } from "vitest";
import { ins, admin, closePgSessions, insertFixture, makeBrewery, makeStaffCtx, priceSku, seedCustomer, seedLocation, seedCatalog, sql, staffSession } from "./helpers";
import { runCommand } from "@/lib/commands/registry";
import "@/lib/commands/all";

afterEach(closePgSessions);

/** Picks a one-line order in full and ships it from the given sources. */
async function shipOrder(ctx: Awaited<ReturnType<typeof makeStaffCtx>>, orderId: string, sources: { binId: string; lotId: string | null; qty: number; toBinId?: string }[]) {
  const line = (await admin.from("order_lines").select("id, qty_ordered").eq("order_id", orderId).single().throwOnError()).data;
  const qty = Number(line.qty_ordered);
  if ((await admin.from("orders").select("status").eq("id", orderId).single().throwOnError()).data.status === "submitted") await runCommand("confirm_order", { orderId }, ctx);
  await runCommand("record_pick", { orderId, picks: [{ lineId: line.id, qty }] }, ctx);
  return runCommand("ship_order", { orderId, ship: [{ lineId: line.id, qty, sources }] }, ctx);
}

describe("stock_transfers schema", () => {
  it("rejects a transfer whose from and to location are equal", async () => {
    const b = await makeBrewery();
    const ctx = await makeStaffCtx(b.id, "admin");
    const from = await seedLocation(b.id, { name: "WH", uses: ["warehouse"] });
    const { error } = await admin.from("stock_transfers").insert({
      brewery_id: b.id, from_location_id: from.id, to_location_id: from.id, created_by: ctx.userId,
    });
    expect(error).not.toBeNull(); // check (to_location_id <> from_location_id)
    expect(error?.code).not.toBe("PGRST205"); // the table exists
  });
});

describe("stock transfer lifecycle", () => {
  it("receives only picked stock when another requested line was never picked", async () => {
    const b = await makeBrewery();
    const ctx = await makeStaffCtx(b.id, "warehouse");
    const from = await seedLocation(b.id, { name: "WH", uses: ["warehouse"] });
    const to = await seedLocation(b.id, { name: "Storage", uses: ["storage"] });
    const { skuId } = await seedCatalog(b.id);
    await runCommand("record_movement", { skuId, locationId: from.id, binId: from.binId, qty: 5, type: "opening_balance" }, ctx);
    const { transferId } = await runCommand("create_stock_transfer", {
      fromLocationId: from.id, toLocationId: to.id,
      lines: [2, 3].map(qty => ({ skuId, qty, fromBinId: from.binId, toBinId: to.binId })),
    }, ctx) as { transferId: string };
    const { data: lines } = await admin.from("stock_transfer_lines").select("id").eq("transfer_id", transferId).order("qty");
    const [picked, skipped] = lines!;
    await runCommand("record_stock_transfer_pick", { transferId, picks: [{ lineId: picked.id, qty: 2 }] }, ctx);
    const detail = await runCommand("get_stock_transfer", { transferId }, ctx) as { lines: { id: string; qty_picked: number }[] };
    expect(detail.lines.find(line => line.id === skipped.id)?.qty_picked).toBe(0);
    await expect(runCommand("receive_stock_transfer", {
      transferId, lines: [{ lineId: skipped.id, qty: 1 }],
    }, ctx)).rejects.toThrow(/received quantity/);
    await runCommand("receive_stock_transfer", { transferId, lines: [] }, ctx);
    const { data: moved } = await admin.from("inventory_movements").select("qty").eq("ref", transferId).order("qty");
    expect(moved).toEqual([{ qty: -2 }, { qty: 2 }]);
  });

  it("create_stock_transfer refuses same-location and accepts a sku line across two locations; pick advances it", async () => {
    const b = await makeBrewery();
    const ctx = await makeStaffCtx(b.id, "admin");
    const from = await seedLocation(b.id, { name: "WH", uses: ["warehouse"] });
    const to = await seedLocation(b.id, { name: "Storage", uses: ["storage"] });
    const { data: fromBins } = await admin.from("bins").select("id").eq("location_id", from.id).order("name");
    const { data: toBins } = await admin.from("bins").select("id").eq("location_id", to.id).order("name");
    const { skuId } = await seedCatalog(b.id);
    await expect(runCommand("create_stock_transfer", {
      fromLocationId: from.id, toLocationId: from.id,
      lines: [{ skuId, qty: 2, fromBinId: fromBins![0].id, toBinId: fromBins![1].id }],
    }, ctx)).rejects.toThrow(/move_stock_bin/);
    // a bin from the wrong location is refused by the database, not the app
    await expect(runCommand("create_stock_transfer", {
      fromLocationId: from.id, toLocationId: to.id,
      lines: [{ skuId, qty: 2, fromBinId: toBins![0].id, toBinId: toBins![0].id }],
    }, ctx)).rejects.toThrow(/source location/);
    const row = await runCommand("create_stock_transfer", {
      fromLocationId: from.id, toLocationId: to.id, note: "weekly",
      lines: [{ skuId, qty: 2, fromBinId: fromBins![0].id, toBinId: toBins![0].id }],
    }, ctx) as { transferId: string };
    expect(row.transferId).toMatch(/^[0-9a-f-]{36}$/i);
    const { data: hdr } = await admin.from("stock_transfers").select("status, transfer_no, note").eq("id", row.transferId).single();
    expect(hdr).toMatchObject({ status: "submitted", transfer_no: 1, note: "weekly" });
    const detail = await runCommand("get_stock_transfer", { transferId: row.transferId }, ctx) as
      { transfer: { from_location: { name: string }; to_location: { name: string } }; lines: { skus: { name: string } }[]; bins: { id: string }[] };
    expect(detail.transfer.from_location.name).toBe("WH");
    expect(detail.transfer.to_location.name).toBe("Storage");
    expect(detail.lines[0].skus.name).toBe("IPA case");
    expect(detail.bins.map(bin => bin.id).sort()).toEqual([fromBins![0].id, toBins![0].id].sort());

    // a pick needs the stock in the source bin (#487)
    await runCommand("record_movement", { skuId, locationId: from.id, binId: fromBins![0].id, qty: 2, type: "opening_balance" }, ctx);
    const { data: line } = await admin.from("stock_transfer_lines").select("id").eq("transfer_id", row.transferId).single();
    await runCommand("record_stock_transfer_pick", { transferId: row.transferId, picks: [{ lineId: line!.id, qty: 2 }] }, ctx);
    const { data: after } = await admin.from("stock_transfers").select("status").eq("id", row.transferId).single();
    expect(after!.status).toBe("picked");
    const { data: l2 } = await admin.from("stock_transfer_lines").select("qty_picked").eq("id", line!.id).single();
    expect(Number(l2!.qty_picked)).toBe(2);
  });
});

describe("cancel_stock_transfer (#578)", () => {
  it("cancels a picked transfer with a reason: picks released, nothing posted, stock still in the source bin", async () => {
    const b = await makeBrewery();
    const adminCtx = await makeStaffCtx(b.id, "admin");
    const warehouse = await makeStaffCtx(b.id, "warehouse");
    const from = await seedLocation(b.id, { name: "WH", uses: ["warehouse"] });
    const to = await seedLocation(b.id, { name: "Storage", uses: ["storage"] });
    const { skuId } = await seedCatalog(b.id);
    await runCommand("record_movement", { skuId, locationId: from.id, binId: from.binId, qty: 3, type: "opening_balance" }, adminCtx);
    const { transferId } = await runCommand("create_stock_transfer", {
      fromLocationId: from.id, toLocationId: to.id, lines: [{ skuId, qty: 3, fromBinId: from.binId, toBinId: to.binId }],
    }, adminCtx) as { transferId: string };
    const { data: line } = await admin.from("stock_transfer_lines").select("id").eq("transfer_id", transferId).single();
    await runCommand("record_stock_transfer_pick", { transferId, picks: [{ lineId: line!.id, qty: 3 }] }, adminCtx);

    await expect(runCommand("cancel_stock_transfer", { transferId, reason: "  " }, warehouse)).rejects.toThrow();
    const sales = await makeStaffCtx(b.id, "sales");
    await expect(runCommand("cancel_stock_transfer", { transferId, reason: "stuck" }, sales)).rejects.toMatchObject({ code: "permission_denied" });

    await runCommand("cancel_stock_transfer", { transferId, reason: "over-picked before the pick check" }, warehouse);

    const { data: hdr } = await admin.from("stock_transfers").select("status, cancel_reason, cancelled_by, cancelled_at").eq("id", transferId).single();
    expect(hdr).toMatchObject({ status: "cancelled", cancel_reason: "over-picked before the pick check", cancelled_by: warehouse.userId });
    expect(hdr!.cancelled_at).not.toBeNull();
    const { data: l2 } = await admin.from("stock_transfer_lines").select("qty_picked").eq("id", line!.id).single();
    expect(l2!.qty_picked).toBeNull();
    // A pick never moved stock, so the source bin still holds all of it.
    expect(sql(`select trim_scale(sum(qty)) from inventory_movements where sku_id = '${skuId}' and bin_id = '${from.binId}'`)).toEqual(["3"]);
    expect(sql(`select count(*) from inventory_movements where sku_id = '${skuId}' and bin_id = '${to.binId}'`)).toEqual(["0"]);

    await expect(runCommand("receive_stock_transfer", { transferId, lines: [{ lineId: line!.id, qty: 3 }] }, adminCtx)).rejects.toThrow(/transfer is cancelled/);
    await expect(runCommand("cancel_stock_transfer", { transferId, reason: "again" }, warehouse)).rejects.toThrow(/transfer is cancelled/);
  });

  it("refuses to cancel a received transfer: its stock has already moved", async () => {
    const b = await makeBrewery();
    const ctx = await makeStaffCtx(b.id, "admin");
    const from = await seedLocation(b.id, { name: "WH", uses: ["warehouse"] });
    const to = await seedLocation(b.id, { name: "Storage", uses: ["storage"] });
    const { skuId } = await seedCatalog(b.id);
    const { transferId } = await runCommand("create_stock_transfer", {
      fromLocationId: from.id, toLocationId: to.id, lines: [{ skuId, qty: 1, fromBinId: from.binId, toBinId: to.binId }],
    }, ctx) as { transferId: string };
    await admin.from("stock_transfers").update({ status: "received" }).eq("id", transferId);
    await expect(runCommand("cancel_stock_transfer", { transferId, reason: "too late" }, ctx)).rejects.toThrow(/transfer is received/);
  });
});

describe("receive_stock_transfer", () => {
  it("receives a transfer short: the rest stays at the source once, and each line reports what it received", async () => {
    const b = await makeBrewery();
    const ctx = await makeStaffCtx(b.id, "warehouse");
    const from = await seedLocation(b.id, { name: "WH", uses: ["warehouse"] });
    const to = await seedLocation(b.id, { name: "Storage", uses: ["storage"] });
    const { skuId } = await seedCatalog(b.id);
    await runCommand("record_movement", { skuId, locationId: from.id, binId: from.binId, qty: 21, type: "opening_balance" }, ctx);
    const { data: material } = await admin.from("materials").insert({ brewery_id: b.id, name: "Malt", category: "malt", base_uom: "lb", purchase_uom: "lb", lot_tracked: false }).select().single();
    await admin.from("material_movements").insert({ brewery_id: b.id, material_id: material!.id, location_id: from.id, bin_id: from.binId, qty: 5, type: "opening_balance", created_by: ctx.userId });
    const { data: pool } = await admin.from("keg_pools").insert({ brewery_id: b.id, name: "Owned", kind: "owned" }).select().single();
    await admin.from("keg_events").insert({ brewery_id: b.id, pool_id: pool!.id, keg_size: "half_bbl", location_id: from.id, bin_id: from.binId, qty: 5, reason: "acquired", created_by: ctx.userId });
    const bins = { fromBinId: from.binId, toBinId: to.binId };
    const shelf = await ins("bins", { brewery_id: b.id, location_id: to.id, name: "Shelf" });
    const { transferId } = await runCommand("create_stock_transfer", {
      fromLocationId: from.id, toLocationId: to.id,
      // Three lines take the same SKU from one bin. The second goes to its own bin; the first and third go to the same one, so their ledger rows look alike.
      lines: [{ skuId, qty: 10, ...bins }, { skuId, qty: 4, ...bins, toBinId: shelf.id }, { skuId, qty: 2, ...bins }, { materialId: material!.id, qty: 5, ...bins }, { kegPoolId: pool!.id, kegSize: "half_bbl", qty: 3, ...bins }],
    }, ctx) as { transferId: string };
    type Line = { id: string; qty: number; qty_received?: number };
    const read = async () => (await runCommand("get_stock_transfer", { transferId }, ctx) as { lines: Line[] }).lines;
    const lines = await read();
    expect(lines.every(line => line.qty_received === undefined)).toBe(true);
    await runCommand("record_stock_transfer_pick", { transferId, picks: lines.map(line => ({ lineId: line.id, qty: Number(line.qty) })) }, ctx);
    const routes = await runCommand("list_routes", {}, ctx) as { unassigned: { id: string; detail: string }[] };
    expect(routes.unassigned.find(doc => doc.id === transferId)?.detail).toContain("3 empty kegs · 5 lb Malt");
    const receipt = [8, 4, 0, 2.5, 1];
    await runCommand("receive_stock_transfer", { transferId, lines: lines.map((line, index) => ({ lineId: line.id, qty: receipt[index] })) }, ctx);

    expect((await read()).map(line => line.qty_received)).toEqual(receipt);
    const { data: onHand } = await admin.from("bin_on_hand").select("location_id, qty").eq("sku_id", skuId).order("qty");
    expect(onHand).toEqual([{ location_id: to.id, qty: 4 }, { location_id: to.id, qty: 8 }, { location_id: from.id, qty: 9 }]);
    expect(sql(`select trim_scale(sum(qty)) from inventory_movements where sku_id = '${skuId}'`)).toEqual(["21"]);
  });

  it("tells lines that share one bin, or were never picked, apart from the line that moved", async () => {
    const b = await makeBrewery();
    const ctx = await makeStaffCtx(b.id, "warehouse");
    const from = await seedLocation(b.id, { name: "WH", uses: ["warehouse"] });
    const to = await seedLocation(b.id, { name: "Storage", uses: ["storage"] });
    const rack = await ins("bins", { brewery_id: b.id, location_id: from.id, name: "Rack" });
    const shelf = await ins("bins", { brewery_id: b.id, location_id: to.id, name: "Shelf" });
    const { skuId } = await seedCatalog(b.id);
    for (const binId of [from.binId, rack.id]) await runCommand("record_movement", { skuId, locationId: from.id, binId, qty: 10, type: "opening_balance" }, ctx);
    const { data: pool } = await admin.from("keg_pools").insert({ brewery_id: b.id, name: "Owned", kind: "owned" }).select().single();
    await admin.from("keg_events").insert({ brewery_id: b.id, pool_id: pool!.id, keg_size: "half_bbl", location_id: from.id, bin_id: from.binId, qty: 5, reason: "acquired", created_by: ctx.userId });
    const bins = { fromBinId: from.binId, toBinId: to.binId };
    const kegs = { kegPoolId: pool!.id, kegSize: "half_bbl", qty: 3, ...bins };
    const { transferId } = await runCommand("create_stock_transfer", {
      fromLocationId: from.id, toLocationId: to.id,
      lines: [{ skuId, qty: 5, ...bins }, { skuId, qty: 5, ...bins, toBinId: shelf.id }, { skuId, qty: 5, ...bins, fromBinId: rack.id }, kegs, kegs],
    }, ctx) as { transferId: string };
    const read = async () => (await runCommand("get_stock_transfer", { transferId }, ctx) as { lines: { id: string; qty_received?: number }[] }).lines;
    const lines = await read();
    // The first keg line is left out of the pick, so its receipt moves nothing.
    await runCommand("record_stock_transfer_pick", { transferId, picks: [5, 5, 5, null, 3].flatMap((qty, index) => qty === null ? [] : [{ lineId: lines[index].id, qty }]) }, ctx);
    const receipt = [0, 5, 5, 0, 3];
    await runCommand("receive_stock_transfer", { transferId, lines: lines.map((line, index) => ({ lineId: line.id, qty: receipt[index] })) }, ctx);
    expect((await read()).map(line => line.qty_received)).toEqual(receipt);
  });

  it.each([
    ["received in full", [5, 5, 5, 5], [5, 5, 5, 5]],
    ["where only one split fits", [0, 5, 5, 5], [0, 5, 5, 5]],
    ["where several splits fit, which it does not guess", [5, 0, 0, 5], [null, null, null, null]],
  ])("reports lines that cross between two pairs of bins, %s", async (_, receipt, reported) => {
    const b = await makeBrewery();
    const ctx = await makeStaffCtx(b.id, "warehouse");
    const from = await seedLocation(b.id, { name: "WH", uses: ["warehouse"] });
    const to = await seedLocation(b.id, { name: "Storage", uses: ["storage"] });
    const rack = await ins("bins", { brewery_id: b.id, location_id: from.id, name: "Rack" });
    const shelf = await ins("bins", { brewery_id: b.id, location_id: to.id, name: "Shelf" });
    const { skuId } = await seedCatalog(b.id);
    for (const binId of [from.binId, rack.id]) await runCommand("record_movement", { skuId, locationId: from.id, binId, qty: 10, type: "opening_balance" }, ctx);
    const { transferId } = await runCommand("create_stock_transfer", {
      fromLocationId: from.id, toLocationId: to.id,
      lines: [from.binId, rack.id].flatMap(fromBinId => [to.binId, shelf.id].map(toBinId => ({ skuId, qty: 5, fromBinId, toBinId }))),
    }, ctx) as { transferId: string };
    const read = async () => (await runCommand("get_stock_transfer", { transferId }, ctx) as { lines: { id: string; qty_received?: number | null }[] }).lines;
    const lines = await read();
    await runCommand("record_stock_transfer_pick", { transferId, picks: lines.map(line => ({ lineId: line.id, qty: 5 })) }, ctx);
    await runCommand("receive_stock_transfer", { transferId, lines: lines.map((line, index) => ({ lineId: line.id, qty: receipt[index] })) }, ctx);
    expect((await read()).map(line => line.qty_received)).toEqual(reported);
  });

  it("corrects a completed wrong-destination transfer with a linked compensating transfer", async () => {
    const b = await makeBrewery();
    const ctx = await makeStaffCtx(b.id, "warehouse");
    const warehouse = await seedLocation(b.id, { name: "Warehouse", uses: ["warehouse"] });
    const wrong = await seedLocation(b.id, { name: "Wrong taproom", uses: ["taproom"] });
    const intended = await seedLocation(b.id, { name: "Intended taproom", uses: ["taproom"] });
    const { skuId } = await seedCatalog(b.id);
    await runCommand("record_movement", {
      skuId, locationId: warehouse.id, binId: warehouse.binId, qty: 8, type: "opening_balance",
    }, ctx);

    const complete = async (from: typeof warehouse, to: typeof warehouse, note: string) => {
      const { transferId } = await runCommand("create_stock_transfer", {
        fromLocationId: from.id,
        toLocationId: to.id,
        note,
        lines: [{ skuId, qty: 3, fromBinId: from.binId, toBinId: to.binId }],
      }, ctx) as { transferId: string };
      const line = (await admin.from("stock_transfer_lines").select("id").eq("transfer_id", transferId).single()).data!;
      await runCommand("record_stock_transfer_pick", { transferId, picks: [{ lineId: line.id, qty: 3 }] }, ctx);
      await runCommand("receive_stock_transfer", { transferId, lines: [{ lineId: line.id, qty: 3 }] }, ctx);
      return transferId;
    };

    const original = await complete(warehouse, wrong, "Entered for the wrong taproom");
    const correction = await complete(wrong, intended, `Correction of transfer ${original}`);

    expect((await admin.from("stock_transfers")
      .select("id,status,from_location_id,to_location_id,note")
      .in("id", [original, correction]).order("created_at")).data).toEqual([
        { id: original, status: "received", from_location_id: warehouse.id, to_location_id: wrong.id, note: "Entered for the wrong taproom" },
        { id: correction, status: "received", from_location_id: wrong.id, to_location_id: intended.id, note: `Correction of transfer ${original}` },
      ]);
    const balances = (await admin.from("bin_on_hand").select("location_id,qty").eq("sku_id", skuId)).data!
      .map((row) => [row.location_id, Number(row.qty)]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    expect(balances).toEqual([
      [warehouse.id, 5],
      [wrong.id, 0],
      [intended.id, 3],
    ].sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
    const movements = (await admin.from("inventory_movements").select("ref,qty").in("ref", [original, correction])).data!;
    expect(movements.filter((row) => row.ref === original).reduce((sum, row) => sum + Number(row.qty), 0)).toBe(0);
    expect(movements.filter((row) => row.ref === correction).reduce((sum, row) => sum + Number(row.qty), 0)).toBe(0);
  });

  it("posts paired FG rows whose bbl sums to 0 and paired keg events, then marks the transfer received", async () => {
    const b = await makeBrewery();
    const ctx = await makeStaffCtx(b.id, "warehouse");
    const from = await seedLocation(b.id, { name: "WH", uses: ["warehouse"] });
    const to = await seedLocation(b.id, { name: "Storage", uses: ["storage"] });
    const { skuId } = await seedCatalog(b.id, { packageType: "keg", bblPerUnit: 0.5 });
    await runCommand("record_movement", { skuId, locationId: from.id, binId: from.binId, qty: 10, type: "opening_balance" }, ctx);
    const { data: pool } = await admin.from("keg_pools").insert({ brewery_id: b.id, name: "Owned", kind: "owned" }).select().single();
    await admin.from("keg_events").insert({ brewery_id: b.id, pool_id: pool!.id, keg_size: "half_bbl", location_id: from.id, bin_id: from.binId, qty: 5, reason: "acquired", created_by: ctx.userId });
    const { transferId } = await runCommand("create_stock_transfer", {
      fromLocationId: from.id, toLocationId: to.id,
      lines: [
        { skuId, qty: 2, fromBinId: from.binId, toBinId: to.binId },
        { kegPoolId: pool!.id, kegSize: "half_bbl", qty: 3, fromBinId: from.binId, toBinId: to.binId },
      ],
    }, ctx) as { transferId: string };
    const { data: lines } = await admin.from("stock_transfer_lines").select("id, sku_id").eq("transfer_id", transferId);
    await runCommand("record_stock_transfer_pick", { transferId, picks: lines!.map((l) => ({ lineId: l.id, qty: l.sku_id ? 2 : 3 })) }, ctx);
    // receiving before pick is refused
    const received = await runCommand("receive_stock_transfer", { transferId, lines: lines!.map((l) => ({ lineId: l.id, qty: l.sku_id ? 2 : 3 })) }, ctx) as { transferId: string };
    expect(received.transferId).toBe(transferId);

    const { data: mvs } = await admin.from("inventory_movements").select("qty,bbl,location_id,bin_id,type").eq("sku_id", skuId).eq("type", "location_transfer");
    expect(mvs!.length).toBe(2);
    expect(Math.abs(mvs!.reduce((s, m) => s + Number(m.bbl), 0))).toBeLessThan(0.000001);
    expect(mvs!.find((m) => Number(m.qty) < 0)).toMatchObject({ location_id: from.id, bin_id: from.binId });
    expect(mvs!.find((m) => Number(m.qty) > 0)).toMatchObject({ location_id: to.id, bin_id: to.binId });
    const { data: onHand } = await admin.from("bin_on_hand").select("location_id, qty").eq("sku_id", skuId).order("qty");
    expect(onHand!.map((r) => [r.location_id, Number(r.qty)])).toEqual([[to.id, 2], [from.id, 8]]);

    const { data: kegs } = await admin.from("keg_bin_totals").select("location_id, qty").eq("pool_id", pool!.id).order("qty");
    expect(kegs!.map((r) => [r.location_id, r.qty])).toEqual([[from.id, 2], [to.id, 3]]);
    const { data: fleet } = await admin.from("keg_fleet_totals").select("qty").eq("pool_id", pool!.id).single();
    expect(fleet!.qty).toBe(5); // a transfer never changes the fleet
    const { data: moved } = await admin.from("keg_events").select("reason,qty,note").eq("pool_id", pool!.id).neq("reason", "acquired").order("reason");
    expect(moved).toEqual(["transferred_out", "transferred_in"].map(reason => ({ reason, qty: 3, note: `transfer ${transferId}` }))); // stable receipt lookup key, including on rollback

    const { data: hdr } = await admin.from("stock_transfers").select("status, received_at").eq("id", transferId).single();
    expect(hdr!.status).toBe("received");
    expect(hdr!.received_at).not.toBeNull();
    await expect(runCommand("receive_stock_transfer", { transferId, lines: [] }, ctx)).rejects.toThrow(/received/);
  });
});

// The brewery's own keg shells follow the beer between its locations (#2705).
describe("full returnable kegs take their shells along", () => {
  async function setup() {
    const b = await makeBrewery();
    const ctx = await makeStaffCtx(b.id, "admin");
    const from = await seedLocation(b.id, { name: "Warehouse" });
    const to = await seedLocation(b.id, { name: "Taproom", uses: ["taproom"] });
    const { skuId } = await seedCatalog(b.id, { packageType: "keg", bblPerUnit: 0.5 });
    const pool = await ins("keg_pools", { brewery_id: b.id, name: "Owned", kind: "owned" });
    await admin.from("skus").update({ container_source: "owned_fleet", keg_pool_id: pool.id }).eq("id", skuId).throwOnError();
    await runCommand("record_movement", { skuId, locationId: from.id, binId: from.binId, qty: 5, type: "opening_balance" }, ctx);
    const acquire = (qty: number, binId = from.binId) => runCommand("record_keg_event", { poolId: pool.id, kegSize: "half_bbl", qty, reason: "acquired", locationId: from.id, binId }, ctx);
    /** Creates, picks and receives a transfer; `received` holds what arrived on each line. */
    const move = async (lines: Record<string, unknown>[], received = lines.map(line => Number(line.qty))) => {
      const { transferId } = await runCommand("create_stock_transfer", {
        fromLocationId: from.id, toLocationId: to.id, lines: lines.map(line => ({ fromBinId: from.binId, toBinId: to.binId, ...line })),
      }, ctx) as { transferId: string };
      const read = async () => (await runCommand("get_stock_transfer", { transferId }, ctx) as { lines: { id: string; qty: number; qty_received?: number }[] }).lines;
      const saved = await read();
      await runCommand("record_stock_transfer_pick", { transferId, picks: saved.map(line => ({ lineId: line.id, qty: Number(line.qty) })) }, ctx);
      await runCommand("receive_stock_transfer", { transferId, lines: saved.map((line, index) => ({ lineId: line.id, qty: received[index] })) }, ctx);
      return (await read()).map(line => line.qty_received);
    };
    const fleet = () => runCommand("get_keg_fleet", {}, ctx) as Promise<{ rows: { location_id: string; bin_id: string; qty: number }[]; shortages: { location: string; short: number }[] }>;
    /** Shells at [the source, the destination], over every bin there. */
    const shells = async () => {
      const { rows } = await fleet();
      return [from, to].map(at => rows.filter(row => row.location_id === at.id).reduce((sum, row) => sum + row.qty, 0));
    };
    const fleetTotal = () => sql(`select qty from keg_fleet_totals where pool_id = '${pool.id}'`);
    return { b, ctx, from, to, skuId, poolId: pool.id, acquire, move, fleet, shells, fleetTotal };
  }
  type Fixture = Awaited<ReturnType<typeof setup>>;
  const empties = (f: Fixture, qty: number) => ({ kegPoolId: f.poolId, kegSize: "half_bbl", qty });

  it("a received stock transfer moves the shells, and those kegs then ship without a shortage", async () => {
    const f = await setup();
    await f.acquire(20);
    await f.move([{ skuId: f.skuId, qty: 3 }]);
    expect(await f.shells()).toEqual([17, 3]);

    const { customerId, shipToId, saleChannelId } = await seedCustomer(f.b.id);
    await admin.from("skus").select("brand_id, format_id").eq("id", f.skuId).single().throwOnError()
      .then(({ data }) => priceSku(f.b.id, { saleChannelId, brandId: data.brand_id, formatId: data.format_id, cents: 9000 }));
    const { order_id: orderId } = await runCommand("create_order", {
      kind: "wholesale", customerId, shipToId, fromLocationId: f.to.id, lines: [{ skuId: f.skuId, qty: 3 }],
    }, f.ctx) as { order_id: string };
    await runCommand("submit_order", { orderId }, f.ctx);
    expect(await shipOrder(f.ctx, orderId, [{ binId: f.to.binId, lotId: null, qty: 3 }])).toMatchObject({ warnings: [] });
    expect(await f.shells()).toEqual([17, 0]);
    expect(f.fleetTotal()).toEqual(["20"]);
  });

  it("a taproom transfer order moves the shells into each destination bin", async () => {
    const f = await setup();
    const cooler = await ins("bins", { brewery_id: f.b.id, location_id: f.to.id, name: "Cooler" });
    const rack = await ins("bins", { brewery_id: f.b.id, location_id: f.from.id, name: "Rack" });
    // Cold covers only the first destination's shells, so the second has to take Rack's.
    await f.acquire(2);
    await f.acquire(18, rack.id);
    const { order_id: orderId } = await runCommand("create_replenishment_order", {
      fromLocationId: f.from.id, toLocationId: f.to.id, lines: [{ skuId: f.skuId, qty: 3 }],
    }, f.ctx) as { order_id: string };
    await runCommand("record_movement", { skuId: f.skuId, locationId: f.from.id, binId: rack.id, qty: 1, type: "opening_balance" }, f.ctx);
    await shipOrder(f.ctx, orderId, [
      { binId: f.from.binId, lotId: null, qty: 2, toBinId: f.to.binId },
      { binId: rack.id, lotId: null, qty: 1, toBinId: cooler.id },
    ]);
    expect(await f.shells()).toEqual([17, 3]);
    const { rows } = await f.fleet();
    expect([f.from.binId, rack.id, f.to.binId, cooler.id].map(id => rows.find(row => row.bin_id === id)?.qty)).toEqual([0, 17, 2, 1]);
    expect(f.fleetTotal()).toEqual(["20"]);
    const { order_no } = (await admin.from("orders").select("order_no").eq("id", orderId).single().throwOnError()).data;
    const notes = (await admin.from("keg_events").select("note").eq("pool_id", f.poolId).in("reason", ["transferred_in", "transferred_out"]).throwOnError()).data;
    expect(new Set(notes.map(row => row.note))).toEqual(new Set([`ORD-${String(order_no).padStart(4, "0")}`]));
  });

  it("a short receipt moves only the shells received", async () => {
    const f = await setup();
    await f.acquire(20);
    expect(await f.move([{ skuId: f.skuId, qty: 3 }], [1])).toEqual([1]);
    expect(await f.shells()).toEqual([19, 1]);
  });

  it("refuses part of a keg", async () => {
    const f = await setup();
    await f.acquire(20);
    await expect(f.move([{ skuId: f.skuId, qty: 1.5 }])).rejects.toThrow(/whole kegs/);
    expect(await f.shells()).toEqual([20, 0]);
  });

  it("one-way kegs and cases write no keg event", async () => {
    const f = await setup();
    await admin.from("skus").update({ container_source: null, keg_pool_id: null }).eq("id", f.skuId).throwOnError();
    const { skuId: caseId } = await seedCatalog(f.b.id, { product: "Lager" });
    await runCommand("record_movement", { skuId: caseId, locationId: f.from.id, binId: f.from.binId, qty: 5, type: "opening_balance" }, f.ctx);
    await f.move([{ skuId: f.skuId, qty: 1 }, { skuId: caseId, qty: 2 }]);
    expect(sql(`select count(*) from keg_events where brewery_id = '${f.b.id}'`)).toEqual(["0"]);
  });

  it("moves the beer even when too few shells are recorded, and Keg fleet flags the source", async () => {
    const f = await setup();
    await f.acquire(1);
    await f.move([{ skuId: f.skuId, qty: 3 }]);
    expect(await f.shells()).toEqual([-2, 3]);
    expect((await f.fleet()).shortages).toEqual([expect.objectContaining({ location: "Warehouse", short: 2 })]);
  });

  it("carries empties and full kegs in one transfer, and reports what each line received", async () => {
    const f = await setup();
    // The empties are counted in one bin and the full kegs in another. Beer drains bins by name, so it must not take the empties' shells first.
    const rack = await ins("bins", { brewery_id: f.b.id, location_id: f.from.id, name: "Rack" });
    await f.acquire(2);
    await f.acquire(3, rack.id);
    expect(await f.move([{ skuId: f.skuId, qty: 3 }, empties(f, 2)])).toEqual([3, 2]);
    expect(await f.shells()).toEqual([0, 5]);
    // Empties still cannot be sent beyond what the bin holds.
    await expect(f.move([empties(f, 1)])).rejects.toThrow(/Not enough stock/);
  });
});

describe("move_stock_bin", () => {
  it("relocates inside one location with paired rows and no document; refuses a cross-location pair", async () => {
    const b = await makeBrewery();
    const ctx = await makeStaffCtx(b.id, "warehouse");
    const wh = await seedLocation(b.id, { name: "WH", uses: ["warehouse"] });
    const other = await seedLocation(b.id, { name: "Storage", uses: ["storage"] });
    const { data: bins } = await admin.from("bins").select("id").eq("location_id", wh.id).order("name");
    const { skuId } = await seedCatalog(b.id);
    await runCommand("record_movement", { skuId, locationId: wh.id, binId: bins![0].id, qty: 4, type: "opening_balance" }, ctx);
    const before = await admin.from("stock_transfers").select("id", { count: "exact", head: true }).eq("brewery_id", b.id);
    await runCommand("move_stock_bin", { skuId, qty: 1, fromBinId: bins![0].id, toBinId: bins![1].id }, ctx);
    const { data: onHand } = await admin.from("bin_on_hand").select("bin_id, qty").eq("sku_id", skuId).order("qty");
    expect(onHand!.map((r) => [r.bin_id, Number(r.qty)])).toEqual([[bins![1].id, 1], [bins![0].id, 3]]);
    const { data: mvs } = await admin.from("inventory_movements").select("type, location_id").eq("sku_id", skuId).eq("type", "location_transfer");
    expect(mvs!.length).toBe(2);
    expect(mvs!.every((m) => m.location_id === wh.id)).toBe(true);
    const after = await admin.from("stock_transfers").select("id", { count: "exact", head: true }).eq("brewery_id", b.id);
    expect(after.count).toBe(before.count); // no document
    await expect(runCommand("move_stock_bin", { skuId, qty: 1, fromBinId: bins![0].id, toBinId: other.binId }, ctx))
      .rejects.toThrow(/create_stock_transfer/);
    await expect(runCommand("move_stock_bin", { skuId, qty: 1, fromBinId: bins![0].id, toBinId: bins![0].id }, ctx)).rejects.toBeTruthy();
  });
});

it("direct RPCs reject fractional empty kegs at move, create, pick and receive boundaries", async () => {
  const b = await makeBrewery(), ctx = await makeStaffCtx(b.id, "warehouse");
  const from = await seedLocation(b.id, { name: "WH", uses: ["warehouse"] });
  const to = await seedLocation(b.id, { name: "Other", uses: ["storage"] });
  const { data: bins } = await admin.from("bins").select("id").eq("location_id", from.id);
  const { data: pool } = await admin.from("keg_pools").insert({ brewery_id: b.id, name: "Owned", kind: "owned" }).select().single();
  const move = await ctx.db.rpc("move_stock_bin", { p_brewery: b.id, p_sku: null, p_material: null, p_keg_pool: pool!.id, p_keg_size: "half_bbl", p_qty: 1.5, p_from_bin: bins![0].id, p_to_bin: bins![1].id, p_note: null, p_request_id: crypto.randomUUID() });
  expect(move.error?.message).toMatch(/whole|integer/);
  const line = { keg_pool_id: pool!.id, keg_size: "half_bbl", qty: 1.00001, from_bin_id: from.binId, to_bin_id: to.binId };
  const draft = { p_brewery: b.id, p_from: from.id, p_to: to.id, p_requested: null, p_note: null, p_lines: [line], p_request_id: crypto.randomUUID() };
  expect((await ctx.db.rpc("create_stock_transfer", draft)).error).not.toBeNull();
  const created = await ctx.db.rpc("create_stock_transfer", { ...draft, p_lines: [{ ...line, qty: 2 }] });
  expect(created.error).toBeNull();
  assert(created.data !== null);
  const transferId = created.data.transfer_id;
  const { data: stored } = await admin.from("stock_transfer_lines").select("id").eq("transfer_id", transferId).single();
  await admin.from("keg_events").insert({ brewery_id: b.id, pool_id: pool!.id, keg_size: "half_bbl", location_id: from.id, bin_id: from.binId, qty: 2, reason: "acquired", created_by: ctx.userId });
  expect((await ctx.db.rpc("record_stock_transfer_pick", { p_transfer: transferId, p_picks: [{ line_id: stored!.id, qty: 1.00001 }], p_request_id: crypto.randomUUID() })).error).not.toBeNull();
  await runCommand("record_stock_transfer_pick", { transferId, picks: [{ lineId: stored!.id, qty: 2 }] }, ctx);
  expect((await ctx.db.rpc("receive_stock_transfer", { p_transfer: transferId, p_lines: [{ line_id: stored!.id, qty: 1.5 }], p_request_id: crypto.randomUUID() })).error?.message).toMatch(/whole|integer/);
  expect((await admin.from("keg_events").select("id").eq("pool_id", pool!.id).in("reason", ["transferred_out", "transferred_in"])).data).toHaveLength(0);
});

it("material bin moves retain an explicit lot, replay once, and reject another material's lot atomically", async () => {
  const b = await makeBrewery(), ctx = await makeStaffCtx(b.id, "warehouse");
  const from = await seedLocation(b.id, { name: "WH", uses: ["warehouse"] });
  const { data: bins } = await admin.from("bins").select("id").eq("location_id", from.id);
  const { data: material } = await admin.from("materials").insert({ brewery_id: b.id, name: "Hops", category: "hop", base_uom: "lb", purchase_uom: "lb", lot_tracked: true }).select().single();
  const { data: lot } = await admin.from("material_lots").insert({ brewery_id: b.id, material_id: material!.id, lot_code: "H1" }).select().single();
  // #451: the source bin must hold the lot being moved
  expect((await admin.from("material_movements").insert({ brewery_id: b.id, material_id: material!.id, location_id: from.id, bin_id: bins![0].id, lot_id: lot!.id, qty: 2, type: "opening_balance", created_by: ctx.userId })).error).toBeNull();
  const p = { p_brewery: b.id, p_sku: null, p_material: material!.id, p_keg_pool: null, p_keg_size: null, p_qty: 1.5, p_from_bin: bins![0].id, p_to_bin: bins![1].id, p_note: null, p_material_lot: lot!.id, p_request_id: crypto.randomUUID() };
  const result = await ctx.db.rpc("move_stock_bin", p);
  expect(result.error).toBeNull();
  expect((await ctx.db.rpc("move_stock_bin", p)).data).toEqual(result.data);
  const { data: rows } = await admin.from("material_movements").select("lot_id,qty").eq("material_id", material!.id);
  expect(rows).toHaveLength(3);
  expect(rows!.every(r => r.lot_id === lot!.id)).toBe(true);
  expect(rows!.reduce((n,r) => n + Number(r.qty), 0)).toBe(2);
  const { data: other } = await admin.from("materials").insert({ brewery_id: b.id, name: "Other hops", category: "hop", base_uom: "lb", purchase_uom: "lb", lot_tracked: true }).select().single();
  expect((await ctx.db.rpc("move_stock_bin", { ...p, p_material: other!.id, p_request_id: crypto.randomUUID() })).error).not.toBeNull();
  expect((await admin.from("material_movements").select("id").eq("material_id", other!.id)).data).toHaveLength(0);
  const lots = await runCommand("get_bin_move_stock", { locationId: from.id }, ctx) as { lot_id: string }[];
  expect(lots.map(l => l.lot_id)).toContain(lot!.id);
  await expect(runCommand("get_bin_move_stock", { locationId: from.id }, await makeStaffCtx(b.id, "sales"))).rejects.toMatchObject({ code: "permission_denied" });
});

it("FG bin moves preserve the chosen lot separately from untracked stock and tenant sources", async () => {
  const b = await makeBrewery(), ctx = await makeStaffCtx(b.id, "warehouse");
  const loc = await seedLocation(b.id, { name: "WH", uses: ["warehouse"] });
  const { data: bins } = await admin.from("bins").select("id").eq("location_id", loc.id);
  const cat = await seedCatalog(b.id);
  const { data: run, error: runError } = await admin.from("packaging_runs").insert({ brewery_id: b.id, brand_id: cat.brandId, planned_on: "2026-09-01", created_by: ctx.userId }).select().single();
  expect(runError).toBeNull();
  const { data: lot, error: lotError } = await admin.from("lots").insert({ brewery_id: b.id, brand_id: cat.brandId, packaging_run_id: run!.id, code: "FG1", packaged_on: "2026-09-01" }).select().single();
  expect(lotError).toBeNull();
  expect(() => insertFixture("inventory_movements", [
    { brewery_id: b.id, sku_id: cat.skuId, location_id: loc.id, bin_id: bins![0].id, qty: 4, type: "production_in", lot_id: lot!.id, created_by: ctx.userId },
    { brewery_id: b.id, sku_id: cat.skuId, location_id: loc.id, bin_id: bins![0].id, qty: 1, type: "opening_balance", created_by: ctx.userId },
  ])).not.toThrow();
  const skus = await runCommand("list_skus", {}, ctx) as { id: string; format_volume: { bbl_per_unit: number } }[];
  expect(Number(skus.find(s => s.id === cat.skuId)!.format_volume.bbl_per_unit)).toBeGreaterThan(0);
  const move = { skuId: cat.skuId, skuLotId: lot!.id, qty: 2, fromBinId: bins![0].id, toBinId: bins![1].id };
  await runCommand("move_stock_bin", move, ctx);
  const rows = await runCommand("get_bin_move_stock", { locationId: loc.id }, ctx) as { lot_id: string | null; bin_id: string; qty: number }[];
  expect(rows).toHaveLength(3);
  expect(rows.filter(r => r.lot_id === lot!.id).map(r => Number(r.qty))).toEqual([2, 2]);
  expect(Number(rows.find(r => r.lot_id === null)!.qty)).toBe(1);
  const outsider = await makeStaffCtx((await makeBrewery()).id, "warehouse");
  expect(await runCommand("get_bin_move_stock", { locationId: loc.id }, outsider)).toEqual([]);
  const other = await seedCatalog(b.id, { product: "Other", sku: "Other case" });
  await expect(runCommand("move_stock_bin", { ...move, skuId: other.skuId }, ctx)).rejects.toThrow(/lot does not belong/);
});

it("bin stock reads all 1,001 grouped identities beyond the API row cap", async () => {
  const b = await makeBrewery(), ctx = await makeStaffCtx(b.id, "warehouse");
  const loc = await seedLocation(b.id, { name: "Many bins", uses: ["warehouse"] });
  const { skuId } = await seedCatalog(b.id);
  sql(`insert into public.bins (brewery_id, location_id, name) select '${b.id}', '${loc.id}', 'QA-' || n from generate_series(1,1001) n;
    insert into public.inventory_movements (brewery_id, sku_id, location_id, bin_id, qty, type, created_by)
    select '${b.id}', '${skuId}', '${loc.id}', id, 1, 'opening_balance', '${ctx.userId}' from public.bins where location_id = '${loc.id}' and name like 'QA-%';`);
  const result = await runCommand("get_bin_move_stock", { locationId: loc.id }, ctx) as unknown[];
  expect(result).toHaveLength(1001);
});

// #1198: right after a bulk insert, statistics lag (autovacuum has not analyzed
// yet) and Postgres may join skus in a nested loop that rescans it per movement
// row. skus' read policy then runs once for each other brewery's SKU on every
// rescan. When that policy called taproom_can (~0.4 ms a call), 1,001 rows took
// past the 8 s statement timeout in CI. The settings pin that plan, so the test
// does not depend on when autovacuum runs; 100 other SKUs keep the old policy
// far past the timeout.
it("bin stock stays inside the statement timeout when stale statistics rescan skus per row (#1198)", async () => {
  const b = await makeBrewery(), ctx = await makeStaffCtx(b.id, "warehouse");
  const loc = await seedLocation(b.id, { name: "Many bins", uses: ["warehouse"] });
  const { skuId } = await seedCatalog(b.id);
  const other = await makeBrewery(), { formatId } = await seedCatalog(other.id);
  sql(`insert into public.bins (brewery_id, location_id, name) select '${b.id}', '${loc.id}', 'QA-' || n from generate_series(1,1001) n;
    insert into public.inventory_movements (brewery_id, sku_id, location_id, bin_id, qty, type, created_by)
    select '${b.id}', '${skuId}', '${loc.id}', id, 1, 'opening_balance', '${ctx.userId}' from public.bins where location_id = '${loc.id}' and name like 'QA-%';
    with brand as (insert into public.brands (brewery_id, name) select '${other.id}', 'Other ' || n from generate_series(1,100) n returning id)
    insert into public.skus (brewery_id, brand_id, format_id, name) select '${other.id}', id, '${formatId}', 'Other SKU' from brand;`);
  const session = await staffSession(ctx.userId);
  await session.query("set local enable_hashjoin = off; set local enable_mergejoin = off; set local enable_indexscan = off; set local enable_bitmapscan = off; set local enable_material = off");
  const { rows } = await session.query("select count(*)::int as n from public.bin_move_stock where brewery_id = $1 and location_id = $2 and qty > 0", [b.id, loc.id]);
  expect(rows[0].n).toBe(1001);
});

// #451: every bin move and transfer receipt refuses to take more out of the
// source bin than it holds, for materials, empty kegs and untracked SKUs alike.
describe("source bin stock (#451)", () => {
  async function setup() {
    const b = await makeBrewery(), ctx = await makeStaffCtx(b.id, "warehouse");
    const from = await seedLocation(b.id, { name: "WH", uses: ["warehouse"] });
    const to = await seedLocation(b.id, { name: "Storage", uses: ["storage"] });
    const { data: bins } = await admin.from("bins").select("id").eq("location_id", from.id).order("name");
    const { skuId } = await seedCatalog(b.id);
    const { data: malt } = await admin.from("materials").insert({ brewery_id: b.id, name: "Malt", category: "malt", base_uom: "lb", purchase_uom: "lb", lot_tracked: true }).select().single();
    const { data: salt } = await admin.from("materials").insert({ brewery_id: b.id, name: "Salt", category: "other", base_uom: "lb", purchase_uom: "lb", lot_tracked: false }).select().single();
    const { data: lot } = await admin.from("material_lots").insert({ brewery_id: b.id, material_id: malt!.id, lot_code: "M1" }).select().single();
    const { data: pool } = await admin.from("keg_pools").insert({ brewery_id: b.id, name: "Owned", kind: "owned" }).select().single();
    const bin = bins![0].id;
    await runCommand("record_movement", { skuId, locationId: from.id, binId: bin, qty: 2, type: "opening_balance" }, ctx);
    expect((await admin.from("material_movements").insert([
      { brewery_id: b.id, material_id: malt!.id, location_id: from.id, bin_id: bin, lot_id: lot!.id, qty: 2, type: "opening_balance", created_by: ctx.userId },
      { brewery_id: b.id, material_id: salt!.id, location_id: from.id, bin_id: bin, qty: 2, type: "opening_balance", created_by: ctx.userId },
    ])).error).toBeNull();
    expect((await admin.from("keg_events").insert({ brewery_id: b.id, pool_id: pool!.id, keg_size: "half_bbl", location_id: from.id, bin_id: bin, qty: 2, reason: "acquired", created_by: ctx.userId })).error).toBeNull();
    return { b, ctx, from, to, bins: bins!, bin, skuId, malt: malt!.id, salt: salt!.id, lot: lot!.id, pool: pool!.id };
  }
  const ledgers = async (breweryId: string) => [
    (await admin.from("inventory_movements").select("id").eq("brewery_id", breweryId)).data!.length,
    (await admin.from("material_movements").select("id").eq("brewery_id", breweryId)).data!.length,
    (await admin.from("keg_events").select("id").eq("brewery_id", breweryId)).data!.length,
  ];

  it("move_stock_bin refuses materials, empty kegs and untracked SKUs beyond the source bin", async () => {
    const s = await setup();
    const before = await ledgers(s.b.id);
    const move = { fromBinId: s.bin, toBinId: s.bins[1].id };
    await expect(runCommand("move_stock_bin", { ...move, materialId: s.salt, qty: 2.5 }, s.ctx)).rejects.toMatchObject({ code: "bad_request", status: 400 });
    await expect(runCommand("move_stock_bin", { ...move, materialId: s.malt, materialLotId: s.lot, qty: 2.5 }, s.ctx)).rejects.toMatchObject({ code: "bad_request", status: 400 });
    await expect(runCommand("move_stock_bin", { ...move, kegPoolId: s.pool, kegSize: "half_bbl", qty: 3 }, s.ctx)).rejects.toMatchObject({ code: "bad_request", status: 400 });
    await expect(runCommand("move_stock_bin", { ...move, kegPoolId: s.pool, kegSize: "sixth_bbl", qty: 1 }, s.ctx)).rejects.toMatchObject({ code: "bad_request", status: 400 });
    await expect(runCommand("move_stock_bin", { ...move, skuId: s.skuId, qty: 3 }, s.ctx)).rejects.toMatchObject({ code: "bad_request", status: 400 });
    expect(await ledgers(s.b.id)).toEqual(before);
    // exactly what the bin holds still moves, and leaves it at zero
    await runCommand("move_stock_bin", { ...move, materialId: s.malt, materialLotId: s.lot, qty: 2 }, s.ctx);
    await runCommand("move_stock_bin", { ...move, materialId: s.salt, qty: 2 }, s.ctx);
    await runCommand("move_stock_bin", { ...move, kegPoolId: s.pool, kegSize: "half_bbl", qty: 2 }, s.ctx);
    await runCommand("move_stock_bin", { ...move, skuId: s.skuId, qty: 2 }, s.ctx);
    const left = await runCommand("get_bin_move_stock", { locationId: s.from.id }, s.ctx) as { bin_id: string }[];
    expect(left.filter(r => r.bin_id === s.bin)).toEqual([]);
    expect(left.filter(r => r.bin_id === s.bins[1].id)).toHaveLength(4);
  });

  it("move_stock_bin counts empty kegs from the bin's own keg events, not a customer's loss", async () => {
    const s = await setup();
    const { customerId } = await seedCustomer(s.b.id, { name: "Ridgeline" });
    // 2 acquired + 2 found, 1 shipped: the bin holds 3. Losing the shipped keg
    // at the customer takes it off the customer, not the bin again (#449).
    expect((await admin.from("keg_events").insert([
      { brewery_id: s.b.id, pool_id: s.pool, keg_size: "half_bbl", location_id: s.from.id, bin_id: s.bin, qty: 2, reason: "found", created_by: s.ctx.userId },
      { brewery_id: s.b.id, pool_id: s.pool, keg_size: "half_bbl", location_id: s.from.id, bin_id: s.bin, qty: 1, reason: "shipped", customer_id: customerId, created_by: s.ctx.userId },
      { brewery_id: s.b.id, pool_id: s.pool, keg_size: "half_bbl", location_id: s.from.id, bin_id: s.bin, qty: 1, reason: "lost", customer_id: customerId, created_by: s.ctx.userId },
    ])).error).toBeNull();
    const move = { kegPoolId: s.pool, kegSize: "half_bbl", fromBinId: s.bin, toBinId: s.bins[1].id };
    await expect(runCommand("move_stock_bin", { ...move, qty: 4 }, s.ctx)).rejects.toMatchObject({ code: "bad_request", status: 400 });
    await runCommand("move_stock_bin", { ...move, qty: 3 }, s.ctx);
    await expect(runCommand("move_stock_bin", { ...move, qty: 1 }, s.ctx)).rejects.toMatchObject({ code: "bad_request", status: 400 });
  });

  it("receive_stock_transfer refuses material, keg and untracked SKU lines beyond the source bin", async () => {
    const s = await setup();
    const lines = [
      { materialId: s.salt, qty: 2, fromBinId: s.bin, toBinId: s.to.binId },
      { kegPoolId: s.pool, kegSize: "half_bbl", qty: 2, fromBinId: s.bin, toBinId: s.to.binId },
      { skuId: s.skuId, qty: 2, fromBinId: s.bin, toBinId: s.to.binId },
    ];
    for (const line of lines) {
      const { transferId } = await runCommand("create_stock_transfer", { fromLocationId: s.from.id, toLocationId: s.to.id, lines: [line] }, s.ctx) as { transferId: string };
      const detail = await runCommand("get_stock_transfer", { transferId }, s.ctx) as { lines: { materials: { name: string; base_uom: string } | null }[] };
      if ("materialId" in line) expect(detail.lines[0].materials).toEqual({ name: "Salt", base_uom: "lb" });
      const { data: stored } = await admin.from("stock_transfer_lines").select("id").eq("transfer_id", transferId).single();
      await runCommand("record_stock_transfer_pick", { transferId, picks: [{ lineId: stored!.id, qty: 2 }] }, s.ctx);
      // after the pick, half the stock leaves the source bin
      await runCommand("move_stock_bin", { ...line, qty: 1, toBinId: s.bins[1].id }, s.ctx);
      const before = await ledgers(s.b.id);
      await expect(runCommand("receive_stock_transfer", { transferId, lines: [{ lineId: stored!.id, qty: 2 }] }, s.ctx)).rejects.toMatchObject({ code: "bad_request", status: 400 });
      expect(await ledgers(s.b.id)).toEqual(before);
      expect((await admin.from("stock_transfers").select("status").eq("id", transferId).single()).data!.status).toBe("picked");
    }
  });
});

// #487: a pick of 999 from an empty bin marked the transfer picked, and the
// transfer could then be neither received nor cancelled.
it("record_stock_transfer_pick refuses more than the source bin holds", async () => {
  const b = await makeBrewery(), ctx = await makeStaffCtx(b.id, "warehouse");
  const from = await seedLocation(b.id, { name: "Main Warehouse", uses: ["warehouse"] });
  const to = await seedLocation(b.id, { name: "Taproom", uses: ["taproom"] });
  const { skuId } = await seedCatalog(b.id);
  const { data: pool } = await admin.from("keg_pools").insert({ brewery_id: b.id, name: "Owned", kind: "owned" }).select().single();
  const { transferId } = await runCommand("create_stock_transfer", {
    fromLocationId: from.id, toLocationId: to.id,
    lines: [
      { skuId, qty: 999, fromBinId: from.binId, toBinId: to.binId },
      { kegPoolId: pool!.id, kegSize: "half_bbl", qty: 4, fromBinId: from.binId, toBinId: to.binId },
    ],
  }, ctx) as { transferId: string };
  const { data: lines } = await admin.from("stock_transfer_lines").select("id, sku_id").eq("transfer_id", transferId);
  const skuLine = lines!.find((l) => l.sku_id)!.id, kegLine = lines!.find((l) => !l.sku_id)!.id;

  await expect(runCommand("record_stock_transfer_pick", { transferId, picks: [{ lineId: skuLine, qty: 999 }] }, ctx))
    .rejects.toMatchObject({ code: "bad_request", status: 400 });
  await expect(runCommand("record_stock_transfer_pick", { transferId, picks: [{ lineId: kegLine, qty: 1 }] }, ctx))
    .rejects.toMatchObject({ code: "bad_request", status: 400 });
  const { data: still } = await admin.from("stock_transfers").select("status").eq("id", transferId).single();
  expect(still!.status).toBe("submitted");
  expect((await admin.from("stock_transfer_lines").select("qty_picked").eq("transfer_id", transferId)).data!.every((l) => l.qty_picked === null)).toBe(true);

  await runCommand("record_movement", { skuId, locationId: from.id, binId: from.binId, qty: 5, type: "opening_balance" }, ctx);
  await admin.from("keg_events").insert({ brewery_id: b.id, pool_id: pool!.id, keg_size: "half_bbl", location_id: from.id, bin_id: from.binId, qty: 4, reason: "acquired", created_by: ctx.userId });
  await expect(runCommand("record_stock_transfer_pick", { transferId, picks: [{ lineId: skuLine, qty: 6 }] }, ctx))
    .rejects.toMatchObject({ code: "bad_request", status: 400 });
  await runCommand("record_stock_transfer_pick", { transferId, picks: [{ lineId: skuLine, qty: 5 }, { lineId: kegLine, qty: 4 }] }, ctx);
  const { data: picked } = await admin.from("stock_transfers").select("status").eq("id", transferId).single();
  expect(picked!.status).toBe("picked");
});

// #487: the pick asks the same helper the receipt does, so a pick that passes
// is receivable: every lot counts at the pick (lots are chosen at receipt),
// and lines drawing the same stock from one bin are summed.
it("a pick that passes the source-bin check is receivable; lines sharing a bin count together", async () => {
  const b = await makeBrewery(), ctx = await makeStaffCtx(b.id, "warehouse");
  const from = await seedLocation(b.id, { name: "WH", uses: ["warehouse"] });
  const to = await seedLocation(b.id, { name: "Storage", uses: ["storage"] });
  const { data: malt } = await admin.from("materials").insert({ brewery_id: b.id, name: "Malt", category: "malt", base_uom: "lb", purchase_uom: "lb", lot_tracked: true }).select().single();
  const { data: lots } = await admin.from("material_lots").insert([
    { brewery_id: b.id, material_id: malt!.id, lot_code: "M1" }, { brewery_id: b.id, material_id: malt!.id, lot_code: "M2" },
  ]).select().order("lot_code");
  const [m1, m2] = lots!.map((l) => l.id);
  expect((await admin.from("material_movements").insert([m1, m2].map((lot_id) => (
    { brewery_id: b.id, material_id: malt!.id, location_id: from.id, bin_id: from.binId, lot_id, qty: 2, type: "opening_balance", created_by: ctx.userId })))).error).toBeNull();
  const line = { materialId: malt!.id, fromBinId: from.binId, toBinId: to.binId };
  const { transferId } = await runCommand("create_stock_transfer", { fromLocationId: from.id, toLocationId: to.id, lines: [{ ...line, qty: 3 }, { ...line, qty: 2 }] }, ctx) as { transferId: string };
  const { data: stored } = await admin.from("stock_transfer_lines").select("id, qty").eq("transfer_id", transferId).order("qty", { ascending: false });
  const [three, two] = stored!.map((l) => l.id);

  // each line fits the bin's 4 on its own; together they do not
  await expect(runCommand("record_stock_transfer_pick", { transferId, picks: [{ lineId: three, qty: 3 }, { lineId: two, qty: 2 }] }, ctx))
    .rejects.toMatchObject({ code: "bad_request", status: 400 });
  await runCommand("record_stock_transfer_pick", { transferId, picks: [{ lineId: three, qty: 3 }] }, ctx);
  // a later pick counts the lines already picked
  await expect(runCommand("record_stock_transfer_pick", { transferId, picks: [{ lineId: two, qty: 2 }] }, ctx)).rejects.toMatchObject({ code: "bad_request", status: 400 });
  await runCommand("record_stock_transfer_pick", { transferId, picks: [{ lineId: two, qty: 1 }] }, ctx);

  // the picked 3 + 1 spans both lots, and receives from them
  await runCommand("receive_stock_transfer", { transferId, lines: [
    { lineId: three, qty: 3, sources: [{ lotId: m1, qty: 2 }, { lotId: m2, qty: 1 }] },
    { lineId: two, qty: 1, sources: [{ lotId: m2, qty: 1 }] },
  ] }, ctx);
  expect((await admin.from("stock_transfers").select("status").eq("id", transferId).single()).data!.status).toBe("received");
  const { data: left } = await admin.from("material_movements").select("qty").eq("material_id", malt!.id).eq("bin_id", from.binId);
  expect(left!.reduce((n, r) => n + Number(r.qty), 0)).toBe(0);
});
