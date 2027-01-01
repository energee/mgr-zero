// tests/commands-today.test.ts — Today reasons: role/assignment visibility,
// brewery-local due dates, cadence, source versions, safe labels/hrefs, and the
// live-reason gate that keeps unshipped destinations out of both readers.
import { beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { orderLineBaseline, admin, asUser, channelId, DB, ins, makeBrewery, makeCustomerUser, makeStaff, makeStaffCtx, priceSku, seedCatalog } from "./helpers"
import { runCommand, type Ctx as CommandCtx } from "@/lib/commands/registry";
import type { TodayItem } from "@/lib/commands/today";
import { docNo } from "@/lib/mgr/doc-no";
import type { WorkRow } from "@/lib/commands/landings";
import "@/lib/commands/all";

const sql = new pg.Pool({ connectionString: DB });

type Ctx = Awaited<ReturnType<typeof makeStaffCtx>>;
let b: { id: string }, adminCtx: Ctx, sales: Ctx, warehouse: Ctx, brewer: Ctx;
let customerId: string, shipToId: string, whId: string, whBinId: string, skuId: string;

async function createOrder(requested: string | null, submit = false, confirm = false) {
  const { data, error } = await adminCtx.db.rpc("create_order", { p_request_id: crypto.randomUUID(),
    p_brewery: b.id, p_kind: "wholesale", p_customer: customerId, p_ship_to: shipToId,
    p_from_location: whId, p_to_location: null, p_requested: requested, p_po: null, p_note: null,
    p_lines: [{ sku_id: skuId, qty: 1 }],
  });
  if (error) throw error;
  const id = (data as { order_id: string }).order_id;
  if (submit) await adminCtx.db.rpc("submit_order", { p_request_id: crypto.randomUUID(), p_order: id });
  if (confirm) await adminCtx.db.rpc("confirm_order", { p_request_id: crypto.randomUUID(), p_order: id });
  return id;
}

const today = (ctx: CommandCtx, now: string) => runCommand("get_today", { now }, ctx) as Promise<TodayItem[]>;
const depositCents = async (orderId: string) => {
  const { data } = await adminCtx.db.from("order_deposit_lines").select("amount_cents").eq("order_id", orderId);
  return (data ?? []).reduce((sum, d) => sum + (d.amount_cents ?? 0), 0);
};

beforeAll(async () => {
  b = await makeBrewery();
  [adminCtx, sales, warehouse, brewer] = await Promise.all([
    makeStaffCtx(b.id, "admin"), makeStaffCtx(b.id, "sales"), makeStaffCtx(b.id, "warehouse"), makeStaffCtx(b.id, "brewer"),
  ]);
  whId = (await ins("locations", { brewery_id: b.id, name: "WH", uses: ["warehouse"] })).id;
  whBinId = (await ins("bins", { brewery_id: b.id, location_id: whId, name: "Cold" })).id;
  const brand = await ins("brands", { brewery_id: b.id, name: "IPA" });
  const format = await ins("formats", { brewery_id: b.id, name: "1/2 bbl keg", basis: "packaged", package_type: "keg", keg_size: "half_bbl", bbl_per_unit: 0.5 });
  skuId = (await ins("skus", { brewery_id: b.id, brand_id: brand.id, format_id: format.id, name: "IPA 1/2bbl" })).id;
  customerId = (await ins("customers", { brewery_id: b.id, name: "Secret Bar LLC", type: "retailer", state: "PA", sale_channel_id: await channelId(b.id, "Wholesale") })).id;
  await priceSku(b.id, { saleChannelId: await channelId(b.id, "Wholesale"), brandId: brand.id, formatId: format.id, cents: 12000 });
  shipToId = (await ins("ship_tos", { brewery_id: b.id, customer_id: customerId, label: "m", address1: "1", city: "P", state: "PA", zip: "19100" })).id;
  await ins("inventory_movements", { brewery_id: b.id, sku_id: skuId, location_id: whId, bin_id: whBinId, qty: 100, type: "opening_balance", created_by: adminCtx.userId });
});

describe("get_today (registered reader)", () => {
  it("shows submitted orders to sales/admin and picks due to warehouse/admin with brewery-local due dates", async () => {
    const submitted = await createOrder("2026-09-05", true);
    const confirmed = await createOrder("2026-09-05", true, true);
    const noon = "2026-09-05T12:00:00Z";

    const forSales = await today(sales, noon);
    expect(forSales.map((i) => [i.reason, i.subjectId])).toEqual([["submitted_order", submitted]]);
    expect(forSales[0].detail).toBe("submitted · ships Sep 5, 2026");
    // The order page's amount before tax: 1 keg at the captured 12000 cents plus its returnable deposit.
    expect(forSales[0].amountCents).toBe(12000 + (await depositCents(submitted)));
    const forWarehouse = await today(warehouse, noon);
    expect(forWarehouse.map((i) => [i.reason, i.subjectId])).toEqual([["pick_due", confirmed]]);
    expect((await today(adminCtx, noon)).map((i) => i.reason).sort()).toEqual(["pick_due", "submitted_order"]);
    expect(await today(brewer, noon)).toEqual([]);

    // America/New_York: 2026-09-05 begins at 04:00Z. Not due at 03:00Z, due at 05:00Z.
    expect((await today(warehouse, "2026-09-05T03:00:00Z")).map((i) => i.reason)).toEqual([]);
    expect((await today(warehouse, "2026-09-05T05:00:00Z")).map((i) => i.reason)).toEqual(["pick_due"]);
    expect(forWarehouse[0].dueAt).toBe("2026-09-05T04:00:00+00:00");
  });

  it("shows both sales and warehouse work once to a member holding both roles", async () => {
    const combined = await makeStaffCtx(b.id, ["sales", "warehouse"]);
    const submitted = await createOrder("2026-09-05", true);
    const confirmed = await createOrder("2026-09-05", true, true);
    const ownRows = (await today(combined, "2026-09-05T12:00:00Z"))
      .filter((item) => item.subjectId === submitted || item.subjectId === confirmed);
    expect(ownRows.map((item) => [item.reason, item.subjectId]).sort())
      .toEqual([["pick_due", confirmed], ["submitted_order", submitted]]);
  });

  it("keeps an undated confirmed order always pick due, after dated work (#820)", async () => {
    const dated = await createOrder("2026-09-05", true, true);
    const id = await createOrder(null, true, true);
    const item = (await today(warehouse, "2000-01-01T00:00:00Z")).find((i) => i.subjectId === id);
    expect(item).toMatchObject({
      reason: "pick_due", subjectType: "order", subjectId: id, dueAt: null,
      detail: "pick due · no ship date", href: `/orders/${id}/pick`,
      recipientRoles: ["admin", "warehouse"],
    });
    expect((await today(adminCtx, "2000-01-01T00:00:00Z")).find((i) => i.subjectId === id)).toEqual(item);
    for (const ctx of [sales, brewer]) {
      expect((await today(ctx, "2026-09-05T12:00:00Z")).find((i) => i.subjectId === id)).toBeUndefined();
    }
    const picks = (await today(warehouse, "2026-09-05T12:00:00Z")).filter((i) => i.reason === "pick_due");
    expect(picks.find((i) => i.subjectId === dated)?.dueAt).toBe("2026-09-05T04:00:00+00:00");
    expect(picks.findIndex((i) => i.subjectId === dated)).toBeLessThan(picks.findIndex((i) => i.subjectId === id));
    expect(picks.at(-1)?.subjectId).toBe(id);
    const work = await runCommand("list_work", {}, warehouse) as WorkRow[];
    expect(work.find((r) => r.href === `/orders/${id}/pick`)).toMatchObject({
      kind: "orders", verb: "Pick", dueAt: null, detail: "pick due · no ship date",
    });
  });

  it("keeps customer names out of safe labels and chat; Today alone gets the name (#1512)", async () => {
    const id = await createOrder("2026-09-06", true);
    const item = (await today(sales, "2026-09-06T12:00:00Z")).find((i) => i.subjectId === id)!;
    expect(item.safeLabel).toMatch(/^ORD-\d{4,}$/);
    expect(item.customerName).toBe("Secret Bar LLC");
    expect(JSON.stringify({ ...item, customerName: null })).not.toMatch(/Secret Bar/);
    // The chat scan feeds Slack payloads: it never carries the customer.
    const scanned = (await sql.query("select safe_label, customer_name from public.scan_chat_today_candidates($1, $2) where subject_id = $3", [b.id, "2026-09-06T12:00:00Z", id])).rows;
    expect(scanned).toEqual([{ safe_label: item.safeLabel, customer_name: null }]);
    // Today opens the page that does the work: Review and confirm (#1503).
    expect(item.href).toBe(`/orders/${id}/confirm`);
    expect(item.subjectType).toBe("order");
    expect(item.recipientRoles).toEqual(["admin", "sales"]);
    expect(item.assignedUserId).toBeNull();
  });

  it("names the taproom an order goes to at every step on Today and Work, never in chat (#2754)", async () => {
    const taproom = await ins("locations", { brewery_id: b.id, name: "Riverside Garden Bar", uses: ["taproom"] });
    const { order_id: id } = await runCommand("create_order", { kind: "taproom_transfer", fromLocationId: whId, toLocationId: taproom.id, lines: [{ skuId, qty: 2 }] }, adminCtx) as { order_id: string };
    const party = "Taproom transfer to Riverside Garden Bar";
    async function named(ctx: Ctx, reason: TodayItem["reason"]) {
      const item = (await today(ctx, new Date().toISOString())).find((i) => i.subjectId === id);
      expect(item).toMatchObject({ reason, customerName: party, amountCents: null });
      expect(item!.safeLabel).toMatch(/^ORD-\d{4,}$/);
      expect((await runCommand("list_work", {}, ctx) as WorkRow[]).find((row) => row.id === id)).toMatchObject({ customerName: party });
      const scanned = (await sql.query("select safe_label, customer_name from public.scan_chat_today_candidates($1, now()) where subject_id = $2", [b.id, id])).rows;
      expect(scanned.filter((row) => row.customer_name !== null || row.safe_label !== item!.safeLabel)).toEqual([]);
    }
    await runCommand("submit_order", { orderId: id }, adminCtx);
    await named(sales, "submitted_order");
    // A role that cannot read orders still gets its own Today.
    expect((await today(brewer, new Date().toISOString())).some((i) => i.subjectId === id)).toBe(false);
    await runCommand("confirm_order", { orderId: id }, adminCtx);
    await named(warehouse, "pick_due");
    const { data: line } = await admin.from("order_lines").select("id").eq("order_id", id).single();
    expect((await adminCtx.db.rpc("record_pick", { p_order: id, p_picks: [{ line_id: line!.id, qty_picked: 2 }], p_request_id: crypto.randomUUID() })).error).toBeNull();
    await named(warehouse, "ship_due");
    expect((await adminCtx.db.rpc("adjust_order_lines", { p_order: id, p_expected_lines: orderLineBaseline(id), p_lines: [{ sku_id: skuId, qty: 1 }], p_reason_code: "customer_request", p_reason: "cut", p_request_id: crypto.randomUUID() })).error).toBeNull();
    await named(warehouse, "restock_due");
  });

  it("labels order numbers past four digits in full, like docNo (#474)", async () => {
    // Postgres lpad truncates: lpad('12345', 4, '0') is '1234', another order's label.
    await sql.query(
      "insert into brewery_counters (brewery_id, key, next) values ($1, 'order', 12345) on conflict (brewery_id, key) do update set next = 12345",
      [b.id],
    );
    const id = await createOrder("2026-09-06", true);
    const item = (await today(sales, "2026-09-06T12:00:00Z")).find((i) => i.subjectId === id)!;
    expect(item.safeLabel).toBe(docNo("ORD", 12345, ""));
    expect(item.safeLabel).toBe("ORD-12345");
  });

  it("changes the source version when relevant state changes", async () => {
    const id = await createOrder("2026-09-07", true);
    const before = (await today(sales, "2026-09-07T12:00:00Z")).find((i) => i.subjectId === id)!.sourceVersion;
    await admin.from("orders").update({ requested_ship_date: "2026-09-08" }).eq("id", id);
    const after = (await today(sales, "2026-09-08T12:00:00Z")).find((i) => i.subjectId === id)!.sourceVersion;
    expect(after).not.toBe(before);
    expect(before).toMatch(/^[0-9a-f]{32}$/);
  });

  it("shows restock_due to warehouse when needs_restock is set, including cancelled orders", async () => {
    const id = await createOrder("2026-09-07", true, true);
    const { data: line } = await admin.from("order_lines").select("id").eq("order_id", id).single();
    await adminCtx.db.rpc("record_pick", {
      p_order: id, p_picks: [{ line_id: line!.id, qty_picked: 1 }], p_request_id: crypto.randomUUID(),
    });
    await adminCtx.db.rpc("adjust_order_lines", { p_order: id, p_expected_lines: orderLineBaseline(id), p_lines: [{ sku_id: skuId, qty: 1 }], p_reason_code: "customer_request", p_reason: "cut", p_request_id: crypto.randomUUID(), });
    // adjust after pick sets needs_restock; cancel must keep it
    await adminCtx.db.rpc("cancel_order", { p_order: id, p_reason: "customer dropped", p_request_id: crypto.randomUUID() });
    const rows = await today(warehouse, "2026-09-07T12:00:00Z");
    const restock = rows.find((i) => i.reason === "restock_due" && i.subjectId === id);
    expect(restock).toBeDefined();
    expect(restock!.href).toBe(`/orders/${id}/restock`);
    expect(restock!.recipientRoles).toEqual(["admin", "warehouse"]);
    expect(await today(sales, "2026-09-07T12:00:00Z")).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ reason: "restock_due", subjectId: id })]),
    );
  });

  it("a dated picked order raised after pick shows pick_due and no restock_due (#811)", async () => {
    const id = await createOrder("2026-09-07", true, true);
    const { data: line } = await admin.from("order_lines").select("id").eq("order_id", id).single();
    await adminCtx.db.rpc("record_pick", { p_order: id, p_picks: [{ line_id: line!.id, qty_picked: 1 }], p_request_id: crypto.randomUUID() });
    const adjusted = await adminCtx.db.rpc("adjust_order_lines", { p_order: id, p_expected_lines: orderLineBaseline(id), p_lines: [{ sku_id: skuId, qty: 3 }], p_reason_code: "customer_request", p_reason: "raise", p_request_id: crypto.randomUUID() });
    expect(adjusted.error).toBeNull();
    const rows = (await today(warehouse, "2026-09-07T12:00:00Z")).filter((i) => i.subjectId === id);
    expect(rows.map((i) => i.reason)).toEqual(["pick_due"]);
  });

  it("marks a pick row changed after pick until the changed lines are counted again (#811)", async () => {
    const plain = await createOrder("2026-09-07", true, true);
    const id = await createOrder("2026-09-07", true, true);
    const { data: line } = await admin.from("order_lines").select("id").eq("order_id", id).single();
    const pick = (qty: number) => adminCtx.db.rpc("record_pick", { p_order: id, p_picks: [{ line_id: line!.id, qty_picked: qty }], p_request_id: crypto.randomUUID() });
    await pick(1);
    const adjusted = await adminCtx.db.rpc("adjust_order_lines", { p_order: id, p_expected_lines: orderLineBaseline(id), p_lines: [{ sku_id: skuId, qty: 3 }], p_reason_code: "customer_request", p_reason: "raise", p_request_id: crypto.randomUUID() });
    expect(adjusted.error).toBeNull();
    const rows = async () => (await today(warehouse, "2026-09-07T12:00:00Z")).filter((i) => i.reason === "pick_due");
    expect((await rows()).find((i) => i.subjectId === id)?.detail).toBe("pick due · ships Sep 7, 2026 · changed after pick");
    expect((await rows()).find((i) => i.subjectId === plain)?.detail).toBe("pick due · ships Sep 7, 2026");
    expect((await pick(3)).error).toBeNull();
    expect((await rows()).find((i) => i.subjectId === id)).toBeUndefined();
  });

  it("moves a short-picked order to ship_due and says it was picked short", async () => {
    const id = await createOrder("2026-09-07", true, true);
    const { data: line } = await admin.from("order_lines").select("id").eq("order_id", id).single();
    const pick = async (qty: number) => {
      const { error } = await adminCtx.db.rpc("record_pick", { p_order: id, p_picks: [{ line_id: line!.id, qty_picked: qty }], p_request_id: crypto.randomUUID() });
      expect(error).toBeNull();
      return (await today(warehouse, "2026-09-07T12:00:00Z")).filter((i) => i.subjectId === id).map((i) => [i.reason, i.detail]);
    };
    expect(await pick(0)).toEqual([["ship_due", "ship due · ships Sep 7, 2026 · picked short"]]);
    expect(await pick(1)).toEqual([["ship_due", "ship due · ships Sep 7, 2026"]]);
    // An old picked order with an uncounted line: Ship refuses it, so it stays on Pick.
    await sql.query("update order_lines set qty_picked = null where id = $1", [line!.id]);
    expect((await today(warehouse, "2026-09-07T12:00:00Z")).filter((i) => i.subjectId === id).map((i) => i.reason)).toEqual(["pick_due"]);
  });

  it("moves a fully picked order from pick_due to ship_due until it ships (#1514)", async () => {
    const id = await createOrder("2026-09-07", true, true);
    const { data: line } = await admin.from("order_lines").select("id").eq("order_id", id).single();
    await adminCtx.db.rpc("record_pick", { p_order: id, p_picks: [{ line_id: line!.id, qty_picked: 1 }], p_request_id: crypto.randomUUID() });
    const rows = async (ctx: CommandCtx) => (await today(ctx, "2026-09-07T12:00:00Z")).filter((i) => i.subjectId === id);
    expect(await rows(warehouse)).toEqual([expect.objectContaining({
      reason: "ship_due", href: `/orders/${id}/ship`, detail: "ship due · ships Sep 7, 2026", recipientRoles: ["admin", "warehouse"],
    })]);
    expect(await rows(sales)).toEqual([]);
    await sql.query("update orders set status = 'shipped' where id = $1", [id]);
    expect(await rows(warehouse)).toEqual([]);
  });

  it("rejects customers", async () => {
    const customerUser = await makeCustomerUser(customerId);
    const ctx = { db: await asUser(customerUser.email), userId: customerUser.id, breweryId: b.id, roles: ["customer" as const], customerId };
    await expect(today(ctx, "2026-09-05T12:00:00Z")).rejects.toThrow(/permission/i);
  });

  it("does not leak another brewery's work", async () => {
    const other = await makeStaffCtx((await makeBrewery()).id, "admin");
    expect(await today(other, "2026-09-05T12:00:00Z")).toEqual([]);
  });
});

it("shows pending packaging and ingredient turns only to production roles, not the Reading page or Slack", async () => {
  const tenant = await makeBrewery();
  const [owner, production, salesOnly, warehouseOnly, taproomOnly, mixed, otherTenant] = await Promise.all([
    makeStaffCtx(tenant.id, "admin"), makeStaffCtx(tenant.id, "brewer"),
    makeStaffCtx(tenant.id, "sales"), makeStaffCtx(tenant.id, "warehouse"),
    makeStaffCtx(tenant.id, "taproom"), makeStaffCtx(tenant.id, ["sales", "brewer"]),
    makeStaffCtx((await makeBrewery()).id, "admin"),
  ]);
  const catalog = await seedCatalog(tenant.id);
  const vessel = await runCommand("upsert_vessel", { name: "Pending FV", kind: "fermenter", capacityBbl: 15 }, owner) as { id: string };
  const batch = await runCommand("schedule_batch", {
    intendedBrandId: catalog.brandId, plannedOn: "2026-09-01", plannedBbl: 10.125,
  }, production) as { id: string };
  const brewed = await runCommand("record_brew_day", {
    batchId: batch.id, vesselId: vessel.id, initialBbl: 10.125,
    brewedOn: "2026-09-01", ingredientsPending: true,
  }, production) as { occupancy: { id: string }; record: { id: string } };
  await runCommand("release_tank_for_packaging", {
    occupancyId: brewed.occupancy.id, emptiedOn: "2026-09-02", confirmInTankBbl: 10.125,
  }, production);
  const now = "2026-09-03T12:00:00Z";
  for (const actor of [owner, production, mixed]) {
    const [ingredients, pending] = await today(actor, now);
    expect(ingredients).toMatchObject({
      reason: "ingredients_pending", subjectType: "brew_record", subjectId: brewed.record.id,
      href: `/batches/${batch.id}`, detail: "Turn 1 · brewed Sep 1, 2026",
      customerName: null, amountCents: null, dueAt: null, recipientRoles: ["admin", "brewer"],
    });
    expect(pending).toMatchObject({
      reason: "packaging_pending", subjectType: "occupancy", subjectId: brewed.occupancy.id,
      safeLabel: "Pending FV", href: "/packaging#pending-reconciliation",
      customerName: null, amountCents: null, dueAt: null, recipientRoles: ["admin", "brewer"],
    });
    expect(pending.detail).toContain("10.125 bbl");
    expect(pending.detail).toContain("Sep 2, 2026");
    expect(await runCommand("list_work", {}, actor)).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "batches", href: pending.href, verb: "Reconcile packaging" }),
      expect.objectContaining({ kind: "batches", id: brewed.record.id, href: ingredients.href,
        verb: "Reconcile ingredients", detail: "Ingredients pending · Turn 1 · brewed Sep 1, 2026" }),
    ]));
  }
  for (const actor of [salesOnly, warehouseOnly, taproomOnly, otherTenant]) expect(await today(actor, now)).toEqual([]);
  expect(await runCommand("get_today", { now, occupancyId: brewed.occupancy.id }, production)).toEqual([]);
  const scanned = await sql.query("select * from public.scan_chat_today_candidates($1, $2)", [tenant.id, now]);
  expect(scanned.rows).toEqual([]);
});

it("lists planned brews and open runs from the start of their brewery day for production roles only", async () => {
  const tenant = await makeBrewery();
  const [owner, production, salesOnly, warehouseOnly, otherTenant] = await Promise.all([
    makeStaffCtx(tenant.id, "admin"), makeStaffCtx(tenant.id, "brewer"),
    makeStaffCtx(tenant.id, "sales"), makeStaffCtx(tenant.id, "warehouse"),
    makeStaffCtx((await makeBrewery()).id, "admin"),
  ]);
  const { brandId } = await seedCatalog(tenant.id);
  const vessel = await ins("vessels", { brewery_id: tenant.id, name: "FV1", kind: "fermenter", capacity_bbl: 15 });
  const brew = (row = {}) => ins("batches", { brewery_id: tenant.id, planned_on: "2026-09-05", planned_bbl: 10, created_by: owner.userId, ...row });
  const planned = await brew();
  await brew({ cancelled_at: "2026-09-03T14:00:00Z" });
  const batch = await brew({ intended_brand_id: brandId, planned_on: "2026-09-01", brewed_on: "2026-09-01" });
  const occupancy = await ins("vessel_occupancies", { brewery_id: tenant.id, vessel_id: vessel.id, batch_id: batch.id, started_at: "2026-09-04T00:00:00Z" });
  const plan = (row = {}) => ins("packaging_runs", { brewery_id: tenant.id, brand_id: brandId, planned_on: "2026-09-05", created_by: owner.userId, ...row });
  const waiting = await plan();
  const started = await plan({ occupancy_id: occupancy.id, started_at: "2026-09-05T14:00:00Z" });
  await plan({ occupancy_id: occupancy.id, started_at: "2026-09-05T14:00:00Z", closed_at: "2026-09-05T18:00:00Z", bbl_drawn: 1 });
  await plan({ cancelled_at: "2026-09-05T14:00:00Z" });
  const runs = async (ctx: CommandCtx, now: string) => (await today(ctx, now)).filter((i) => i.reason === "packaging_overdue");

  const brews = async (ctx: CommandCtx, now: string) => (await today(ctx, now)).filter((i) => i.reason === "brew_due");
  const before = "2026-09-05T03:59:59Z";
  expect(await runs(production, before)).toEqual([]);
  expect(await brews(production, before)).toEqual([]);
  const late = "2026-09-06T04:00:00Z";
  for (const actor of [owner, production]) {
    for (const now of ["2026-09-05T04:00:00Z", late]) {
      expect(await brews(actor, now)).toMatchObject([{
        subjectType: "batch", subjectId: planned.id, href: `/batches/${planned.id}`,
        safeLabel: expect.stringMatching(/^B-\d+ · No brand yet$/), dueAt: "2026-09-05T04:00:00+00:00",
      }]);
      expect((await runs(actor, now)).map((i) => i.subjectId).sort()).toEqual([waiting.id, started.id].sort());
    }
    const rows = await runs(actor, late);
    expect(rows.find((i) => i.subjectId === waiting.id)).toMatchObject({
      subjectType: "packaging_run", href: `/packaging/${waiting.id}`, detail: "planned Sep 5, 2026 · not started",
      safeLabel: expect.stringMatching(/^RUN-\d{4} · /), dueAt: "2026-09-05T04:00:00+00:00", recipientRoles: ["admin", "brewer"],
      customerName: null, amountCents: null,
    });
    expect(rows.find((i) => i.subjectId === started.id)?.detail).toBe("planned Sep 5, 2026 · started, not closed");
  }
  for (const actor of [salesOnly, warehouseOnly, otherTenant]) {
    expect(await runs(actor, late)).toEqual([]);
    expect(await brews(actor, late)).toEqual([]);
  }
  expect(await runCommand("list_work", {}, production)).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: "runs", id: waiting.id, href: `/packaging/${waiting.id}`, verb: "View run" }),
    expect.objectContaining({ kind: "batches", id: planned.id, batchId: planned.id, href: `/batches/${planned.id}`, verb: "View batch" }),
  ]));
  // During a migration-first rollout or rollback, the old app can render only late runs.
  const legacy = (now: string) => production.db.rpc("get_late_work_items", { p_brewery: tenant.id, p_now: now });
  expect((await legacy("2026-09-05T04:00:00Z")).data).toEqual([]);
  expect((await legacy(late)).data).toMatchObject([
    { reason: "packaging_overdue", subject_id: waiting.id },
    { reason: "packaging_overdue", subject_id: started.id },
  ]);
  // Slack's scan and the shared reader never carry production plans.
  expect((await sql.query("select * from public.scan_chat_today_candidates($1, $2) where reason in ('packaging_overdue', 'brew_due')", [tenant.id, late])).rows).toEqual([]);
  expect((await production.db.rpc("get_today_items", { p_brewery: tenant.id, p_now: late })).data?.map((row) => (row as { reason: string }).reason)).not.toContain("packaging_overdue");
  // Another brewery's staff get nothing from the read itself.
  expect((await otherTenant.db.rpc("get_late_work_items", { p_brewery: tenant.id, p_now: late })).data).toEqual([]);
  expect((await otherTenant.db.rpc("get_due_work_items", { p_brewery: tenant.id, p_now: late })).data).toEqual([]);

  // Once its tank is released to reconciliation, the pending packaging row stands for the run.
  await sql.query("update vessel_occupancies set ended_at = $2, packaging_pending_on = '2026-09-06' where id = $1", [occupancy.id, late]);
  expect((await runs(production, late)).map((i) => i.subjectId)).toEqual([waiting.id]);
});

describe("today candidates (shared projection) and internal scan", () => {
  // An open occupancy whose last reading is older than the brewery cadence, so
  // today_candidates emits fermentation_reading_overdue for it. Each test that
  // asserts on one builds its own, so either runs alone.
  async function overdueOccupancy(vesselName: string, kind = "fermenter") {
    const vessel = await ins("vessels", { brewery_id: b.id, name: vesselName, kind, capacity_bbl: 15 });
    const brand = await ins("brands", { brewery_id: b.id, name: `Hazy ${vesselName}` });
    const batch = await ins("batches", { brewery_id: b.id, intended_brand_id: brand.id, planned_on: "2026-09-01", brewed_on: "2026-09-01", planned_bbl: 15, created_by: adminCtx.userId });
    const occupancy = await ins("vessel_occupancies", { brewery_id: b.id, vessel_id: vessel.id, batch_id: batch.id, started_at: "2026-09-04T00:00:00Z" });
    await ins("fermentation_readings", { brewery_id: b.id, batch_id: batch.id, occupancy_id: occupancy.id, at: "2026-09-04T06:00:00Z", created_by: adminCtx.userId });
    return occupancy.id;
  }

  it("finds an overdue tank beyond the first 1,000 tasks without widening access", async () => {
    const occupancyId = await overdueOccupancy("FV-LATE");
    const otherOccupancyId = await overdueOccupancy("FV-OTHER");
    const { rows } = await sql.query<{ id: string }>(`insert into public.orders
      (brewery_id, status, customer_id, ship_to_id, from_location_id, sale_channel_id, created_by, requested_ship_date)
      select $1, 'submitted', $2, $3, $4, (select sale_channel_id from public.customers where id = $2), $5, '2026-09-01'
      from generate_series(1, 1000) returning id`, [b.id, customerId, shipToId, whId, adminCtx.userId]);
    try {
      const input = { occupancyId, now: "2026-09-05T12:00:00Z" };
      expect(await runCommand("get_today", input, adminCtx)).toEqual([
        expect.objectContaining({ reason: "fermentation_reading_overdue", subjectId: occupancyId }),
      ]);
      expect(await runCommand("get_today", input, sales)).toEqual([]);
      const allReadings = await runCommand("get_today", { now: input.now, readingsOnly: true }, adminCtx) as TodayItem[];
      expect(allReadings.map(item => item.subjectId)).toEqual(expect.arrayContaining([occupancyId, otherOccupancyId]));
      expect(allReadings.every(item => item.reason === "fermentation_reading_overdue")).toBe(true);
      expect(await runCommand("get_today", { now: input.now, readingsOnly: true }, sales)).toEqual([]);
      expect(await runCommand("get_today", { ...input, now: "2026-09-05T05:59:00Z" }, brewer)).toEqual([]);
    } finally {
      await sql.query("delete from public.orders where brewery_id = $1 and id = any($2::uuid[])", [b.id, rows.map(row => row.id)]);
    }
  });

  it("never calls a brite tank's reading overdue, on Today, the vessel page or Slack: gravity is read in the fermenter", async () => {
    const brite = await overdueOccupancy("BT-LATE", "brite");
    const barrel = await overdueOccupancy("BRL-LATE", "barrel");
    const now = "2026-09-10T12:00:00Z";
    const readings = (await today(brewer, now)).filter((i) => i.reason === "fermentation_reading_overdue").map((i) => i.subjectId);
    expect(readings).toContain(barrel);
    expect(readings).not.toContain(brite);
    const scoped = await runCommand("get_today", { now, readingsOnly: true }, brewer) as TodayItem[];
    expect(new Set(scoped.map(item => item.subjectId))).toEqual(new Set(readings));
    expect(await runCommand("get_today", { now, occupancyId: brite }, brewer)).toEqual([]);
    const scanned = (await sql.query("select subject_id from public.scan_chat_today_candidates($1, $2)", [b.id, now])).rows.map((r) => r.subject_id);
    expect(scanned).toContain(barrel);
    expect(scanned).not.toContain(brite);
  });

  it("derives delivery-next and fermentation-overdue rules once, honouring cadence", async () => {
    const driver = await makeStaff(b.id, "warehouse");
    const orderA = await createOrder("2026-09-05", true, true);
    const orderB = await createOrder("2026-09-05", true, true);
    const shipA = await ins("shipments", { brewery_id: b.id, order_id: orderA, created_by: adminCtx.userId });
    const shipB = await ins("shipments", { brewery_id: b.id, order_id: orderB, created_by: adminCtx.userId });
    const route = await ins("routes", { brewery_id: b.id, name: "Route A", delivery_date: "2026-09-05", driver_user_id: driver.id, departed_at: "2026-09-05T12:00:00Z" });
    await ins("deliveries", { brewery_id: b.id, route_id: route.id, shipment_id: shipA.id, stop_no: 1, delivered_at: "2026-09-05T13:00:00Z" });
    const stop2 = await ins("deliveries", { brewery_id: b.id, route_id: route.id, shipment_id: shipB.id, stop_no: 2 });

    const occupancyId = await overdueOccupancy("FV2");

    const rows = async () => (await sql.query(
      "select reason, subject_id, due_at, href, recipient_roles, assigned_user_id from private.today_candidates where brewery_id = $1 and (reason = 'delivery_next' or subject_id = $2)",
      [b.id, occupancyId],
    )).rows;
    const candidates = await rows();
    expect(candidates.find((r) => r.reason === "delivery_next")).toMatchObject({
      subject_id: stop2.id, href: `/work/deliveries/${stop2.id}`, recipient_roles: ["admin", "warehouse"], assigned_user_id: driver.id,
    });
    const overdue = candidates.find((r) => r.reason === "fermentation_reading_overdue")!;
    expect(overdue).toMatchObject({ subject_id: occupancyId, href: `/cellar/${occupancyId}/reading`, recipient_roles: ["admin", "brewer"] });
    expect(new Date(overdue.due_at).toISOString()).toBe("2026-09-05T06:00:00.000Z"); // last reading + 24 h

    await admin.from("breweries").update({ fermentation_reading_due_hours: 48 }).eq("id", b.id);
    expect(new Date((await rows()).find((r) => r.reason === "fermentation_reading_overdue")!.due_at).toISOString()).toBe("2026-09-06T06:00:00.000Z");
    await admin.from("breweries").update({ fermentation_reading_due_hours: 24 }).eq("id", b.id);
  });

  it("gates both readers to reasons whose MGR destinations exist", async () => {
    // Own every fixture the assertions below name — one order per live reason
    // plus an overdue vessel — so this test runs alone as well as in file order.
    const occupancyId = await overdueOccupancy("FV-GATE");
    await createOrder("2026-09-05", true);                    // submitted_order
    await createOrder("2026-09-05", true, true);              // pick_due
    const restocked = await createOrder("2026-09-05", true, true);
    const { data: line } = await admin.from("order_lines").select("id").eq("order_id", restocked).single();
    await adminCtx.db.rpc("record_pick", { p_order: restocked, p_picks: [{ line_id: line!.id, qty_picked: 1 }], p_request_id: crypto.randomUUID() });
    await adminCtx.db.rpc("adjust_order_lines", { p_order: restocked, p_expected_lines: orderLineBaseline(restocked), p_lines: [{ sku_id: skuId, qty: 1 }], p_reason_code: "customer_request", p_reason: "cut", p_request_id: crypto.randomUUID() });  // restock_due
    const picked = await createOrder("2026-09-05", true, true);
    const { data: pickedLine } = await admin.from("order_lines").select("id").eq("order_id", picked).single();
    await adminCtx.db.rpc("record_pick", { p_order: picked, p_picks: [{ line_id: pickedLine!.id, qty_picked: 1 }], p_request_id: crypto.randomUUID() });  // ship_due
    const shipped = await createOrder("2026-09-05", true, true);
    const ship = await ins("shipments", { brewery_id: b.id, order_id: shipped, created_by: adminCtx.userId });
    const gateRoute = await ins("routes", { brewery_id: b.id, name: "Gate", delivery_date: "2026-09-05", departed_at: "2026-09-05T12:00:00Z" });
    await ins("deliveries", { brewery_id: b.id, route_id: gateRoute.id, shipment_id: ship.id, stop_no: 1 });  // delivery_next

    const live = (await sql.query("select public.today_live_reasons() as r")).rows[0].r;
    expect(live).toEqual(["submitted_order", "pick_due", "restock_due", "delivery_next", "fermentation_reading_overdue", "invoice_question"]);
    const scanned = (await sql.query("select distinct reason from public.scan_chat_today_candidates($1, $2)", [b.id, "2026-09-10T12:00:00Z"])).rows.map((r) => r.reason).sort();
    expect(scanned).toEqual(["delivery_next", "fermentation_reading_overdue", "pick_due", "restock_due", "submitted_order"]);
    const reasons = new Set((await today(adminCtx, "2026-09-10T12:00:00Z")).map((i) => i.reason));
    // ship_due is Today-only, like refused_return: not a live reason, so chat never scans it (#1514).
    expect([...reasons].sort()).toEqual(["delivery_next", "fermentation_reading_overdue", "pick_due", "restock_due", "ship_due", "submitted_order"]);

    // The cellar reading page ships, so a brewer now sees the overdue vessel.
    // arrayContaining: other tests may leave further overdue vessels behind.
    const forBrewer = await today(brewer, "2026-09-10T12:00:00Z");
    expect(forBrewer.every((i) => i.reason === "fermentation_reading_overdue")).toBe(true);
    expect(forBrewer).toEqual(expect.arrayContaining([
      expect.objectContaining({ reason: "fermentation_reading_overdue", subjectId: occupancyId, href: `/cellar/${occupancyId}/reading` }),
    ]));
  });

  it("denies the internal scan to authenticated users", async () => {
    const { error } = await adminCtx.db.rpc("scan_chat_today_candidates", { p_brewery_id: b.id, p_now: "2026-09-10T12:00:00Z" });
    expect(error?.message).toMatch(/permission denied|not find the function/i);
  });
});

it("reads restock and refused-return work without scanning a 9,000-order history (#1645)", async () => {
  const client = await sql.connect();
  try {
    await client.query("begin");
    // Two years of closed deliveries, with only two restocks and one refusal.
    // Roll back the bulk fixture so other suites do not inherit its history.
    await client.query(`create temp table today_history on commit drop as
      select n, gen_random_uuid() order_id, gen_random_uuid() shipment_id,
        gen_random_uuid() delivery_id
      from generate_series(1, 9000) n`);
    await client.query(`insert into public.orders
      (id, brewery_id, status, customer_id, ship_to_id, from_location_id,
       sale_channel_id, created_by, needs_restock, created_at, shipped_at)
      select order_id, $1, case when n = 1 then 'cancelled'::public.order_status
        else 'shipped'::public.order_status end, $2, $3, $4,
        (select sale_channel_id from public.customers where id = $2), $5, n <= 2,
        now() - (n % 730) * interval '1 day', now() - (n % 730) * interval '1 day'
      from today_history`, [b.id, customerId, shipToId, whId, adminCtx.userId]);
    await client.query(`insert into public.order_lines
      (brewery_id, order_id, sku_id, qty_ordered, qty_picked, qty_shipped,
       unit_price_cents, qty_refused)
      select $1, order_id, $2, 2, 2, 2, 12000, case when n = 3 then 1 else 0 end
      from today_history`, [b.id, skuId]);
    await client.query(`insert into public.shipments
      (id, brewery_id, order_id, created_by, invoice_timing)
      select shipment_id, $1, order_id, $2, 'on_delivery' from today_history`,
    [b.id, adminCtx.userId]);
    const route = await client.query(`insert into public.routes
      (brewery_id, name, delivery_date, departed_at, returned_at)
      values ($1, 'Completed history', current_date, now(), now()) returning id`, [b.id]);
    await client.query(`insert into public.deliveries
      (id, brewery_id, route_id, shipment_id, stop_no, delivered_at, outcome)
      select delivery_id, $1, $2, shipment_id, n, now(),
        case when n = 3 then 'partial' else 'delivered' end from today_history`,
    [b.id, route.rows[0].id]);
    await client.query(`analyze public.orders; analyze public.order_lines;
      analyze public.shipments; analyze public.deliveries`);

    type PlanNode = {
      "Index Name"?: string;
      "Relation Name"?: string;
      "Node Type": string;
      "Actual Rows": number;
      "Actual Loops": number;
      "Rows Removed by Filter"?: number;
      Plans?: PlanNode[];
    };
    const nodes = (node: PlanNode): PlanNode[] => [node, ...(node.Plans ?? []).flatMap(nodes)];
    for (const [reason, index] of [
      ["restock_due", "orders_needs_restock_idx"],
      ["refused_return", "order_lines_refused_idx"],
    ]) {
      const query = "select * from private.today_candidates where brewery_id = $1 and reason = $2";
      const explained = await client.query(`explain (analyze, buffers, format json) ${query}`, [b.id, reason]);
      const plan = nodes(explained.rows[0]["QUERY PLAN"][0].Plan);
      expect(plan.map(node => node["Index Name"])).toContain(index);
      // No scan of any history table may visit the whole 9,000-row fixture.
      // EXPLAIN reports rows per loop, so multiply by the loop count.
      const history = ["orders", "order_lines", "shipments", "deliveries"];
      for (const node of plan.filter(node => history.includes(node["Relation Name"] ?? ""))) {
        const visited = (node["Actual Rows"] + (node["Rows Removed by Filter"] ?? 0)) * node["Actual Loops"];
        expect(visited).toBeLessThan(9000);
      }
      const actual = await client.query(query, [b.id, reason]);
      const expected = await client.query(`select
        case when $1 = 'restock_due' then order_id else delivery_id end::text subject_id
        from today_history where case when $1 = 'restock_due' then n <= 2 else n = 3 end`, [reason]);
      const fixtureIds = new Set(expected.rows.map(row => row.subject_id));
      expect(actual.rows.filter(row => fixtureIds.has(row.subject_id)).map(row => row.subject_id).sort())
        .toEqual([...fixtureIds].sort());
    }
  } finally {
    await client.query("rollback");
    client.release();
  }
});
