// tests/kegs.test.ts — Program 7: keg pools and the keg event ledger at
// location × bin grain. "36 in the taproom, 40 in storage" is two rows of
// keg_bin_totals, not one fleet number; shipped/returned move a customer's
// balance and need a customer, acquired/retired never carry one.
import { beforeAll, describe, expect, it } from "vitest";
import { admin, makeBrewery, makeStaffCtx, seedCustomer, seedLocation } from "./helpers";
import type { NumberedHistoryPage } from "@/lib/commands/history";
import { boundToolResult } from "@/lib/chat/agent";
import { runCommand } from "@/lib/commands/registry";
import { kegEventPlace, type KegPlace } from "@/lib/mgr/keg-history-view";
import "@/lib/commands/all";

let b: { id: string };
let ctx: Awaited<ReturnType<typeof makeStaffCtx>>;
let vendorId: string;
let taproom: Awaited<ReturnType<typeof seedLocation>>;
let storage: Awaited<ReturnType<typeof seedLocation>>;

beforeAll(async () => {
  b = await makeBrewery();
  ctx = await makeStaffCtx(b.id, "warehouse");
  const { data, error } = await admin.from("vendors").insert({ brewery_id: b.id, name: "Kegline" }).select("id").single();
  if (error) throw error;
  vendorId = data.id;
  taproom = await seedLocation(b.id, { name: "Taproom", uses: ["taproom"] });
  storage = await seedLocation(b.id, { name: "Storage", uses: ["storage"] });
});

const event = (i: Record<string, unknown>) => runCommand("record_keg_event", i, ctx);
const kegHistory = (i: Record<string, unknown>) => runCommand("list_keg_events", i, ctx) as Promise<
  NumberedHistoryPage<KegPlace & { qty: number }> & { customerIds: string[] }>;

describe("keg pools and location-grain events", () => {
  it("two locations of the same pool×size are independent balances", async () => {
    const pool = (await runCommand("create_keg_pool", { name: "Kegline", kind: "leased", vendorId }, ctx)) as { id: string; kind: string };
    expect(pool.kind).toBe("leased");
    await event({ poolId: pool.id, kegSize: "sixth_bbl", qty: 36, reason: "acquired", locationId: taproom.id, binId: taproom.binId });
    await event({ poolId: pool.id, kegSize: "sixth_bbl", qty: 40, reason: "acquired", locationId: storage.id, binId: storage.binId });

    const { data } = await admin.from("keg_bin_totals").select("location_id, qty").eq("pool_id", pool.id);
    const byLoc = Object.fromEntries(data!.map((r) => [r.location_id, Number(r.qty)]));
    expect(byLoc[taproom.id]).toBe(36);
    expect(byLoc[storage.id]).toBe(40);

    // The fleet page reads the same split through the registry, not the view directly.
    const fleet = (await runCommand("get_keg_fleet", {}, ctx)) as {
      pools: { id: string; name: string }[];
      rows: { pool_id: string; keg_size: string; location_id: string; bin_id: string; qty: number }[];
    };
    expect(fleet.pools.map((p) => p.id)).toContain(pool.id);
    expect(fleet.rows.filter((r) => r.pool_id === pool.id).map((r) => r.qty).sort()).toEqual([36, 40]);

    const updated = (await runCommand("update_keg_pool", { poolId: pool.id, name: "Kegline (leased)", active: false }, ctx)) as { name: string; active: boolean };
    expect(updated).toMatchObject({ name: "Kegline (leased)", active: false });
  });

  it("refuses shipped without a customer, a customer on found, and a bin outside the location", async () => {
    const pool = (await runCommand("create_keg_pool", { name: "Owned", kind: "owned" }, ctx)) as { id: string };
    const { customerId } = await seedCustomer(b.id, { name: "Al's" });
    await expect(event({ poolId: pool.id, kegSize: "half_bbl", qty: 1, reason: "shipped", locationId: taproom.id, binId: taproom.binId }))
      .rejects.toThrow(/customer/i);
    await expect(event({ poolId: pool.id, kegSize: "half_bbl", qty: 1, reason: "found", customerId, locationId: taproom.id, binId: taproom.binId }))
      .rejects.toThrow(/found/i);
    await expect(event({ poolId: pool.id, kegSize: "half_bbl", qty: 1, reason: "acquired", locationId: taproom.id, binId: storage.binId }))
      .rejects.toThrow(/bin/i);
    await expect(event({ poolId: pool.id, kegSize: "half_bbl", qty: 1, reason: "transferred_in", locationId: taproom.id, binId: taproom.binId }))
      .rejects.toThrow();
  });

  it("a leased pool needs a vendor and a pay-per-fill pool a per-fill cost, said plainly", async () => {
    await expect(runCommand("create_keg_pool", { name: "No vendor", kind: "leased" }, ctx)).rejects.toThrow(/vendor/i);
    await expect(runCommand("create_keg_pool", { name: "No cost", kind: "pay_per_fill", vendorId }, ctx)).rejects.toThrow(/per-fill/i);
    await expect(runCommand("create_keg_pool", { name: "Owned with vendor", kind: "owned", vendorId }, ctx)).rejects.toThrow(/vendor/i);
  });

  it("refuses to take out more kegs than the bin holds, and any event on a retired pool", async () => {
    const pool = (await runCommand("create_keg_pool", { name: "Small", kind: "owned" }, ctx)) as { id: string };
    await event({ poolId: pool.id, kegSize: "half_bbl", qty: 5, reason: "acquired", locationId: storage.id, binId: storage.binId });
    await expect(event({ poolId: pool.id, kegSize: "half_bbl", qty: 6, reason: "retired", locationId: storage.id, binId: storage.binId }))
      .rejects.toMatchObject({ code: "bad_request", status: 400 });
    await expect(event({ poolId: pool.id, kegSize: "sixth_bbl", qty: 1, reason: "lost", locationId: storage.id, binId: storage.binId }))
      .rejects.toMatchObject({ code: "bad_request", status: 400 });
    await runCommand("update_keg_pool", { poolId: pool.id, active: false }, ctx);
    await expect(event({ poolId: pool.id, kegSize: "half_bbl", qty: 1, reason: "acquired", locationId: storage.id, binId: storage.binId }))
      .rejects.toThrow(/out of service/i);
  });

  it("sales cannot touch the fleet", async () => {
    const sales = await makeStaffCtx(b.id, "sales");
    await expect(runCommand("create_keg_pool", { name: "Nope", kind: "owned" }, sales)).rejects.toThrow(/permission/i);
    await expect(runCommand("get_keg_fleet", {}, sales)).rejects.toThrow(/permission/i);
    await expect(runCommand("list_keg_events", {}, sales)).rejects.toThrow(/permission/i);
  });
});

describe("customer keg balance", () => {
  it("ship 4 halves, return 1, balance 3; no deposit invoiced reads 0 cents", async () => {
    const pool = (await runCommand("create_keg_pool", { name: "House", kind: "owned" }, ctx)) as { id: string };
    const { customerId } = await seedCustomer(b.id, { name: "Ridgeline" });
    await event({ poolId: pool.id, kegSize: "half_bbl", qty: 10, reason: "acquired", locationId: storage.id, binId: storage.binId });
    await event({ poolId: pool.id, kegSize: "half_bbl", qty: 4, reason: "shipped", customerId, locationId: storage.id, binId: storage.binId });
    await event({ poolId: pool.id, kegSize: "half_bbl", qty: 1, reason: "returned", customerId, locationId: storage.id, binId: storage.binId });

    const balance = (await runCommand("get_customer_keg_balance", { customerId }, ctx)) as {
      rows: { pool_id: string; keg_size: string; kegs_out: number; deposit_cents: number }[];
    };
    // Never invoiced a deposit: nothing to reconcile, so no mismatch (#577).
    expect(balance.rows).toEqual([{ customer_id: customerId, pool_id: pool.id, pool_name: "House", pool_active: true, keg_size: "half_bbl", kegs_out: 3, kegs_on_deposit: 0, deposit_cents: 0, mismatch: false }]);

    // Shipping and returning do not change the fleet; they move kegs to and
    // from the customer. The bin, though, physically holds 7.
    const { data } = await admin.from("keg_fleet_totals").select("qty").eq("pool_id", pool.id).single();
    expect(Number(data!.qty)).toBe(10);
    const fleet = (await runCommand("get_keg_fleet", {}, ctx)) as {
      rows: { pool_id: string; qty: number }[]; customers: { customer_id: string; name: string; kegs_out: number }[];
    };
    expect(fleet.rows.find((r) => r.pool_id === pool.id)?.qty).toBe(7);
    expect(fleet.customers).toEqual([{ customer_id: customerId, name: "Ridgeline", kegs_out: 3 }]);

    const history = await kegHistory({ poolId: pool.id });
    expect(history.rows.map((e) => e.reason)).toEqual(["returned", "shipped", "acquired"]);
    const both = await kegHistory({ poolId: pool.id, customerId });
    expect(both.rows.map((e) => e.reason)).toEqual(["returned", "shipped"]);

    // Everything back: the customer drops off the balance and the fleet's customer list.
    await event({ poolId: pool.id, kegSize: "half_bbl", qty: 3, reason: "returned", customerId, locationId: storage.id, binId: storage.binId });
    const after = (await runCommand("get_customer_keg_balance", { customerId }, ctx)) as { rows: unknown[]; kegs_out: number };
    expect(after).toMatchObject({ rows: [], kegs_out: 0 });
    const fleetAfter = (await runCommand("get_keg_fleet", {}, ctx)) as { customers: unknown[] };
    expect(fleetAfter.customers).toEqual([]);
    // The history still offers them: they have events, at a zero balance (#2803).
    expect((await kegHistory({ limit: 1 })).customerIds).toContain(customerId);
  });

  it("reads tied event times by recording time and restarts oversized agent pages without skipping rows", async () => {
    const pool = await runCommand("create_keg_pool", { name: "Backdated", kind: "owned" }, ctx) as { id: string };
    const events = Array.from({ length: 50 }, (_, i) => ({
      brewery_id: b.id, pool_id: pool.id, keg_size: "half_bbl", location_id: storage.id, bin_id: storage.binId,
      reason: "acquired", created_by: ctx.userId, qty: i + 1, note: "x".repeat(100),
      id: `${String(i).padStart(8, "0")}${crypto.randomUUID().slice(8)}`,
      at: "2026-03-01T12:00:00Z", created_at: new Date(Date.UTC(2026, 2, 2, 0, i)).toISOString(),
    } as const));
    await admin.from("keg_events").insert(events).throwOnError();
    const query = { name: "list_keg_events", ctx };
    const first = await kegHistory({ poolId: pool.id });
    expect(boundToolResult(first, query)).toMatchObject({
      truncated: true, data: null, message: expect.stringMatching(/page 1.*smaller limit/i),
    });
    expect(boundToolResult(first, query, { offset: 10 })).toMatchObject({ message: expect.stringMatching(/without offset.*page number/i) });
    const seen = [];
    for (let page = 1; page <= 5; page++) {
      const result = await kegHistory({ poolId: pool.id, page, limit: 10 });
      expect(boundToolResult(result, query)).toMatchObject({ truncated: false, returned: 10 });
      seen.push(...result.rows.map(row => row.qty));
    }
    expect(seen).toEqual(events.map(row => row.qty).reverse());
  });

  it("#2803 reads the history one page at a time, in order of when each event happened", async () => {
    const pool = (await runCommand("create_keg_pool", { name: "Paged", kind: "owned" }, ctx)) as { id: string };
    const row = { brewery_id: b.id, pool_id: pool.id, keg_size: "half_bbl", location_id: storage.id, bin_id: storage.binId, reason: "acquired", created_by: ctx.userId } as const;
    // Saved last, but it happened first.
    await admin.from("keg_events").insert([4, 3, 2, 1, 5].map((day) => ({ ...row, qty: day, at: `2026-03-0${6 - day}T12:00:00Z` }))).throwOnError();

    const page = async (number: number) => {
      const { rows, total, nextCursor } = await kegHistory({ poolId: pool.id, page: number, limit: 2 });
      expect([total, nextCursor]).toEqual([5, null]);
      return rows.map((e) => e.qty);
    };
    expect([await page(1), await page(2), await page(3), await page(4)]).toEqual([[1, 2], [3, 4], [5], []]);
  });

  it("#2750 Sales can read what a customer of their own brewery holds, and nothing from another brewery", async () => {
    const pool = (await runCommand("create_keg_pool", { name: "Sales reads", kind: "owned" }, ctx)) as { id: string };
    const { customerId } = await seedCustomer(b.id, { name: "Corner Pub" });
    const k = { poolId: pool.id, kegSize: "half_bbl", locationId: storage.id, binId: storage.binId };
    await event({ ...k, qty: 5, reason: "acquired" });
    await event({ ...k, qty: 2, reason: "shipped", customerId });

    const sales = await makeStaffCtx(b.id, "sales");
    expect(await runCommand("get_customer_keg_balance", { customerId }, sales))
      .toMatchObject({ kegs_out: 2, rows: [{ pool_id: pool.id, keg_size: "half_bbl", kegs_out: 2, kegs_on_deposit: 0 }] });
    const outsider = await makeStaffCtx((await makeBrewery()).id, "sales");
    expect(await runCommand("get_customer_keg_balance", { customerId }, outsider)).toMatchObject({ kegs_out: 0, rows: [] });
  });

  it("#2815 a keg lost at a customer that comes back is Found, and every count is back where it started", async () => {
    const pool = (await runCommand("create_keg_pool", { name: "Came back", kind: "owned" }, ctx)) as { id: string };
    const { customerId } = await seedCustomer(b.id, { name: "Harbor Room" });
    const k = { poolId: pool.id, kegSize: "half_bbl", locationId: storage.id, binId: storage.binId };
    await event({ ...k, qty: 10, reason: "acquired" });
    await event({ ...k, qty: 3, reason: "shipped", customerId });
    await event({ ...k, qty: 1, reason: "lost", customerId });
    await expect(event({ ...k, qty: 3, reason: "returned", customerId })).rejects.toMatchObject({ code: "bad_request", status: 400 });
    await event({ ...k, qty: 2, reason: "returned", customerId });
    await event({ ...k, qty: 1, reason: "found" });

    expect(await runCommand("get_customer_keg_balance", { customerId }, ctx)).toMatchObject({ kegs_out: 0 });
    const fleet = (await runCommand("get_keg_fleet", {}, ctx)) as { rows: { pool_id: string; qty: number }[] };
    expect(fleet.rows.find((r) => r.pool_id === pool.id)?.qty).toBe(10);
    const { data: total } = await admin.from("keg_fleet_totals").select("qty").eq("pool_id", pool.id).single().throwOnError();
    expect(Number(total!.qty)).toBe(10);
  });

  it("#2751 history names the location and bin of each event, so the two halves of a bin move differ", async () => {
    const pool = (await runCommand("create_keg_pool", { name: "Moved", kind: "owned" }, ctx)) as { id: string };
    const { data: walkIn } = await admin.from("bins").insert({ brewery_id: b.id, location_id: storage.id, name: "Rack 9" }).select("id").single().throwOnError();
    await event({ poolId: pool.id, kegSize: "half_bbl", qty: 5, reason: "acquired", locationId: storage.id, binId: storage.binId });
    await runCommand("move_stock_bin", { kegPoolId: pool.id, kegSize: "half_bbl", qty: 2, fromBinId: storage.binId, toBinId: walkIn!.id }, ctx);

    const history = await kegHistory({ poolId: pool.id });
    const { data: from } = await admin.from("bins").select("name").eq("id", storage.binId).single().throwOnError();
    expect(Object.fromEntries(history.rows.map((e) => [e.reason, kegEventPlace(e)]))).toEqual({
      acquired: `Storage / ${from!.name}`, transferred_out: `Storage / ${from!.name}`, transferred_in: "Storage / Rack 9",
    });
  });

  it("a keg lost at a customer leaves the bin alone, so the fleet is bins plus customers (#449)", async () => {
    const pool = (await runCommand("create_keg_pool", { name: "Lost at customer", kind: "owned" }, ctx)) as { id: string };
    const { customerId } = await seedCustomer(b.id, { name: "Hilltop" });
    const k = { poolId: pool.id, kegSize: "half_bbl", locationId: storage.id, binId: storage.binId };
    await event({ ...k, qty: 10, reason: "acquired" });
    await event({ ...k, qty: 2, reason: "shipped", customerId });
    await event({ ...k, qty: 1, reason: "lost", customerId });

    // keg_bin_on_hand is scoped to the caller, so read the bin through the registry.
    const onHand = (await runCommand("get_keg_fleet", {}, ctx)) as { rows: { pool_id: string; qty: number }[] };
    const bin = onHand.rows.find((r) => r.pool_id === pool.id)?.qty;
    const { data: cust } = await admin.from("keg_customer_balances").select("qty").eq("pool_id", pool.id).single();
    const { data: fleet } = await admin.from("keg_fleet_totals").select("qty").eq("pool_id", pool.id).single();
    expect(bin).toBe(8);
    expect(Number(cust!.qty)).toBe(1);
    expect(Number(fleet!.qty)).toBe(9);
    expect(bin! + Number(cust!.qty)).toBe(Number(fleet!.qty));

    // With every keg out, a loss at the customer is not refused for bin stock.
    await event({ ...k, qty: 8, reason: "shipped", customerId });
    await event({ ...k, qty: 2, reason: "lost", customerId });
    const { data: after } = await admin.from("keg_customer_balances").select("qty").eq("pool_id", pool.id).single();
    expect(Number(after!.qty)).toBe(7);
  });

  it("refuses to return or lose more kegs than the customer holds (#464)", async () => {
    const pool = (await runCommand("create_keg_pool", { name: "Customer bound", kind: "owned" }, ctx)) as { id: string };
    const { customerId } = await seedCustomer(b.id, { name: "Bayside" });
    const k = { poolId: pool.id, kegSize: "half_bbl", locationId: storage.id, binId: storage.binId };
    await event({ ...k, qty: 10, reason: "acquired" });
    await event({ ...k, qty: 5, reason: "shipped", customerId });
    await expect(event({ ...k, qty: 6, reason: "returned", customerId })).rejects.toMatchObject({ code: "bad_request", status: 400 });
    await expect(event({ ...k, qty: 6, reason: "lost", customerId })).rejects.toMatchObject({ code: "bad_request", status: 400 });
    // The balance is per pool and size: sixths were never shipped.
    await expect(event({ ...k, kegSize: "sixth_bbl", qty: 1, reason: "returned", customerId })).rejects.toMatchObject({ code: "bad_request", status: 400 });
    await event({ ...k, qty: 5, reason: "returned", customerId });
    const { data } = await admin.from("keg_customer_balances").select("qty").eq("pool_id", pool.id).single();
    expect(Number(data!.qty)).toBe(0);
  });
});
