import type { Database } from "@/lib/supabase/database";
import { describe, expect, it } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { runCommand } from "@/lib/commands/registry";
import { publicEnv } from "@/lib/env/public";
import { assembleFinishedGoods, toFinishedGoodsViewProps } from "@/lib/mgr/finished-goods-view";
import { admin, insertFixture, makeBrewery, makeStaff, makeStaffCtx, priceSku, seedCatalog, seedCustomer, seedLocation } from "./helpers";
import "@/lib/commands/all";

type StockRow = { brewery_id: string; sku_id: string; qty: string };
type SkuRow = { id: string; name: string; brands: { name: string } | null };

const fixtureId = (prefix: string, index: number) =>
  `${prefix}-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;

describe("complete finished-goods reads", () => {
  it("filters active SKU data and pagination counts while omission still includes inactive rows", async () => {
    const brewery = await makeBrewery();
    const ctx = await makeStaffCtx(brewery.id, "admin");
    const catalog = await seedCatalog(brewery.id);
    const base = await admin.from("skus").select("brand_id, format_id").eq("id", catalog.skuId).single();
    expect(base.error).toBeNull();
    const prefix = crypto.randomUUID().slice(0, 8);
    const brandPrefix = crypto.randomUUID().slice(0, 8);
    const brands = Array.from({ length: 1_001 }, (_, index) => ({ id: fixtureId(brandPrefix, index + 1), brewery_id: brewery.id, name: `Inactive brand ${index}` }));
    expect((await admin.from("brands").insert(brands)).error).toBeNull();
    const rows = brands.map((brand, index) => ({ id: fixtureId(prefix, index + 1), brewery_id: brewery.id, brand_id: brand.id, format_id: base.data!.format_id, name: `Inactive ${index}`, active: false }));
    expect((await admin.from("skus").insert(rows)).error).toBeNull();
    const active = await runCommand("list_skus", { active: true }, ctx) as { id: string }[];
    expect(active.map(sku => sku.id)).toEqual([catalog.skuId]);
    expect(await runCommand("list_skus", { active: false }, ctx)).toHaveLength(1_001);
    expect(await runCommand("list_skus", {}, ctx)).toHaveLength(1_002);
  });
  // #759: the tap board offers only active keg SKUs; it used to read every SKU and filter.
  it("keeps only SKUs whose format packages that type when packageType is supplied", async () => {
    const brewery = await makeBrewery();
    const ctx = await makeStaffCtx(brewery.id, "admin");
    const keg = await seedCatalog(brewery.id, { product: "Keg brand", sku: "Half keg", packageType: "keg", bblPerUnit: 0.5 });
    const can = await seedCatalog(brewery.id, { product: "Can brand", sku: "Case", packageType: "can" });
    const kegs = await runCommand("list_skus", { packageType: "keg", active: true }, ctx) as { id: string }[];
    expect(kegs.map(sku => sku.id)).toEqual([keg.skuId]);
    expect((await runCommand("list_skus", {}, ctx) as { id: string }[]).map(sku => sku.id).sort()).toEqual([keg.skuId, can.skuId].sort());
  });
  it("assembles every owned stock row beyond the PostgREST row cap", async () => {
    const brewery = await makeBrewery();
    const ctx = await makeStaffCtx(brewery.id, "admin");
    const location = await seedLocation(brewery.id, { uses: ["taproom"] });
    const format = await admin.from("formats").insert({
      brewery_id: brewery.id,
      name: `Complete ${crypto.randomUUID()}`,
      basis: "packaged",
      package_type: "can",
      bbl_per_unit: 0.01,
    }).select("id").single();
    expect(format.error).toBeNull();

    const brandPrefix = crypto.randomUUID().slice(0, 8);
    const skuPrefix = crypto.randomUUID().slice(0, 8);
    const brandRows = Array.from({ length: 1_001 }, (_, index) => ({
      id: fixtureId(brandPrefix, index + 1),
      brewery_id: brewery.id,
      name: `Complete brand ${String(index + 1).padStart(4, "0")}`,
    }));
    const skuRows = brandRows.map((brand, index) => ({
      id: fixtureId(skuPrefix, index + 1),
      brewery_id: brewery.id,
      brand_id: brand.id,
      format_id: format.data!.id,
      name: index === 1_000 ? "Cap target" : `Complete SKU ${String(index + 1).padStart(4, "0")}`,
    }));
    expect((await admin.from("brands").insert(brandRows)).error).toBeNull();
    expect((await admin.from("skus").insert(skuRows)).error).toBeNull();

    const target = skuRows.at(-1)!;
    insertFixture("inventory_movements", skuRows.map((sku) => ({
      brewery_id: brewery.id,
      sku_id: sku.id,
      location_id: location.id,
      bin_id: location.binId,
      qty: sku.id === target.id ? 7 : 1,
      type: "opening_balance",
      created_by: ctx.userId,
    })));
    const binPrefix = crypto.randomUUID().slice(0, 8);
    const extraBins = Array.from({ length: 501 }, (_, index) => ({
      id: fixtureId(binPrefix, index + 1),
      brewery_id: brewery.id,
      location_id: location.id,
      name: `Complete bin ${String(index + 1).padStart(4, "0")}`,
    }));
    expect((await admin.from("bins").insert(extraBins)).error).toBeNull();
    insertFixture("inventory_movements", extraBins.map((bin) => ({
      brewery_id: brewery.id,
      sku_id: target.id,
      location_id: location.id,
      bin_id: bin.id,
      qty: 1,
      type: "opening_balance",
      created_by: ctx.userId,
    })));
    expect((await admin.from("allocations").insert(skuRows.map(sku => ({
      brewery_id: brewery.id,
      sku_id: sku.id,
      qty: sku.id === target.id ? 3 : 1,
      source: "taproom_standing" as const,
      ref: location.id,
    })))).error).toBeNull();
    expect((await admin.from("taproom_pars").insert(skuRows.map(sku => ({
      brewery_id: brewery.id, location_id: location.id, sku_id: sku.id, par_qty: sku.id === target.id ? 510 : 1,
    })))).error).toBeNull();

    const taproom = { locationId: location.id };
    const suggestions = await runCommand("replenishment_suggestions", taproom, ctx) as { skuId: string; onHand: number; suggested: number }[];
    expect(new Set(suggestions.map(row => row.skuId)).size).toBe(skuRows.length);
    expect(suggestions.filter(row => row.suggested > 0)).toEqual([
      expect.objectContaining({ skuId: target.id, onHand: 508, suggested: 2 }),
    ]);
    const holds = await runCommand("list_standing_allocations", taproom, ctx) as { sku_id: string; qty: number }[];
    expect(new Set(holds.map(row => row.sku_id)).size).toBe(skuRows.length);
    expect(holds.find(row => row.sku_id === target.id)?.qty).toBe(3);

    const foreign = await makeBrewery();
    const foreignCtx = await makeStaffCtx(foreign.id, "admin");
    const foreignLocation = await seedLocation(foreign.id);
    const foreignSku = await seedCatalog(foreign.id, { product: "Foreign stock" });
    insertFixture("inventory_movements", {
      brewery_id: foreign.id,
      sku_id: foreignSku.skuId,
      location_id: foreignLocation.id,
      bin_id: foreignLocation.binId,
      qty: 99,
      type: "opening_balance",
      created_by: foreignCtx.userId,
    });

    const [skus, binRows, atpRows] = await Promise.all([
      runCommand("list_skus", {}, ctx) as Promise<SkuRow[]>,
      runCommand("get_bin_on_hand", {}, ctx) as Promise<StockRow[]>,
      runCommand("get_atp", {}, ctx) as Promise<StockRow[]>,
    ]);
    const model = toFinishedGoodsViewProps(assembleFinishedGoods(skus, binRows, atpRows));

    expect({ binRows: binRows.length, atpRows: atpRows.length, assembled: model.rows.length })
      .toEqual({ binRows: 1_502, atpRows: 1_001, assembled: 1_001 });
    expect(binRows.every((row) => row.brewery_id === brewery.id && row.sku_id !== foreignSku.skuId)).toBe(true);
    expect(atpRows.every((row) => row.brewery_id === brewery.id && row.sku_id !== foreignSku.skuId)).toBe(true);
    expect(model.rows.find((row) => row.name.endsWith("Cap target")))
      .toMatchObject({ onHand: "508", allocated: "3", atp: "505" });

    const customer = await seedCustomer(brewery.id);
    await priceSku(brewery.id, {
      saleChannelId: customer.saleChannelId,
      brandId: target.brand_id,
      formatId: format.data!.id,
      cents: 3600,
    });
    const created = await runCommand("create_order", {
      kind: "wholesale",
      customerId: customer.customerId,
      shipToId: customer.shipToId,
      fromLocationId: location.id,
      lines: [{ skuId: target.id, qty: 4 }],
    }, ctx) as { order_id: string };
    await runCommand("submit_order", { orderId: created.order_id }, ctx);
    const order = await runCommand("get_order", { orderId: created.order_id }, ctx) as {
      atp: { sku_id: string; qty: number }[];
      sourceOnHand: { sku_id: string; qty: number }[];
    };
    expect(order.sourceOnHand).toEqual([{ sku_id: target.id, qty: 508 }]);
    expect(order.atp).toEqual([{ brewery_id: brewery.id, sku_id: target.id, qty: 505 }]);

    const lowId = fixtureId("00000000", Number.parseInt(crypto.randomUUID().slice(-8), 16));
    const highId = fixtureId("ffffffff", Number.parseInt(crypto.randomUUID().slice(-8), 16));
    const churnBrands = ["Low churn", "High churn"].map((name) => ({ brewery_id: brewery.id, name: `${name} ${crypto.randomUUID()}` }));
    const insertedBrands = await admin.from("brands").insert(churnBrands).select("id");
    expect(insertedBrands.error).toBeNull();
    expect((await admin.from("skus").insert([
      { id: lowId, brewery_id: brewery.id, brand_id: insertedBrands.data![0].id, format_id: format.data!.id, name: "Low churn SKU" },
      { id: highId, brewery_id: brewery.id, brand_id: insertedBrands.data![1].id, format_id: format.data!.id, name: "High churn SKU" },
    ])).error).toBeNull();
    await runCommand("set_standing_allocation", { locationId: location.id, skuId: lowId, qty: 1 }, ctx);

    let churned = false;
    const staff = await makeStaff(brewery.id, "admin");
    const db = createClient<Database>(publicEnv.supabaseUrl, publicEnv.supabasePublishableKey, {
      auth: { persistSession: false },
      global: { fetch: async (input, init) => {
        const response = await globalThis.fetch(input, init);
        const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
        const range = new Headers(init?.headers).get("range");
        if (!churned && url.pathname.endsWith("/atp") && init?.method !== "HEAD"
          && (range === "0-499" || url.searchParams.get("limit") === "500")) {
          churned = true;
          await runCommand("set_standing_allocation", { locationId: location.id, skuId: lowId, qty: 0 }, ctx);
          await runCommand("set_standing_allocation", { locationId: location.id, skuId: highId, qty: 1 }, ctx);
        }
        return response;
      } },
    });
    expect((await db.auth.signInWithPassword({ email: staff.email, password: "test-password-1" })).error).toBeNull();
    await expect(runCommand("get_atp", {}, { db, userId: staff.id, breweryId: brewery.id, roles: ["admin"] }))
      .rejects.toMatchObject({ status: 409, code: "conflict", message: expect.stringMatching(/changed while loading/i) });
    expect(churned).toBe(true);
  }, 30_000);
});
