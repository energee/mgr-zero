// tests/landings.test.ts — Program 10 task 2: the Beer and Work landings read
// one registered query each. get_beer_overview is counts every staff role may
// read (zeros allowed); list_work unions Today's rows with the open purchase
// orders and routes the caller's role may open, each tagged with a Work chip.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { admin, asUser, channelId, ins, insertFixture, makeBrewery, makeCustomerUser, makeStaff, makeStaffCtx, priceSku, seedCatalog, seedCustomer, seedLocation, sql } from "./helpers";
import { runCommand, type PreTenantCtx } from "@/lib/commands/registry";
import { boundToolResult } from "@/lib/chat/agent";
import { defaultWorkKinds, type WorkRow } from "@/lib/commands/landings";
import "@/lib/commands/all";

type Ctx = Awaited<ReturnType<typeof makeStaffCtx>>;
let b: { id: string }, adminCtx: Ctx, sales: Ctx, warehouse: Ctx, brewer: Ctx;

beforeAll(async () => {
  b = await makeBrewery();
  [adminCtx, sales, warehouse, brewer] = await Promise.all([
    makeStaffCtx(b.id, "admin"), makeStaffCtx(b.id, "sales"), makeStaffCtx(b.id, "warehouse"), makeStaffCtx(b.id, "brewer"),
  ]);
});

describe("get_beer_overview", () => {
  it("returns only displayed counts for every non-taproom staff role without querying material requirements (#1421)", async () => {
    for (const ctx of [adminCtx, sales, warehouse, brewer]) {
      const fetch = vi.spyOn(globalThis, "fetch");
      try {
        const o = await runCommand("get_beer_overview", {}, ctx) as Record<string, number>;
        for (const k of ["fgShortages", "taproomBelowPar", "openTaps", "openOccupancies", "kegsOut"]) {
          expect(typeof o[k], `${ctx.roles.join("+")} ${k}`).toBe("number");
        }
        expect(o).toEqual({
          fgShortages: 0, taproomBelowPar: 0, openTaps: 0, openOccupancies: 0, kegsOut: 0,
        });
        expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname).sort()).toEqual([
          "/rest/v1/atp", "/rest/v1/occupancy_volumes", "/rest/v1/rpc/get_beer_overview_aggregates", "/rest/v1/tap_intervals",
        ]);
      } finally { fetch.mockRestore(); }
    }
  });

  it("reads one taproom's whole-location stock without granting general inventory reads", async () => {
    const own = await makeBrewery(), foreign = await makeBrewery();
    const catalog = await seedCatalog(own.id, { packageType: "keg", bblPerUnit: .5 });
    const location = await seedLocation(own.id, { name: "Selected taproom", uses: ["taproom"] });
    const other = await seedLocation(own.id, { name: "Other taproom", uses: ["taproom"] });
    const warehouseLocation = await seedLocation(own.id, { name: "Warehouse" });
    const foreignLocation = await seedLocation(foreign.id, { uses: ["taproom"] });
    const taproom = await makeStaffCtx(own.id, "taproom");
    for (const role of ["brewer", "sales"] as const) {
      const denied = await makeStaffCtx(own.id, role);
      await expect(runCommand("get_beer_overview", { taproomLocationId: location.id }, denied)).rejects.toMatchObject({ status: 403 });
    }
    const empty = await seedCatalog(own.id, { product: "Empty", sku: "Empty keg", packageType: "keg", bblPerUnit: .5 });
    await ins("taproom_pars", { brewery_id: own.id, location_id: location.id, sku_id: empty.skuId, par_qty: 2 });
    const anotherBin = (await admin.from("bins").select("id").eq("location_id", location.id).eq("name", "Walk-in").single()).data!.id;
    expect((await admin.from("bins").update({ for_taproom: true }).eq("id", location.binId)).error).toBeNull();
    for (const [site, binId, qty] of [[location, location.binId, 2], [location, anotherBin, 3], [other, other.binId, 11], [warehouseLocation, warehouseLocation.binId, 13]] as const) {
      await ins("inventory_movements", { brewery_id: own.id, sku_id: catalog.skuId, location_id: site.id, bin_id: binId, qty, type: "opening_balance", created_by: taproom.userId });
    }
    for (const ctx of [taproom, await makeStaffCtx(own.id, "warehouse"), await makeStaffCtx(own.id, "admin"), await makeStaffCtx(own.id, ["brewer", "taproom"])]) {
      expect(await runCommand("get_beer_overview", { taproomLocationId: location.id }, ctx)).toEqual({
        taproomStock: [{ skuId: catalog.skuId, locationId: location.id, sku: "IPA case", location: "Selected taproom", qty: 5 }],
      });
      for (const deniedLocation of [warehouseLocation.id, foreignLocation.id]) {
        await expect(runCommand("get_beer_overview", { taproomLocationId: deniedLocation }, ctx)).rejects.toThrow("Choose a taproom location.");
      }
    }
    for (const restricted of ["get_on_hand", "get_bin_on_hand", "get_atp"]) {
      await expect(runCommand(restricted, {}, taproom)).rejects.toMatchObject({ status: 403 });
    }
  });

  it("keeps strict below-par comparisons for missing, negative, zero and positive stock", async () => {
    const own = await makeBrewery();
    const owner = await makeStaffCtx(own.id);
    const catalog = await seedCatalog(own.id);
    const cases = [
      { name: "Missing at zero", par: 0, qty: undefined },
      { name: "Missing below positive", par: 2, qty: undefined },
      { name: "Negative below zero", par: 0, qty: -1 },
      { name: "Zero equals zero", par: 0, qty: 0 },
      { name: "Positive below par", par: 2, qty: 1 },
      { name: "Fraction below par", par: 2, qty: 1.99 },
      { name: "Positive equals par", par: 2, qty: 2 },
      { name: "Positive above par", par: 2, qty: 3 },
    ];
    for (const row of cases) {
      const location = await seedLocation(own.id, { name: row.name, uses: ["taproom"] });
      await ins("taproom_pars", { brewery_id: own.id, location_id: location.id, sku_id: catalog.skuId, par_qty: row.par });
      // Zero stock with a real aggregate row is distinct from no movement row.
      const quantities = row.qty === undefined ? [] : row.qty === 0 ? [1, -1] : [row.qty];
      insertFixture("inventory_movements", quantities.map(qty => ({
        brewery_id: own.id, location_id: location.id, bin_id: location.binId, sku_id: catalog.skuId,
        qty, type: "adjustment", created_by: owner.userId,
      })));
    }
    expect(await runCommand("get_beer_overview", {}, owner)).toEqual({
      fgShortages: 0, taproomBelowPar: 4, openTaps: 0, openOccupancies: 0, kegsOut: 0,
    });
  });

  it("does not count a switched-off package as below par (#2878)", async () => {
    const own = await makeBrewery();
    const owner = await makeStaffCtx(own.id);
    const location = await seedLocation(own.id, { uses: ["taproom"] });
    const { skuId } = await seedCatalog(own.id);
    await runCommand("set_taproom_par", { locationId: location.id, skuId, parQty: 3 }, owner);
    const belowPar = async () => (await runCommand("get_beer_overview", {}, owner) as { taproomBelowPar: number }).taproomBelowPar;
    expect(await belowPar()).toBe(1);
    await runCommand("update_sku", { skuId, active: false }, owner);
    expect(await belowPar()).toBe(0);
    await runCommand("update_sku", { skuId, active: true }, owner);
    expect(await belowPar()).toBe(1);
  });

  it("aggregates more than 1000 pars, stock rows and signed customer keg balances", async () => {
    const own = await makeBrewery();
    const [owner, location, catalog, customer] = await Promise.all([
      makeStaffCtx(own.id),
      seedLocation(own.id, { uses: ["taproom"] }),
      seedCatalog(own.id),
      seedCustomer(own.id),
    ]);
    // Set-based fixtures exercise every source grid beyond PostgREST's row cap
    // without issuing thousands of HTTP requests or returning the fixture grids.
    // 150 SKUs × 14 locations keeps the unrelated per-SKU ATP read realistic.
    // Each side of the threshold has 1050 pairs, so truncating either source
    // to 1000 rows must change the result, regardless of row ordering.
    sql(`
      with brands as (
        insert into public.brands (brewery_id, name)
        select '${own.id}', 'Grid ' || n from generate_series(1, 150) n returning id, name
      )
      insert into public.skus (brewery_id, brand_id, format_id, name)
      select '${own.id}', id, '${catalog.formatId}', name from brands;

      with locations as (
        insert into public.locations (brewery_id, name, uses)
        select '${own.id}', 'Grid ' || lpad(n::text, 2, '0'), array['taproom']::public.location_kind[]
        from generate_series(1, 14) n returning id
      )
      insert into public.bins (brewery_id, location_id, name)
      select '${own.id}', id, 'Cold' from locations;

      insert into public.taproom_pars (brewery_id, location_id, sku_id, par_qty)
      select '${own.id}', l.id, s.id, 2 from public.skus s
      cross join public.locations l
      where s.brewery_id = '${own.id}' and s.id <> '${catalog.skuId}'
        and l.brewery_id = '${own.id}' and l.id <> '${location.id}';

      insert into public.inventory_movements (brewery_id, location_id, bin_id, sku_id, qty, type, created_by)
      select '${own.id}', l.id, bin.id, s.id,
        case when l.name <= 'Grid 07' then 1 else 2 end, 'opening_balance', '${owner.userId}'
      from public.skus s cross join public.locations l
      join public.bins bin on bin.location_id = l.id and bin.brewery_id = l.brewery_id
      where s.brewery_id = '${own.id}' and s.id <> '${catalog.skuId}'
        and l.brewery_id = '${own.id}' and l.id <> '${location.id}';

      with pools as (
        insert into public.keg_pools (brewery_id, name, kind)
        select '${own.id}', 'Grid ' || n, 'owned' from generate_series(1, 1005) n returning id
      )
      insert into public.keg_events (brewery_id, pool_id, keg_size, location_id, bin_id, customer_id, qty, reason, created_by)
      select '${own.id}', id, 'half_bbl', '${location.id}', '${location.binId}', '${customer.customerId}',
        2, 'shipped', '${owner.userId}' from pools;

      insert into public.keg_events (brewery_id, pool_id, keg_size, location_id, bin_id, customer_id, qty, reason, created_by)
      select '${own.id}', id, 'half_bbl', '${location.id}', '${location.binId}', '${customer.customerId}',
        2011, 'returned', '${owner.userId}' from public.keg_pools where brewery_id = '${own.id}' and name = 'Grid 1';
    `, true);
    expect(await runCommand("get_beer_overview", {}, owner)).toEqual({
      fgShortages: 0, taproomBelowPar: 1050, openTaps: 0, openOccupancies: 0, kegsOut: -1,
    });
  });
});

describe("get_beer_overview_aggregates SQL boundary", () => {
  it("aggregates only caller-visible tenant rows, including missing stock and signed keg balances", async () => {
    const own = await makeBrewery();
    const [owner, production, selling, handling, location, catalog, customer] = await Promise.all([
      makeStaffCtx(own.id, "admin"),
      makeStaffCtx(own.id, "brewer"),
      makeStaffCtx(own.id, "sales"),
      makeStaffCtx(own.id, "warehouse"),
      seedLocation(own.id, { uses: ["taproom"] }),
      seedCatalog(own.id),
      seedCustomer(own.id),
    ]);
    const pool = await ins("keg_pools", { brewery_id: own.id, name: "Owned", kind: "owned" });
    await ins("taproom_pars", { brewery_id: own.id, location_id: location.id, sku_id: catalog.skuId, par_qty: 2 });
    for (const [reason, qty] of [["shipped", 2], ["returned", 5]] as const) {
      await ins("keg_events", {
        brewery_id: own.id, pool_id: pool.id, keg_size: "half_bbl", location_id: location.id,
        bin_id: location.binId, customer_id: customer.customerId, created_by: owner.userId, reason, qty,
      });
    }
    const buyer = await makeCustomerUser(customer.customerId);
    const buyerDb = await asUser(buyer.email);
    for (const ctx of [owner, production, selling, handling]) {
      const result = await ctx.db.rpc("get_beer_overview_aggregates", { p_brewery: own.id });
      expect(result.error).toBeNull();
      expect(result.data).toEqual([{ taproom_below_par: 1, kegs_out: -3 }]);
      expect(await runCommand("get_beer_overview", {}, ctx)).toEqual({
        fgShortages: 0, taproomBelowPar: 1, openTaps: 0, openOccupancies: 0, kegsOut: -3,
      });
    }
    // Both another tenant's staff and this tenant's buyer see none of its metrics.
    for (const db of [adminCtx.db, buyerDb]) {
      const result = await db.rpc("get_beer_overview_aggregates", { p_brewery: own.id });
      expect(result.error).toBeNull();
      expect(result.data).toEqual([{ taproom_below_par: 0, kegs_out: 0 }]);
    }
  });

  it("uses the full overview for taproom plus brewer, but keeps taproom-only stock", async () => {
    const taproom = await makeStaffCtx(b.id, "taproom");
    const combined = await makeStaffCtx(b.id, ["brewer", "taproom"]);
    expect(await runCommand("get_beer_overview", {}, taproom)).toEqual({ taproomStock: [] });
    const overview = await runCommand("get_beer_overview", {}, combined) as Record<string, unknown>;
    expect(overview).not.toHaveProperty("taproomStock");
    expect(overview).toHaveProperty("openOccupancies", 0);
  });
});

describe("defaultWorkKinds", () => {
  it("unions all held roles without duplicate chips or role-order dependence", () => {
    const expected = ["orders", "batches", "runs", "POs"];
    expect(defaultWorkKinds(["sales", "brewer"])).toEqual(expected);
    expect(defaultWorkKinds(["brewer", "sales"])).toEqual(expected);
    expect(defaultWorkKinds(["warehouse", "brewer"])).toEqual(["orders", "transfers", "batches", "runs", "POs", "routes"]);
    expect(defaultWorkKinds(["taproom"])).toEqual([]);
    expect(defaultWorkKinds(["admin", "sales"])).toEqual(["orders", "transfers", "batches", "runs", "POs", "routes"]);
  });
});

describe("list_work", () => {
  it("unions Today rows with the open documents the role may open, tagged by chip", async () => {
    const wh = await ins("locations", { brewery_id: b.id, name: "WH", uses: ["warehouse"] });
    const brand = await ins("brands", { brewery_id: b.id, name: "IPA" });
    const format = await ins("formats", { brewery_id: b.id, name: "1/2 bbl keg", basis: "packaged", package_type: "keg", keg_size: "half_bbl", bbl_per_unit: 0.5 });
    const sku = await ins("skus", { brewery_id: b.id, brand_id: brand.id, format_id: format.id, name: "IPA 1/2bbl" });
    const wholesale = await channelId(b.id, "Wholesale");
    const customer = await ins("customers", { brewery_id: b.id, name: "Bar", type: "retailer", state: "PA", sale_channel_id: wholesale });
    await priceSku(b.id, { saleChannelId: wholesale, brandId: brand.id, formatId: format.id, cents: 12000 });
    const shipTo = await ins("ship_tos", { brewery_id: b.id, customer_id: customer.id, label: "m", address1: "1", city: "P", state: "PA", zip: "19100" });
    const order = await runCommand("create_order", { kind: "wholesale", customerId: customer.id, shipToId: shipTo.id, fromLocationId: wh.id, requestedShipDate: "2026-09-09", lines: [{ skuId: sku.id, qty: 1 }] }, adminCtx) as { order_id: string };
    await runCommand("submit_order", { orderId: order.order_id }, adminCtx);
    const vendor = await runCommand("upsert_vendor", { name: "Malt Co" }, adminCtx) as { id: string };
    const malt = await runCommand("upsert_material", { name: "2-row", category: "malt", baseUom: "lb", purchaseUom: "lb" }, adminCtx) as { id: string };
    const po = await runCommand("create_purchase_order", { vendorId: vendor.id, lines: [{ materialId: malt.id, qtyOrdered: 5 }] }, adminCtx) as { id: string };

    const kinds = async (ctx: Ctx) => (await runCommand("list_work", {}, ctx) as WorkRow[]).map((r) => `${r.kind}:${r.href}`);
    expect(await kinds(sales)).toContain(`orders:/orders/${order.order_id}/confirm`);
    expect(await kinds(sales)).not.toContain(`POs:/purchase-orders/${po.id}`);
    expect(await kinds(warehouse)).toContain(`POs:/purchase-orders/${po.id}`);
    expect((await kinds(brewer)).some((k) => k.startsWith("routes:"))).toBe(false);
    // A PO row offers what the Purchase orders list offers: purchaseOrderNext's verb and tone.
    const poRow = async () => (await runCommand("list_work", {}, adminCtx) as WorkRow[]).find((r) => r.id === po.id);
    expect(await poRow()).toMatchObject({ verb: "Mark sent", tone: "info" });
    expect((await admin.from("purchase_orders").update({ status: "partially_received", sent_via: "external", ordered_on: "2026-09-01" }).eq("id", po.id)).error).toBeNull();
    expect(await poRow()).toMatchObject({ label: expect.stringMatching(/^PO-\d+ · Malt Co$/), poNumber: expect.stringMatching(/^PO-\d+$/), supplierName: "Malt Co", detail: "partially received", verb: "Receive", tone: "attention" });
    const all = await runCommand("list_work", {}, adminCtx) as WorkRow[];
    for (const r of all) expect(["orders", "transfers", "batches", "runs", "POs", "routes"]).toContain(r.kind);
    // #759: a route row counts its stops without list_work reading them; a returned route is not in motion.
    const open = await ins("routes", { brewery_id: b.id, name: "Tuesday", delivery_date: "2026-09-09" });
    await ins("routes", { brewery_id: b.id, name: "Done", delivery_date: "2026-09-01", departed_at: "2026-09-01T08:00:00Z", returned_at: "2026-09-01T17:00:00Z" });
    const routes = (await runCommand("list_work", {}, adminCtx) as WorkRow[]).filter((r) => r.kind === "routes");
    expect(routes).toEqual([expect.objectContaining({ id: open.id, label: "Tuesday", detail: "0 stops · Sep 9, 2026", href: `/routes/${open.id}`, verb: "Assign", dueAt: "2026-09-09", routeState: "planned" })]);
    expect(await runCommand("list_work", {}, sales)).toContainEqual(expect.objectContaining({ id: open.id, verb: "View route" }));
    expect(all.every((r) => typeof r.label === "string" && typeof r.verb === "string")).toBe(true);
  });
});

it("sorts Work by the brewery's day, so tonight's reading comes before a purchase order due tomorrow", async () => {
  const fresh = await makeBrewery();
  const ctx = await makeStaffCtx(fresh.id, "admin");
  expect((await admin.from("breweries").update({ timezone: "America/New_York" }).eq("id", fresh.id)).error).toBeNull();
  const vessel = await ins("vessels", { brewery_id: fresh.id, name: "FV1", kind: "fermenter", capacity_bbl: 20 });
  const batch = await ins("batches", { brewery_id: fresh.id, planned_on: "2026-09-01", planned_bbl: 10, created_by: ctx.userId });
  // The reading is due a whole number of days later at the same clock time: 9 PM in New York is 01:00 UTC the next day.
  await ins("vessel_occupancies", { brewery_id: fresh.id, vessel_id: vessel.id, batch_id: batch.id, started_at: "2026-09-02T01:00:00Z", initial_bbl: 10 });
  const vendor = await ins("vendors", { brewery_id: fresh.id, name: "Malt Co" });
  const reading = (await runCommand("list_work", {}, ctx) as WorkRow[]).find(row => row.dueAt?.includes("T01:00:00"))!;
  const utcDay = reading.dueAt!.slice(0, 10);
  const po = await ins("purchase_orders", { brewery_id: fresh.id, vendor_id: vendor.id, status: "sent", sent_via: "external", ordered_on: "2026-09-01", expected_on: utcDay, created_by: ctx.userId });
  const rows = await runCommand("list_work", {}, ctx) as WorkRow[];
  expect(rows.map(row => row.id).filter(id => id === reading.id || id === po.id)).toEqual([reading.id, po.id]);
});

it("distinguishes an empty queue from a completed action on a new brewery's actual reads", async () => {
  const owner = await makeStaffCtx((await makeBrewery()).id, "admin");
  const reads = {
    list_orders: "no_orders_on_page", list_routes: "no_matching_routes", list_stock_transfers: "no_matching_transfers",
    list_batches: "no_matching_batches", list_occupancies: "empty", list_packaging_runs: "no_open_runs",
    list_invoices: "empty", list_purchase_orders: "no_purchase_orders", get_atp: "no_stock",
    get_square_connected: "disconnected", get_first_run_state: "setup_required",
  };
  for (const [name, state] of Object.entries(reads)) {
    const result = boundToolResult(await runCommand(name, {}, owner), { name, ctx: owner });
    expect(result.workflow?.state, name).toBe(state);
  }
});

describe("get_first_run_state", () => {
  it("is all false on a new brewery and flips as setup lands", async () => {
    const fresh = await makeBrewery();
    const owner = await makeStaffCtx(fresh.id, "admin");
    expect(await runCommand("get_first_run_state", {}, owner)).toEqual({ hasLocation: false, hasBrand: false, hasMovement: false, hasStaff: false });
    await runCommand("create_location", { name: "WH", uses: ["warehouse"] }, owner);
    await makeStaffCtx(fresh.id, "sales");
    expect(await runCommand("get_first_run_state", {}, owner)).toMatchObject({ hasLocation: true, hasBrand: false, hasStaff: true });
  });

  const hasStaff = async (ctx: Ctx) => (await runCommand("get_first_run_state", {}, ctx) as { hasStaff: boolean }).hasStaff;

  it("counts a new-account invitee as staff from their first sign-in, not from the invitation (#2634)", async () => {
    const owner = await makeStaffCtx((await makeBrewery()).id, "admin");
    const invite = async () => {
      const email = `${crypto.randomUUID()}@test.local`;
      return { email, ...await runCommand("invite_staff", { email, role: "brewer" }, owner) as { userId: string } };
    };
    const removed = await invite();
    expect(await hasStaff(owner)).toBe(false);
    await runCommand("revoke_staff", { userId: removed.userId }, owner);
    expect(await hasStaff(owner)).toBe(false);

    const brewer = await invite();
    expect((await admin.auth.admin.updateUserById(brewer.userId, { password: "test-password-1", email_confirm: true })).error).toBeNull();
    expect(await hasStaff(owner)).toBe(false);
    const db = await asUser(brewer.email);
    expect(await hasStaff(owner)).toBe(true);
    // Brewer cannot read the team list, but is the person who joined.
    expect(await hasStaff({ ...owner, db, userId: brewer.userId, roles: ["brewer"] })).toBe(true);
  });

  it("does not count a pending admin after the only joined member becomes a brewer", async () => {
    const owner = await makeStaffCtx((await makeBrewery()).id, "admin");
    await runCommand("invite_staff", { email: `${crypto.randomUUID()}@test.local`, role: "admin" }, owner);
    await runCommand("update_staff_role", { userId: owner.userId, roles: ["brewer"] }, owner);
    const brewer: Ctx = { ...owner, roles: ["brewer"] };
    expect(await hasStaff(brewer)).toBe(false);
    await expect(runCommand("list_team_members", {}, brewer)).rejects.toThrow(/permission denied/);
  });

  it("reports joined staff to Taproom but not to another brewery", async () => {
    const taproom = await makeStaffCtx(b.id, "taproom");
    expect(await hasStaff(taproom)).toBe(true);
    const outsider = await makeStaffCtx((await makeBrewery()).id);
    const result = await outsider.db.rpc("has_joined_staff", { p_brewery: b.id });
    expect(result.error).toBeNull();
    expect(result.data).toBe(false);
  });

  it("counts an existing account as staff only after it accepts (#2634)", async () => {
    const owner = await makeStaffCtx((await makeBrewery()).id, "admin");
    const guest = await makeStaff(b.id, "sales");
    const { inviteId } = await runCommand("invite_staff", { email: guest.email, role: "sales" }, owner) as { inviteId: string };
    expect(await hasStaff(owner)).toBe(false);
    const recipient: PreTenantCtx = { db: await asUser(guest.email), userId: guest.id, breweryId: null, roles: [] };
    await runCommand("accept_account_invitation", { inviteId }, recipient);
    expect(await hasStaff(owner)).toBe(true);
  });
});
