// Program 14 P3: a menu is derived from one mapped location/bin/channel,
// while website readers see only explicitly published safe rows.
import { describe, expect, it } from "vitest";
import { runCommand } from "@/lib/commands/registry";
import { toPosMenuModel, type PosMenuSnapshot } from "@/lib/mgr/pos-view";
import "@/lib/commands/all";
import {
  admin,
  channelId,
  makeBrewery,
  makeStaffCtx,
  priceSku,
  seedCatalog,
  seedLocation,
  seedPour,
  seedPriceGroup,
  sql,
} from "./helpers";

async function connectedLocation(breweryId: string, externalLocationId: string, locationId: string) {
  const connection = await admin.from("pos_connections").insert({
    brewery_id: breweryId,
    merchant_id: `merchant-${crypto.randomUUID()}`,
    state: "connected",
    credential_version: 1,
  }).select("id").single();
  expect(connection.error).toBeNull();
  const location = await admin.from("pos_locations").insert({
    brewery_id: breweryId,
    connection_id: connection.data!.id,
    external_location_id: externalLocationId,
    external_name: `Square ${externalLocationId}`,
    external_status: "ACTIVE",
    location_id: locationId,
  });
  expect(location.error).toBeNull();
  return connection.data!.id as string;
}

async function pouredFormat(breweryId: string, brandId: string, name = "Pint", ounces = 16) {
  return seedPour(breweryId, { brandId, name, ounces });
}

const execution = () => ({ requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() });

describe("derived POS menus", () => {
  it("offers poured formats only from active keg stock in the configured bin", async () => {
    const brewery = await makeBrewery();
    const ctx = await makeStaffCtx(brewery.id, "admin");
    const taproom = await seedLocation(brewery.id, { name: "Taproom", uses: ["taproom"] });
    const other = await seedLocation(brewery.id, { name: "Other", uses: ["taproom"] });
    await connectedLocation(brewery.id, "L1", taproom.id);
    const channel = await channelId(brewery.id, "Taproom");
    const keg = await seedCatalog(brewery.id, { product: "Hazy", sku: "Hazy half", packageType: "keg", bblPerUnit: 0.5, format: "Half bbl" });
    const pintId = await pouredFormat(brewery.id, keg.brandId);
    await priceSku(brewery.id, { saleChannelId: channel, brandId: keg.brandId, formatId: pintId, cents: 700 });

    await expect(runCommand("configure_pos_menu", {
      posLocationId: "L1", binId: taproom.binId, saleChannelId: channel,
    }, ctx, execution())).resolves.toMatchObject({ configured: true, publicId: expect.any(String) });

    const empty = await runCommand("get_pos_menu", { posLocationId: "L1" }, ctx) as Required<NonNullable<import("@/lib/mgr/pos-view").PosMenuSnapshot>>;
    expect(empty.items).toEqual([]);
    expect(empty.excluded).toContainEqual(expect.objectContaining({ formatId: pintId, reason: "out_of_stock" }));

    await runCommand("record_movement", {
      skuId: keg.skuId, locationId: other.id, binId: other.binId, qty: 2, type: "opening_balance",
    }, ctx, execution());
    expect((await runCommand("get_pos_menu", { posLocationId: "L1" }, ctx) as Required<NonNullable<import("@/lib/mgr/pos-view").PosMenuSnapshot>>).items).toEqual([]);

    await runCommand("record_movement", {
      skuId: keg.skuId, locationId: taproom.id, binId: taproom.binId, qty: 3, type: "opening_balance",
    }, ctx, execution());
    const stocked = await runCommand("get_pos_menu", { posLocationId: "L1" }, ctx) as Required<NonNullable<import("@/lib/mgr/pos-view").PosMenuSnapshot>>;
    expect(stocked.items).toContainEqual(expect.objectContaining({
      formatId: pintId,
      brand: "Hazy",
      format: "Pint",
      ounces: 16,
      priceCents: 700,
      priceSource: "format",
      available: true,
      sources: [expect.objectContaining({ skuId: keg.skuId, name: "Hazy half", format: "Half bbl", qty: 3 })],
    }));

    await runCommand("set_pos_price_override", {
      posLocationId: "L1", formatId: pintId, brandId: keg.brandId, unitPriceCents: 650,
    }, ctx, execution());
    await runCommand("set_pos_website_publication", {
      posLocationId: "L1", formatId: pintId, brandId: keg.brandId, published: true,
    }, ctx, execution());

    await admin.from("skus").update({ active: false }).eq("id", keg.skuId);
    const inactive = await runCommand("get_pos_menu", { posLocationId: "L1" }, ctx) as Required<NonNullable<import("@/lib/mgr/pos-view").PosMenuSnapshot>>;
    expect(inactive.items).toEqual([]);
    expect(inactive.excluded).toContainEqual({
      brandId: keg.brandId,
      formatId: pintId,
      brand: "Hazy",
      format: "Pint",
      ounces: 16,
      priceCents: 650,
      priceOverrideCents: 650,
      priceSource: "override",
      available: false,
      websitePublished: true,
      sources: [],
      reason: "no_active_keg",
    });
    await expect(runCommand("get_pos_menu_item", { posLocationId: "L1", formatId: pintId, brandId: keg.brandId }, ctx))
      .resolves.toEqual({ ...inactive.excluded[0], formatPriceCents: 700 });
  });

  it("offers a case in the configured bin as six four-packs at the channel's four-pack price", async () => {
    const brewery = await makeBrewery();
    const ctx = await makeStaffCtx(brewery.id, "admin");
    const taproom = await seedLocation(brewery.id, { name: "Taproom", uses: ["taproom"] });
    await connectedLocation(brewery.id, "L1", taproom.id);
    const channel = await channelId(brewery.id, "Taproom");
    const four = await admin.from("formats").insert({
      brewery_id: brewery.id, name: "Four Pack", basis: "packaged", package_type: "can", bbl_per_unit: 0.01612903, units_per_case: 4,
    }).select("id").single();
    expect(four.error).toBeNull();
    const fourId = four.data!.id as string;
    const kase = await seedCatalog(brewery.id, { product: "Hanno", sku: "Hanno case", packageType: "can", bblPerUnit: 0.09677419, format: "Case" });
    await runCommand("replace_format_components", { formatId: kase.formatId, components: [{ childFormatId: fourId, qty: 6 }] }, ctx);
    await priceSku(brewery.id, { saleChannelId: channel, brandId: kase.brandId, formatId: fourId, cents: 1400 });
    await runCommand("configure_pos_menu", { posLocationId: "L1", binId: taproom.binId, saleChannelId: channel }, ctx, execution());

    const empty = await runCommand("get_pos_menu", { posLocationId: "L1" }, ctx) as Required<NonNullable<PosMenuSnapshot>>;
    expect(empty.packaged).toEqual([expect.objectContaining({ brandId: kase.brandId, formatId: fourId, qty: 0, available: false })]);

    await runCommand("record_movement", {
      skuId: kase.skuId, locationId: taproom.id, binId: taproom.binId, qty: 2.5, type: "opening_balance",
    }, ctx, execution());
    const stocked = await runCommand("get_pos_menu", { posLocationId: "L1" }, ctx) as Required<NonNullable<PosMenuSnapshot>>;
    expect(stocked.packaged).toEqual([{
      brandId: kase.brandId, skuId: kase.skuId, formatId: fourId, brand: "Hanno", format: "Four Pack", qty: 15, priceCents: 1400, available: true,
    }]);
    expect(stocked.items).toEqual([]);
  });

  it("keeps nullable price overrides independent per Square location and restores fallback when cleared", async () => {
    const brewery = await makeBrewery();
    const adminCtx = await makeStaffCtx(brewery.id, "admin");
    const warehouseCtx = await makeStaffCtx(brewery.id, "warehouse");
    const pricingCtx = await makeStaffCtx(brewery.id, "pricing_manager");
    const first = await seedLocation(brewery.id, { name: "Taproom" });
    const second = await seedLocation(brewery.id, { name: "Beer garden" });
    await connectedLocation(brewery.id, "L1", first.id);
    const secondConnection = (await admin.from("pos_connections").select("id").eq("brewery_id", brewery.id).single()).data!.id;
    expect((await admin.from("pos_locations").insert({
      brewery_id: brewery.id, connection_id: secondConnection, external_location_id: "L2",
      external_name: "Square L2", external_status: "ACTIVE", location_id: second.id,
    })).error).toBeNull();
    const channel = await channelId(brewery.id, "Taproom");
    const keg = await seedCatalog(brewery.id, { product: "Pils", sku: "Pils sixtel", packageType: "keg", bblPerUnit: 1 / 6, format: "Sixtel" });
    const pintId = await pouredFormat(brewery.id, keg.brandId);
    await priceSku(brewery.id, { saleChannelId: channel, brandId: keg.brandId, formatId: pintId, cents: 700 });
    for (const location of [first, second]) {
      await runCommand("record_movement", { skuId: keg.skuId, locationId: location.id, binId: location.binId, qty: 1, type: "opening_balance" }, adminCtx, execution());
    }
    await runCommand("configure_pos_menu", { posLocationId: "L1", binId: first.binId, saleChannelId: channel }, adminCtx, execution());
    await runCommand("configure_pos_menu", { posLocationId: "L2", binId: second.binId, saleChannelId: channel }, adminCtx, execution());

    await runCommand("set_pos_price_override", { posLocationId: "L1", formatId: pintId, brandId: keg.brandId, unitPriceCents: 650 }, pricingCtx, execution());
    expect((await runCommand("get_pos_menu_item", { posLocationId: "L1", formatId: pintId, brandId: keg.brandId }, warehouseCtx) as unknown))
      .toMatchObject({ formatPriceCents: 700, priceCents: 650, priceSource: "override", priceOverrideCents: 650 });
    expect((await runCommand("get_pos_menu_item", { posLocationId: "L2", formatId: pintId, brandId: keg.brandId }, warehouseCtx) as unknown))
      .toMatchObject({ formatPriceCents: 700, priceCents: 700, priceSource: "format", priceOverrideCents: null });

    sql(`delete from public.channel_prices where brewery_id='${brewery.id}' and sale_channel_id='${channel}' and format_id='${pintId}'`);
    await expect(runCommand("get_pos_menu_item", { posLocationId: "L1", formatId: pintId, brandId: keg.brandId }, warehouseCtx))
      .resolves.toMatchObject({ formatPriceCents: null, priceCents: 650, priceOverrideCents: 650, available: true });
    await runCommand("set_pos_website_publication", { posLocationId: "L1", formatId: pintId, brandId: keg.brandId, published: true }, warehouseCtx, execution());
    await priceSku(brewery.id, { saleChannelId: channel, brandId: keg.brandId, formatId: pintId, cents: 700 });

    await runCommand("set_pos_price_override", { posLocationId: "L1", formatId: pintId, brandId: keg.brandId, unitPriceCents: null }, pricingCtx, execution());
    expect((await runCommand("get_pos_menu_item", { posLocationId: "L1", formatId: pintId, brandId: keg.brandId }, warehouseCtx) as unknown))
      .toMatchObject({ formatPriceCents: 700, priceCents: 700, priceSource: "format", priceOverrideCents: null });
  });

  it("separates Square prices from availability and protects channel changes at the RPC boundary", async () => {
    const brewery = await makeBrewery();
    const adminCtx = await makeStaffCtx(brewery.id, "admin");
    const warehouse = await makeStaffCtx(brewery.id, "warehouse");
    const pricing = await makeStaffCtx(brewery.id, "pricing_manager");
    const combined = await makeStaffCtx(brewery.id, ["warehouse", "pricing_manager"]);
    const location = await seedLocation(brewery.id, { name: "Taproom" });
    await connectedLocation(brewery.id, "L1", location.id);
    const channel = await channelId(brewery.id, "Taproom");
    const alternate = await channelId(brewery.id, "Wholesale");
    const keg = await seedCatalog(brewery.id, { packageType: "keg", bblPerUnit: 0.5 });
    const formatId = await pouredFormat(brewery.id, keg.brandId);
    await priceSku(brewery.id, { saleChannelId: channel, brandId: keg.brandId, formatId, cents: 700 });
    await runCommand("record_movement", {
      skuId: keg.skuId, locationId: location.id, binId: location.binId, qty: 1, type: "opening_balance",
    }, adminCtx, execution());

    const config = { posLocationId: "L1", binId: location.binId, saleChannelId: channel };
    const configureRpc = (ctx: typeof warehouse, saleChannelId: string, binId = location.binId) =>
      ctx.db.rpc("configure_pos_menu", {
        p_brewery: brewery.id, p_external_location: "L1", p_bin: binId,
        p_sale_channel: saleChannelId, p_request_id: crypto.randomUUID(),
      });
    // Choosing even the first channel is pricing management.
    expect((await configureRpc(warehouse, channel)).error?.code).toBe("42501");
    await expect(runCommand("configure_pos_menu", config, pricing, execution())).rejects.toMatchObject({ status: 403 });
    expect((await configureRpc(pricing, channel)).error?.code).toBe("42501");
    await expect(runCommand("configure_pos_menu", config, combined, execution())).resolves.toMatchObject({ configured: true });

    const override = { posLocationId: "L1", formatId, brandId: keg.brandId, unitPriceCents: 625 };
    await expect(runCommand("set_pos_price_override", override, warehouse, execution())).rejects.toMatchObject({ status: 403 });
    expect((await warehouse.db.rpc("set_pos_price_override", {
      p_brewery: brewery.id, p_external_location: "L1", p_format: formatId, p_brand: keg.brandId,
      p_unit_price_cents: 625, p_request_id: crypto.randomUUID(),
    })).error?.code).toBe("42501");
    await runCommand("set_pos_price_override", override, pricing, execution());
    await expect(runCommand("get_square_connected", {}, pricing)).resolves.toEqual({ connected: true });
    await expect(runCommand("list_pos_locations", {}, pricing)).resolves.toContainEqual(expect.objectContaining({
      externalLocationId: "L1", mgrLocationId: location.id,
    }));
    await expect(runCommand("get_pos_menu", { posLocationId: "L1" }, pricing)).resolves.toMatchObject({
      items: [expect.objectContaining({ priceCents: 625 })],
    });
    await expect(runCommand("get_pos_menu_item", { posLocationId: "L1", formatId, brandId: keg.brandId }, pricing))
      .resolves.toMatchObject({ formatPriceCents: 700, priceCents: 625 });

    // Menu projections do not grant integration, publication, or raw stock access.
    for (const table of ["pos_connections", "pos_menus", "pos_menu_lines", "inventory_movements"] as const) {
      const result = await pricing.db.from(table).select("*").eq("brewery_id", brewery.id);
      expect(result.error).toBeNull();
      expect(result.data).toEqual([]);
    }
    const website = { posLocationId: "L1", formatId, brandId: keg.brandId, published: true };
    await expect(runCommand("set_pos_website_publication", website, pricing, execution())).rejects.toMatchObject({ status: 403 });
    expect((await pricing.db.rpc("set_pos_website_publication", {
      p_brewery: brewery.id, p_external_location: "L1", p_format: formatId, p_brand: keg.brandId,
      p_published: true, p_request_id: crypto.randomUUID(),
    })).error?.code).toBe("42501");
    await runCommand("set_pos_website_publication", website, warehouse, execution());

    // Warehouse still manages the stock source, but cannot select a cheaper channel.
    const bins = await admin.from("bins").select("id").eq("location_id", location.id).neq("id", location.binId);
    expect(bins.error).toBeNull();
    const binId = bins.data![0].id;
    expect((await configureRpc(warehouse, channel, binId)).error).toBeNull();
    expect((await configureRpc(warehouse, alternate, binId)).error?.code).toBe("42501");
    await expect(runCommand("get_pos_menu", { posLocationId: "L1" }, pricing)).resolves.toMatchObject({
      bin: { id: binId }, channel: { id: channel },
    });
    await runCommand("configure_pos_menu", { ...config, saleChannelId: alternate }, combined, execution());
    await expect(runCommand("get_pos_menu", { posLocationId: "L1" }, pricing)).resolves.toMatchObject({ channel: { id: alternate } });
    await runCommand("set_pos_price_override", { ...override, unitPriceCents: null }, combined, execution());
    expect((await admin.from("pos_menu_lines").select("price_override_cents,website_published_at").eq("brewery_id", brewery.id)).data)
      .toEqual([{ price_override_cents: null, website_published_at: expect.any(String) }]);

    const foreign = await makeBrewery();
    const foreignLocation = await seedLocation(foreign.id);
    await connectedLocation(foreign.id, "FOREIGN", foreignLocation.id);
    expect((await pricing.db.rpc("get_square_connected", { p_brewery: foreign.id })).error?.code).toBe("42501");
    expect((await pricing.db.rpc("get_pos_menu", { p_brewery: foreign.id, p_external_location: "L1" })).error?.code).toBe("42501");
    expect((await pricing.db.from("pos_locations").select("*").eq("brewery_id", foreign.id)).data).toEqual([]);
    expect((await pricing.db.rpc("set_pos_price_override", {
      p_brewery: foreign.id, p_external_location: "L1", p_format: formatId, p_brand: keg.brandId,
      p_unit_price_cents: 100, p_request_id: crypto.randomUUID(),
    })).error?.code).toBe("42501");
  });

  it("keeps one beer's override and website publish on that beer when two beers share a pour", async () => {
    const brewery = await makeBrewery();
    const ctx = await makeStaffCtx(brewery.id, "admin");
    const taproom = await seedLocation(brewery.id, { name: "Taproom", uses: ["taproom"] });
    await connectedLocation(brewery.id, "L1", taproom.id);
    const channel = await channelId(brewery.id, "Taproom");
    const hazy = await seedCatalog(brewery.id, { product: "Hazy", sku: "Hazy half", packageType: "keg", bblPerUnit: 0.5, format: "Half bbl" });
    const pintId = await pouredFormat(brewery.id, hazy.brandId);
    await priceSku(brewery.id, { saleChannelId: channel, brandId: hazy.brandId, formatId: pintId, cents: 700 });
    const groupId = (await admin.from("brands").select("price_group_id").eq("id", hazy.brandId).single()).data!.price_group_id as string;
    const pils = await seedCatalog(brewery.id, { product: "Pils", sku: "Pils half", packageType: "keg", bblPerUnit: 0.5, format: "Half bbl", priceGroupId: groupId });
    for (const skuId of [hazy.skuId, pils.skuId]) {
      await runCommand("record_movement", { skuId, locationId: taproom.id, binId: taproom.binId, qty: 1, type: "opening_balance" }, ctx, execution());
    }
    const menu = await runCommand("configure_pos_menu", { posLocationId: "L1", binId: taproom.binId, saleChannelId: channel }, ctx, execution()) as { publicId: string };

    await runCommand("set_pos_price_override", { posLocationId: "L1", formatId: pintId, brandId: hazy.brandId, unitPriceCents: 650 }, ctx, execution());
    await runCommand("set_pos_website_publication", { posLocationId: "L1", formatId: pintId, brandId: hazy.brandId, published: true }, ctx, execution());

    await expect(runCommand("get_pos_menu_item", { posLocationId: "L1", formatId: pintId, brandId: hazy.brandId }, ctx))
      .resolves.toMatchObject({ brand: "Hazy", priceCents: 650, priceSource: "override", websitePublished: true });
    await expect(runCommand("get_pos_menu_item", { posLocationId: "L1", formatId: pintId, brandId: pils.brandId }, ctx))
      .resolves.toMatchObject({ brand: "Pils", priceCents: 700, priceSource: "format", websitePublished: false });
    const published = JSON.parse(sql(`select public.get_published_pos_menu('${menu.publicId}')::text`)[0]);
    expect(published.items).toEqual([expect.objectContaining({ brand: "Hazy", format: "Pint", priceCents: 650 })]);
    // Each beer's row opens its own item page.
    const snapshot = await runCommand("get_pos_menu", { posLocationId: "L1" }, ctx) as PosMenuSnapshot;
    expect(toPosMenuModel(snapshot, [{ externalLocationId: "L1", name: "Taproom" }], "L1").items.map((item) => item.href).sort()).toEqual([
      `/menu/item/${pintId}?brand=${hazy.brandId}&location=L1`, `/menu/item/${pintId}?brand=${pils.brandId}&location=L1`,
    ].sort());
  });

  it("keeps external rows separate and enforces tenant, role, and complete-read boundaries", async () => {
    const brewery = await makeBrewery();
    const adminCtx = await makeStaffCtx(brewery.id, "admin");
    const warehouseCtx = await makeStaffCtx(brewery.id, "warehouse");
    const location = await seedLocation(brewery.id, { name: "Taproom" });
    const connectionId = await connectedLocation(brewery.id, "L1", location.id);
    const channel = await channelId(brewery.id, "Taproom");
    const keg = await seedCatalog(brewery.id, { product: "Many", sku: "Many half", packageType: "keg", bblPerUnit: 0.5, format: "Half" });
    const groupId = await seedPriceGroup(brewery.id);
    await admin.from("brands").update({ price_group_id: groupId }).eq("id", keg.brandId);
    const rows = Array.from({ length: 1001 }, (_, index) => ({
      brewery_id: brewery.id, price_group_id: groupId, name: `Pour ${String(index).padStart(4, "0")}`, basis: "poured" as const, ounces: 4 + index / 100,
    }));
    expect((await admin.from("formats").insert(rows)).error).toBeNull();
    await runCommand("record_movement", { skuId: keg.skuId, locationId: location.id, binId: location.binId, qty: 1, type: "opening_balance" }, adminCtx, execution());
    await runCommand("configure_pos_menu", { posLocationId: "L1", binId: location.binId, saleChannelId: channel }, adminCtx, execution());
    expect((await runCommand("get_pos_menu", { posLocationId: "L1" }, warehouseCtx) as Required<NonNullable<import("@/lib/mgr/pos-view").PosMenuSnapshot>>).items).toHaveLength(1001);

    expect((await admin.from("pos_catalog_variations").insert([
      { brewery_id: brewery.id, connection_id: connectionId, external_item_id: "FOOD", external_variation_id: "PRETZEL", external_item_name: "Pretzel", external_variation_name: "Each", source_version: 1, available: true },
      { brewery_id: brewery.id, connection_id: connectionId, external_item_id: "GUEST", external_variation_id: "CIDER", external_item_name: "Guest cider", external_variation_name: "Pint", source_version: 1, available: false },
      { brewery_id: brewery.id, connection_id: connectionId, external_item_id: "MERCH", external_variation_id: "SHIRT", external_item_name: "Shirt", external_variation_name: "Large", source_version: 1, available: true },
      { brewery_id: brewery.id, connection_id: connectionId, external_item_id: "GUEST", external_variation_id: "LAGER", external_item_name: "Guest lager", external_variation_name: "Pint", source_version: 1, available: true },
    ])).error).toBeNull();
    const sale = (variation: string, item: string, at: string) => ({ brewery_id: brewery.id, connection_id: connectionId, external_order_id: `O-${variation}`,
      external_line_id: "1", external_item_id: item, external_variation_id: variation, external_location_id: at, sold_at: new Date().toISOString(), qty: 1 });
    // Pretzel and Shirt sell here, Guest cider only at another location, Guest lager nowhere.
    expect((await admin.from("pos_sales").insert([sale("PRETZEL", "FOOD", "L1"), sale("SHIRT", "MERCH", "L1"), sale("CIDER", "GUEST", "L2")])).error).toBeNull();
    await runCommand("set_pos_item_mapping", { externalItemId: "MERCH", externalVariationId: "SHIRT", disposition: "ignored" }, warehouseCtx, execution());
    const menu = await runCommand("get_pos_menu", { posLocationId: "L1" }, warehouseCtx) as Required<NonNullable<import("@/lib/mgr/pos-view").PosMenuSnapshot>>;
    // Only an unmapped variation selling at this location asks for a decision; ignored, unsold, or sold elsewhere stays quiet.
    expect(menu.externalItems).toEqual([
      expect.objectContaining({ itemName: "Pretzel", externalItemId: "FOOD", externalVariationId: "PRETZEL", available: true }),
    ]);
    expect(menu.items.some((item) => /Pretzel|Guest cider/.test(item.brand))).toBe(false);

    await expect(runCommand("get_pos_menu", { posLocationId: "L1" }, await makeStaffCtx(brewery.id, "sales")))
      .rejects.toMatchObject({ status: 403 });
    const foreign = await makeBrewery();
    const foreignLocation = await seedLocation(foreign.id);
    const foreignChannel = await channelId(foreign.id, "Taproom");
    await expect(runCommand("configure_pos_menu", {
      posLocationId: "L1", binId: foreignLocation.binId, saleChannelId: foreignChannel,
    }, adminCtx, execution())).rejects.toMatchObject({ status: 403 });

    expect(sql(`select count(*) from public.pos_menu_lines where brewery_id='${brewery.id}'`)).toEqual(["0"]);
  });
});
