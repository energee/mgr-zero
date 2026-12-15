import { beforeAll, describe, expect, it } from "vitest";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database";
import { publicEnv } from "@/lib/env/public";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import { admin, asUser, makeBrewery, makeCustomerUser, priceSku, seedCatalog, seedCustomer, sql } from "./helpers";
import "@/lib/commands/all";

type CatalogRow = { skuId: string; unitPriceCents: number; badge: string | null; releases: { releaseId: string; shipsFrom: string; badge: string }[] };
let buyer: Ctx;
let email: string, releaseSkuId: string, priceOnlySkuId: string, stockSkuIds: string[], releaseIds: string[];

beforeAll(async () => {
  const brewery = await makeBrewery();
  const customer = await seedCustomer(brewery.id);
  const user = await makeCustomerUser(customer.customerId);
  email = user.email;
  buyer = { db: await asUser(email), userId: user.id, breweryId: brewery.id, roles: ["customer"], customerId: customer.customerId };
  const catalog = await seedCatalog(brewery.id, { product: "Release only", sku: "Release only case" });
  releaseSkuId = catalog.skuId;
  await priceSku(brewery.id, { saleChannelId: customer.saleChannelId, brandId: catalog.brandId, formatId: catalog.formatId, cents: 3600 });
  // One priced format shared by every brand keeps the fixture small. Stock
  // offers and releases independently cross the API cap; the latter all belong
  // to one SKU so truncating them cannot hide behind a complete SKU count.
  sql(`begin;
    update public.skus set portal_from_stock = false where id = '${releaseSkuId}';
    with brands as (
      insert into public.brands (brewery_id, name, price_group_id)
      select '${brewery.id}', 'Stock ' || lpad(g::text, 4, '0'), price_group_id
      from public.brands cross join generate_series(1, 1001) g where id = '${catalog.brandId}' returning id, name
    )
    insert into public.skus (brewery_id, brand_id, format_id, name)
    select '${brewery.id}', id, '${catalog.formatId}', name || ' case' from brands;
    insert into public.releases (brewery_id, sku_id, qty, ships_from, released_by)
    select '${brewery.id}', '${releaseSkuId}', 30, date '2030-01-01' + (g % 3), '${user.id}'
    from generate_series(1, 1002) g;
    commit;`, true);
  stockSkuIds = sql(`select id from public.skus where brewery_id = '${brewery.id}' and portal_from_stock order by name, id`, true);
  releaseIds = sql(`select id from public.releases where brewery_id = '${brewery.id}' order by ships_from, id`, true);
  const priceOnly = await seedCatalog(brewery.id, { product: "Price only", sku: "Price only case" });
  priceOnlySkuId = priceOnly.skuId;
  await priceSku(brewery.id, { saleChannelId: customer.saleChannelId, brandId: priceOnly.brandId, formatId: priceOnly.formatId, cents: 3600 });
  expect((await admin.from("skus").update({ active: false, portal_from_stock: false }).eq("id", priceOnlySkuId)).error).toBeNull();
});

describe("complete buyer catalog", () => {
  it("keeps every priced stock offer and every release past the API cap, with stable ordering and buyer-safe fields", async () => {
    const rows = await runCommand("portal_catalog", {}, buyer) as CatalogRow[];
    expect(rows.map(row => row.skuId)).toEqual([releaseSkuId, ...stockSkuIds]);
    expect(rows.filter(row => row.skuId !== releaseSkuId).every(row => row.badge === "out" && row.releases.length === 0)).toBe(true);
    expect(rows.every(row => row.unitPriceCents === 3600 && !("qty" in row) && !("qbo_item_id" in row))).toBe(true);
    const releases = rows.find(row => row.skuId === releaseSkuId)!;
    expect(releases.badge).toBeNull();
    expect(releases.releases.map(row => row.releaseId)).toEqual(releaseIds);
    expect(releases.releases.every(row => row.badge === "in")).toBe(true);
    expect(await runCommand("portal_catalog", {}, buyer)).toEqual(rows);
  });

  it.each([
    ["portal_sku_prices", "Portal prices"],
    ["portal_availability", "Portal availability"],
    ["portal_releases", "Portal releases"],
  ])("refuses a partial catalog when %s changes between pages", async (source, label) => {
    let changed = false;
    const db = createClient<Database>(publicEnv.supabaseUrl, publicEnv.supabasePublishableKey, {
      auth: { persistSession: false },
      global: { fetch: async (input, init) => {
        const response = await globalThis.fetch(input, init);
        const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
        if (!changed && url.pathname.endsWith(`/${source}`) && url.searchParams.get("offset") === "0") {
          changed = true;
          if (source === "portal_sku_prices") {
            expect((await admin.from("skus").update({ active: true }).eq("id", priceOnlySkuId)).error).toBeNull();
          } else if (source === "portal_availability") {
            expect((await admin.from("skus").update({ portal_from_stock: false }).eq("id", stockSkuIds[0])).error).toBeNull();
          } else {
            sql(`update public.releases set withdrawn_at = now() where id = '${releaseIds[0]}'`, true);
          }
        }
        return response;
      } },
    });
    expect((await db.auth.signInWithPassword({ email, password: "test-password-1" })).error).toBeNull();
    try {
      await expect(runCommand("portal_catalog", {}, { ...buyer, db })).rejects.toMatchObject({ message: `${label} changed while loading. Reload and try again.`, status: 409 });
      expect(changed).toBe(true);
    } finally {
      if (source === "portal_sku_prices") await admin.from("skus").update({ active: false }).eq("id", priceOnlySkuId);
      else if (source === "portal_availability") await admin.from("skus").update({ portal_from_stock: true }).eq("id", stockSkuIds[0]);
      else sql(`update public.releases set withdrawn_at = null where id = '${releaseIds[0]}'`, true);
    }
  });
});
