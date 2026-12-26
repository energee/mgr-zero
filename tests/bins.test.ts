import type { Database } from "@/lib/supabase/database";
import type { StaffRole } from "@/lib/commands/registry";
import { rawDatabase } from "./raw-database";
// tests/bins.test.ts — bins are brewery-configured subdivisions of a location; every
// location is born with a trio and can never drop below one. Spec:
// .agents/superpowers/specs/2026-09-06-mgr-locations-bins-transfers-design.md, Decision 1.
import { describe, it, expect, beforeAll } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { admin, channelId, insertFixture, makeBrewery, makeStaffCtx, seedCatalog, seedPour } from "./helpers";
import { runCommand } from "@/lib/commands/registry";
import "@/lib/commands/all";

type Row = { id: string; name: string };
type Ctx = { db: SupabaseClient<Database>; userId: string; breweryId: string; roles: StaffRole[] };

describe("bins", () => {
  let ctx: Ctx;
  beforeAll(async () => { ctx = await makeStaffCtx((await makeBrewery()).id, "admin"); });

  it("list_locations filters on one use, and a place with several answers to each of them", async () => {
    const mixed = (await runCommand("create_location", { name: "Lawrenceville", uses: ["taproom", "storage", "warehouse"] }, ctx)) as Row;
    const storeOnly = (await runCommand("create_location", { name: "Overflow shed", uses: ["storage"] }, ctx)) as Row;
    const ids = async (use?: "warehouse" | "taproom" | "storage") =>
      ((await runCommand("list_locations", use ? { use } : {}, ctx)) as Row[]).map((l) => l.id);
    expect(await ids("taproom")).toContain(mixed.id);
    expect(await ids("warehouse")).toContain(mixed.id);
    expect(await ids("storage")).toEqual(expect.arrayContaining([mixed.id, storeOnly.id]));
    expect(await ids("taproom")).not.toContain(storeOnly.id);
    expect(await ids()).toEqual(expect.arrayContaining([mixed.id, storeOnly.id]));
  });

  it("create_location seeds Walk-in, Cold and Dry, and accepts the storage kind", async () => {
    const loc = (await runCommand("create_location", { name: "Overflow", uses: ["storage"] }, ctx)) as Row;
    const { data } = await admin.from("bins").select("name").eq("location_id", loc.id).order("name");
    expect(data!.map((b) => b.name)).toEqual(["Cold", "Dry", "Walk-in"]);
  });

  it("bin names are unique per location, not per brewery", async () => {
    const a = (await runCommand("create_location", { name: "WH A", uses: ["warehouse"] }, ctx)) as Row;
    const b = (await runCommand("create_location", { name: "WH B", uses: ["warehouse"] }, ctx)) as Row;
    const dup = await admin.from("bins").insert({ brewery_id: ctx.breweryId, location_id: a.id, name: "Cold" });
    expect(dup.error?.code).toBe("23505");
    const ok = await admin.from("bins").insert({ brewery_id: ctx.breweryId, location_id: b.id, name: "Rack 3" });
    expect(ok.error).toBeNull();
  });

  it("a bin cannot point at another brewery's location", async () => {
    const other = await makeBrewery();
    const loc = (await runCommand("create_location", { name: "Mine", uses: ["warehouse"] }, ctx)) as Row;
    const { error } = await admin.from("bins").insert({ brewery_id: other.id, location_id: loc.id, name: "Stolen" });
    expect(error?.code).toBe("23503");
  });

  it("list_bins returns a location's bins alphabetically, warehouse can read", async () => {
    const wh = await makeStaffCtx(ctx.breweryId, "warehouse");
    const loc = (await runCommand("create_location", { name: "List WH", uses: ["warehouse"] }, ctx)) as Row;
    const bins = (await runCommand("list_bins", { locationId: loc.id }, wh)) as Row[];
    expect(bins.map((b) => b.name)).toEqual(["Cold", "Dry", "Walk-in"]);
    const sales = await makeStaffCtx(ctx.breweryId, "sales");
    expect(((await runCommand("list_bins", { locationId: loc.id }, sales)) as Row[]).length).toBe(3);
  });

  it("create_bin and update_bin are warehouse-or-admin and idempotent by request", async () => {
    const wh = await makeStaffCtx(ctx.breweryId, "warehouse");
    const sales = await makeStaffCtx(ctx.breweryId, "sales");
    const loc = (await runCommand("create_location", { name: "Cmd WH", uses: ["warehouse"] }, ctx)) as Row;
    const bin = (await runCommand("create_bin", { locationId: loc.id, name: "Rack 3" }, wh)) as Row;
    expect(bin.name).toBe("Rack 3");
    const renamed = (await runCommand("update_bin", { binId: bin.id, name: "Rack 3 · top" }, wh)) as Row;
    expect(renamed.name).toBe("Rack 3 · top");
    await expect(runCommand("create_bin", { locationId: loc.id, name: "Nope" }, sales))
      .rejects.toMatchObject({ code: "permission_denied" });
  });

  it("delete_bin removes an empty bin but refuses the last one", async () => {
    const loc = (await runCommand("create_location", { name: "Del WH", uses: ["warehouse"] }, ctx)) as Row;
    const bins = (await runCommand("list_bins", { locationId: loc.id }, ctx)) as Row[];
    await runCommand("delete_bin", { binId: bins[0].id }, ctx);
    await runCommand("delete_bin", { binId: bins[1].id }, ctx);
    await expect(runCommand("delete_bin", { binId: bins[2].id }, ctx))
      .rejects.toMatchObject({ message: expect.stringMatching(/at least one bin/i) });
    const left = (await runCommand("list_bins", { locationId: loc.id }, ctx)) as Row[];
    expect(left).toHaveLength(1);
    const renamed = (await runCommand("update_bin", { binId: left[0].id, name: "Only" }, ctx)) as Row;
    expect(renamed.name).toBe("Only");
  });

  // #421: pos_menus.bin_id cascades on delete, so deleting an "empty" bin used to
  // take the location's menu, its price overrides, and its public URL with it.
  it("delete_bin refuses an empty bin a POS menu points at, and the menu survives", async () => {
    const loc = (await runCommand("create_location", { name: "Menu bin", uses: ["taproom"] }, ctx)) as Row;
    const bins = (await runCommand("list_bins", { locationId: loc.id }, ctx)) as Row[];
    const connection = await admin.from("pos_connections").insert({ brewery_id: ctx.breweryId,
      merchant_id: `bin-menu-${crypto.randomUUID()}`, state: "connected" }).select("id").single();
    expect(connection.error).toBeNull();
    expect((await admin.from("pos_locations").insert({ brewery_id: ctx.breweryId, connection_id: connection.data!.id,
      external_location_id: "BIN-MENU", location_id: loc.id })).error).toBeNull();
    const saleChannelId = await channelId(ctx.breweryId, "Taproom");
    const menu = await runCommand("configure_pos_menu", {
      posLocationId: "BIN-MENU", binId: bins[0].id, saleChannelId,
    }, ctx) as { menuId: string };
    const catalog = await seedCatalog(ctx.breweryId, { product: "Menu bin beer", sku: "Menu bin keg", packageType: "keg" });
    const pouredId = await seedPour(ctx.breweryId, { brandId: catalog.brandId, name: "Menu bin pint", ounces: 16 });
    insertFixture("pos_menu_lines", { menu_id: menu.menuId, brewery_id: ctx.breweryId, format_id: pouredId,
      brand_id: catalog.brandId, price_override_cents: 700 });

    await expect(runCommand("delete_bin", { binId: bins[0].id }, ctx))
      .rejects.toMatchObject({ message: expect.stringMatching(/POS menu/i) });
    expect((await admin.from("pos_menus").select("id").eq("id", menu.menuId)).data).toEqual([{ id: menu.menuId }]);
    expect((await admin.from("pos_menu_lines").select("menu_id").eq("menu_id", menu.menuId)).data)
      .toEqual([{ menu_id: menu.menuId }]);
    expect((await admin.from("bins").select("id").eq("id", bins[0].id)).data).toEqual([{ id: bins[0].id }]);
  });

  it("set_taproom_bin names one of the taproom's own bins, and delete_bin then keeps it", async () => {
    const loc = (await runCommand("create_location", { name: "Warehouse and taproom", uses: ["warehouse", "taproom"] }, ctx)) as Row;
    const elsewhere = (await runCommand("create_location", { name: "Second taproom", uses: ["taproom"] }, ctx)) as Row;
    const storage = (await runCommand("create_location", { name: "Not a taproom", uses: ["storage"] }, ctx)) as Row;
    const firstBin = async (locationId: string) => ((await runCommand("list_bins", { locationId }, ctx)) as Row[])[0].id;
    const binId = await firstBin(loc.id);
    const named = async () => ((await runCommand("list_bins", { locationId: loc.id }, ctx)) as (Row & { for_taproom: boolean })[])
      .filter((bin) => bin.for_taproom).map((bin) => bin.id);
    expect(await named()).toEqual([]);

    await expect(runCommand("set_taproom_bin", { locationId: loc.id, binId: await firstBin(elsewhere.id) }, ctx)).rejects.toThrow(/bin at this location/);
    await expect(runCommand("set_taproom_bin", { locationId: storage.id, binId: await firstBin(storage.id) }, ctx)).rejects.toThrow(/taproom location/);
    const warehouse = await makeStaffCtx(ctx.breweryId, "warehouse");
    await expect(runCommand("set_taproom_bin", { locationId: loc.id, binId }, warehouse)).rejects.toMatchObject({ code: "permission_denied" });
    expect(await named()).toEqual([]);

    // Naming one bin replaces the last one named.
    const [, second] = (await runCommand("list_bins", { locationId: loc.id }, ctx)) as Row[];
    await runCommand("set_taproom_bin", { locationId: loc.id, binId: second.id }, ctx);
    await runCommand("set_taproom_bin", { locationId: loc.id, binId }, ctx);
    expect(await named()).toEqual([binId]);
    await expect(runCommand("delete_bin", { binId }, ctx)).rejects.toThrow(/taproom bin/);

    await runCommand("set_taproom_bin", { locationId: loc.id, binId: null }, ctx);
    expect(await named()).toEqual([]);
    await runCommand("delete_bin", { binId }, ctx);

    // Once the place is no longer a taproom, the mark holds nothing back.
    await runCommand("set_taproom_bin", { locationId: loc.id, binId: second.id }, ctx);
    await runCommand("update_location", { locationId: loc.id, name: "Warehouse", uses: ["warehouse"] }, ctx);
    await runCommand("delete_bin", { binId: second.id }, ctx);
  });

  it("a bin belongs to the caller's brewery or the RPC refuses it", async () => {
    const otherCtx = await makeStaffCtx((await makeBrewery()).id, "admin");
    const loc = (await runCommand("create_location", { name: "Tenant WH", uses: ["warehouse"] }, ctx)) as Row;
    const bins = (await runCommand("list_bins", { locationId: loc.id }, ctx)) as Row[];
    await expect(runCommand("update_bin", { binId: bins[0].id, name: "Hijack" }, otherCtx)).rejects.toBeTruthy();
    await expect(runCommand("delete_bin", { binId: bins[0].id }, otherCtx)).rejects.toBeTruthy();
  });
  it("every ledger row names a bin, and the bin must belong to the row's location", async () => {
    const a = (await runCommand("create_location", { name: "Ledger A", uses: ["warehouse"] }, ctx)) as Row;
    const b = (await runCommand("create_location", { name: "Ledger B", uses: ["warehouse"] }, ctx)) as Row;
    const [binB] = (await runCommand("list_bins", { locationId: b.id }, ctx)) as Row[];
    const { skuId } = await seedCatalog(ctx.breweryId, { product: "Bin Pils", format: "Bin can" });
    const { data: mat } = await admin.from("materials").insert({
      brewery_id: ctx.breweryId, name: "Bin malt", category: "malt", base_uom: "lb", purchase_uom: "lb", lot_tracked: false,
    }).select().single();
    const { data: pool } = await admin.from("keg_pools").insert({ brewery_id: ctx.breweryId, name: "Bin pool", kind: "owned" }).select().single();

    // the wrong location for the bin is a FK violation on every ledger, not app code
    expect(() => insertFixture("inventory_movements", {
      brewery_id: ctx.breweryId, sku_id: skuId, location_id: a.id, bin_id: binB.id, qty: 1, bbl: 0, type: "opening_balance", created_by: ctx.userId,
    })).toThrow(/SQLSTATE 23503/);
    const mm = await rawDatabase(admin).from("material_movements").insert({
      brewery_id: ctx.breweryId, material_id: mat!.id, location_id: a.id, bin_id: binB.id, qty: 5, type: "opening_balance", created_by: ctx.userId,
    });
    expect(mm.error?.code).toBe("23503");
    const ke = await admin.from("keg_events").insert({
      brewery_id: ctx.breweryId, pool_id: pool!.id, keg_size: "sixth_bbl", location_id: a.id, bin_id: binB.id, qty: 3, reason: "acquired", created_by: ctx.userId,
    });
    expect(ke.error?.code).toBe("23503");

    // and a missing bin is rejected outright
    const noBin = await rawDatabase(admin).from("material_movements").insert({
      brewery_id: ctx.breweryId, material_id: mat!.id, location_id: a.id, qty: 5, type: "opening_balance", created_by: ctx.userId,
    });
    expect(noBin.error?.code).toBe("23502");
  });

  it("the keg list reads back per pool × size × location: Kegline 36 here, 40 in storage", async () => {
    const wh = (await runCommand("create_location", { name: "Keg WH", uses: ["warehouse"] }, ctx)) as Row;
    const st = (await runCommand("create_location", { name: "Keg storage", uses: ["storage"] }, ctx)) as Row;
    const [binW] = (await runCommand("list_bins", { locationId: wh.id }, ctx)) as Row[];
    const [binS] = (await runCommand("list_bins", { locationId: st.id }, ctx)) as Row[];
    const { data: vendor } = await admin.from("vendors").insert({ brewery_id: ctx.breweryId, name: "Kegline" }).select().single();
    const { data: pool } = await admin.from("keg_pools").insert({
      brewery_id: ctx.breweryId, name: "Kegline", kind: "pay_per_fill", vendor_id: vendor!.id, per_fill_cents: 900,
    }).select().single();
    for (const [bin, loc, qty] of [[binW, wh, 36], [binS, st, 40]] as const) {
      const { error } = await admin.from("keg_events").insert({
        brewery_id: ctx.breweryId, pool_id: pool!.id, keg_size: "sixth_bbl", location_id: loc.id, bin_id: bin.id, qty, reason: "acquired", created_by: ctx.userId,
      });
      expect(error).toBeNull();
    }
    // neither keg view is granted to authenticated yet (no registered command reads them), so read as admin
    const { data: rows } = await admin.from("keg_bin_totals").select("location_id, qty").eq("pool_id", pool!.id).order("qty");
    expect(rows!.map((r) => [r.location_id, r.qty])).toEqual([[wh.id, 36], [st.id, 40]]);
    const { data: total } = await admin.from("keg_fleet_totals").select("qty").eq("pool_id", pool!.id).single();
    expect(total!.qty).toBe(76);
  });

  it("record_movement requires a bin and get_bin_on_hand reports per bin while on_hand stays per location", async () => {
    const loc = (await runCommand("create_location", { name: "Split WH", uses: ["warehouse"] }, ctx)) as Row;
    const [b1, b2] = (await runCommand("list_bins", { locationId: loc.id }, ctx)) as Row[];
    const { skuId } = await seedCatalog(ctx.breweryId, { product: "Split Pils", format: "Split can" });
    await expect(runCommand("record_movement", { skuId, locationId: loc.id, qty: 1, type: "opening_balance" }, ctx)).rejects.toBeTruthy();
    await runCommand("record_movement", { skuId, locationId: loc.id, binId: b1.id, qty: 10, type: "opening_balance" }, ctx);
    await runCommand("record_movement", { skuId, locationId: loc.id, binId: b2.id, qty: 5, type: "opening_balance" }, ctx);
    const perBin = (await runCommand("get_bin_on_hand", { skuId }, ctx)) as { bin_id: string; qty: number | string }[];
    expect(perBin.map((r) => [r.bin_id, Number(r.qty)]).sort()).toEqual([[b1.id, 10], [b2.id, 5]].sort());
    const perLoc = (await runCommand("get_on_hand", { skuId }, ctx)) as { qty: number | string }[];
    expect(perLoc).toHaveLength(1);
    expect(Number(perLoc[0].qty)).toBe(15);
  });

  it("delete_bin refuses a bin that ever recorded stock, even at net zero", async () => {
    const loc = (await runCommand("create_location", { name: "Stock WH", uses: ["warehouse"] }, ctx)) as Row;
    const [bin] = (await runCommand("list_bins", { locationId: loc.id }, ctx)) as Row[];
    const { skuId } = await seedCatalog(ctx.breweryId, { product: "Stock Pils", format: "Stock can" });
    await runCommand("record_movement", { skuId, locationId: loc.id, binId: bin.id, qty: 2, type: "opening_balance" }, ctx);
    await expect(runCommand("delete_bin", { binId: bin.id }, ctx))
      .rejects.toMatchObject({ message: expect.stringMatching(/recorded stock/i) });
    // Moving it all back out does not lift the refusal: the ledgers are append-only.
    await runCommand("record_movement", { skuId, locationId: loc.id, binId: bin.id, qty: -2, type: "adjustment" }, ctx);
    await expect(runCommand("delete_bin", { binId: bin.id }, ctx))
      .rejects.toMatchObject({ message: expect.stringMatching(/recorded stock/i) });
  });
});
