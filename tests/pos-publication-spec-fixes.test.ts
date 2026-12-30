import { squareUpsertSchema, type SquareUpsert } from "./provider-payloads";
import { describe, expect, it, vi } from "vitest";
import { getCommandDefinition, runCommand } from "@/lib/commands/registry";
import { prepareSquareCatalogPublication, publishSquareCatalogItem, publishSquareMenu, SquareClient } from "@/lib/pos";
import { beginSquarePublication, finishSquarePublication, leaseSquarePublication, prepareSquarePublication } from "@/lib/supabase/integration-tokens";
import { admin, channelId, makeBrewery, makeStaffCtx, priceSku, seedCatalog, seedLocation, seedPour, sql } from "./helpers";
import "@/lib/commands/all";

const config = { applicationId: "sandbox-app", applicationSecret: "sandbox-secret",
  redirectUri: "https://mgr.test/square", environment: "sandbox" as const };
const execution = () => ({ requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() });

// sharedGroup puts the second brand on the first brand's price group, so both beers pour the same formats.
async function fixture(twoBrands = false, sharedGroup = false) {
  const brewery = await makeBrewery();
  const ctx = await makeStaffCtx(brewery.id, "warehouse");
  const location = await seedLocation(brewery.id, { name: "Taproom", uses: ["taproom"] });
  const connection = await admin.from("pos_connections").insert({ brewery_id: brewery.id,
    merchant_id: `merchant-${crypto.randomUUID()}`, state: "connected", credential_version: 1,
    catalog_sync_generation: 3 }).select("id").single();
  expect(connection.error).toBeNull();
  sql(`insert into private.integration_tokens(brewery_id,provider,connection_id,access_token,refresh_token,credential_version)
    values('${brewery.id}','square','${connection.data!.id}','publication-access-secret','refresh-secret',1)`);
  expect((await admin.from("pos_locations").insert({ brewery_id: brewery.id, connection_id: connection.data!.id,
    external_location_id: "L1", external_name: "Taproom", available: true, location_id: location.id })).error).toBeNull();
  const channel = await channelId(brewery.id, "Taproom");
  const addBrand = async (name: string, share?: { brandId: string; formats: string[] }) => {
    const priceGroupId = share ? (await admin.from("brands").select("price_group_id").eq("id", share.brandId).single()).data!.price_group_id as string : undefined;
    const keg = await seedCatalog(brewery.id, { product: name, sku: `${name} half`, packageType: "keg", bblPerUnit: 0.5, priceGroupId });
    const formats: string[] = share ? [...share.formats] : [];
    for (const [format, ounces, cents] of share ? [] : [["Pint", 16, 700], ["Taster", 5, 350]] as const) {
      const formatId = await seedPour(brewery.id, { brandId: keg.brandId, name: `${name} ${format}`, ounces });
      await priceSku(brewery.id, { saleChannelId: channel, brandId: keg.brandId, formatId, cents });
      formats.push(formatId);
    }
    await runCommand("record_movement", { skuId: keg.skuId, locationId: location.id, binId: location.binId,
      qty: 1, type: "opening_balance" }, ctx, execution());
    return { brandId: keg.brandId, formats };
  };
  const first = await addBrand("Hazy");
  const second = twoBrands ? await addBrand("Pils", sharedGroup ? first : undefined) : null;
  await runCommand("configure_pos_menu", { posLocationId: "L1", binId: location.binId, saleChannelId: channel }, await makeStaffCtx(brewery.id, "admin"), execution());
  return { brewery, ctx, connectionId: connection.data!.id, first, second, location, channel };
}

// A Square that accepts every new item and assigns ITEM-n / ITEM-n-VAR-m ids.
function createItemsFetch() {
  const bodies: Array<SquareUpsert> = [];
  let nextItem = 0;
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (_input, init) => {
    const body = squareUpsertSchema.parse(JSON.parse(String(init?.body))); bodies.push(body);
    const itemId = `ITEM-${++nextItem}`;
    const mappings = [{ client_object_id: body.object.id, object_id: itemId },
      ...body.object.item_data.variations.map((variation, index) => ({
        client_object_id: variation.id, object_id: `${itemId}-VAR-${index + 1}`,
      }))];
    return new Response(JSON.stringify({ catalog_object: { ...body.object, id: itemId, version: 2,
      item_data: { ...body.object.item_data, variations: body.object.item_data.variations.map((variation, index) => ({
        ...variation, id: `${itemId}-VAR-${index + 1}`, version: 2,
        item_variation_data: { ...variation.item_variation_data, item_id: itemId },
      })) } }, id_mappings: mappings }), { status: 200 });
  });
  return { bodies, fetch };
}

describe("Square parent-item publication corrections", () => {
  it("creates one brand item containing every publishable format variation", () => {
    const prepared = prepareSquareCatalogPublication({ brandId: "BRAND", brand: "Hazy", catalogGroup: "poured",
      locationId: "L1", ownership: "mgr", externalItemId: null, variations: [
        { formatId: "PINT", format: "Pint", priceCents: 700, present: true, externalVariationId: null },
        { formatId: "TASTER", format: "Taster", priceCents: 350, present: true, externalVariationId: null },
      ] });
    expect(prepared.object).toMatchObject({ type: "ITEM", id: "#mgr-item-BRAND-poured", item_data: { variations: [
      { id: "#mgr-variation-PINT", item_variation_data: { item_id: "#mgr-item-BRAND-poured", price_money: { amount: 700 } } },
      { id: "#mgr-variation-TASTER", item_variation_data: { item_id: "#mgr-item-BRAND-poured", price_money: { amount: 350 } } },
    ] } });
  });

  it("exposes location-wide menu publication and brand-wide item publication inputs", () => {
    expect(getCommandDefinition("publish_pos_menu")!.input.safeParse({ posLocationId: "L1" }).success).toBe(true);
    expect(getCommandDefinition("publish_pos_menu")!.input.safeParse({ posLocationId: "L1", formatId: crypto.randomUUID() }).success).toBe(false);
    expect(getCommandDefinition("publish_pos_item")!.input.safeParse({ posLocationId: "L1", brandId: crypto.randomUUID() }).success).toBe(true);
  });

  it("publishes every derived brand as one item containing all of its format variations", async () => {
    const { brewery, ctx } = await fixture(true);
    const { bodies, fetch } = createItemsFetch();
    await expect(publishSquareMenu(ctx, { posLocationId: "L1" }, crypto.randomUUID(), new SquareClient(config, fetch)))
      .resolves.toMatchObject({ published: true, items: [expect.any(Object), expect.any(Object)] });
    expect(bodies).toHaveLength(2);
    expect(bodies.map((body) => body.object.item_data.variations.length)).toEqual([2, 2]);
    expect(sql(`select count(*) from public.pos_catalog_items where brewery_id='${brewery.id}';
      select count(*) from public.pos_catalog_ownership where brewery_id='${brewery.id}'`)).toEqual(["2", "4"]);
  });

  it("publishes two beers on one price group as separate items that each own the shared pours", async () => {
    const { brewery, ctx, first, second } = await fixture(true, true);
    const { bodies, fetch } = createItemsFetch();
    await expect(publishSquareMenu(ctx, { posLocationId: "L1" }, crypto.randomUUID(), new SquareClient(config, fetch)))
      .resolves.toMatchObject({ published: true, items: [expect.any(Object), expect.any(Object)] });
    expect(bodies.map((body) => body.object.item_data.variations.length)).toEqual([2, 2]);
    // Each beer owns its own variation of each shared pour.
    expect(sql(`select brand_id||':'||format_id from public.pos_catalog_ownership where brewery_id='${brewery.id}' order by 1`))
      .toEqual([...first.formats.map((f) => `${first.brandId}:${f}`), ...first.formats.map((f) => `${second!.brandId}:${f}`)].sort());
  });

  it("terminally supersedes stale credential and catalog generations so current work can start", async () => {
    const { ctx, connectionId, first, second } = await fixture(true);
    const oldCredential = await beginSquarePublication(ctx, { posLocationId: "L1", brandId: first.brandId },
      crypto.randomUUID(), "publish_pos_item");
    sql(`update public.pos_connections set credential_version=2 where id='${connectionId}';
      update private.integration_tokens set credential_version=2 where connection_id='${connectionId}'`);
    const currentCredential = await beginSquarePublication(ctx, { posLocationId: "L1", brandId: second!.brandId },
      crypto.randomUUID(), "publish_pos_item");
    expect(currentCredential.credentialVersion).toBe(2);
    expect(sql(`select status||':'||error_code from private.square_publications where id='${oldCredential.attemptId}'`))
      .toEqual(["superseded:credential_changed"]);

    const oldCatalog = currentCredential;
    sql(`update public.pos_connections set catalog_sync_generation=catalog_sync_generation+1 where id='${connectionId}'`);
    await expect(leaseSquarePublication(ctx, oldCatalog.attemptId)).rejects.toMatchObject({ status: 409 });
    expect(sql(`select status||':'||error_code from private.square_publications where id='${oldCatalog.attemptId}'`))
      .toEqual(["superseded:catalog_changed"]);
    await expect(finishSquarePublication(ctx, oldCatalog.attemptId, null, {
      catalogObject: { type: "ITEM", id: "LATE", version: 99, item_data: { variations: [] } }, idMappings: [],
    })).resolves.toMatchObject({ superseded: true, errorCode: "catalog_changed" });
    expect(sql(`select status||':'||error_code from private.square_publications where id='${oldCatalog.attemptId}'`))
      .toEqual(["superseded:catalog_changed"]);
    const currentCatalog = await beginSquarePublication(ctx, { posLocationId: "L1", brandId: second!.brandId },
      crypto.randomUUID(), "publish_pos_item");
    expect(currentCatalog.catalogGeneration).toBe(4);
    sql(`update public.pos_connections set catalog_sync_generation=catalog_sync_generation+1 where id='${connectionId}'`);
    await expect(prepareSquarePublication(ctx, currentCatalog.attemptId,
      JSON.stringify({ idempotency_key: "unused-after-supersession", object: {} }), null, {}))
      .rejects.toMatchObject({ status: 409 });
    expect(sql(`select status||':'||error_code from private.square_publications where id='${currentCatalog.attemptId}'`))
      .toEqual(["superseded:catalog_changed"]);
  });

  it("durably rejects a missing owned provider item and unblocks another brand", async () => {
    const { brewery, ctx, connectionId, first, second } = await fixture(true);
    sql(`insert into public.pos_catalog_items(brewery_id,connection_id,brand_id,catalog_group,external_item_id,ownership)
      values('${brewery.id}','${connectionId}','${first.brandId}','poured','MISSING-ITEM','mgr');
      insert into public.pos_catalog_ownership(brewery_id,connection_id,brand_id,catalog_group,format_id,external_item_id,external_variation_id)
      values('${brewery.id}','${connectionId}','${first.brandId}','poured','${first.formats[0]}','MISSING-ITEM','MISSING-VAR')`);
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(JSON.stringify({ errors: [{ code: "NOT_FOUND" }] }), { status: 404 }));
    await expect(publishSquareCatalogItem(ctx, { posLocationId: "L1", brandId: first.brandId }, crypto.randomUUID(),
      new SquareClient(config, fetch), "publish_pos_item")).rejects.toMatchObject({ status: 409 });
    expect(sql(`select status||':'||error_code from private.square_publications where brand_id='${first.brandId}'`))
      .toEqual(["rejected:provider_missing"]);
    expect(sql(`select count(*) from public.pos_catalog_items where brand_id='${first.brandId}';
      select count(*) from public.pos_catalog_ownership where brand_id='${first.brandId}'`)).toEqual(["0", "0"]);
    // Each definitive missing response releases its link; restore it before testing the next response.
    const restore = () => sql(`insert into public.pos_catalog_items(brewery_id,connection_id,brand_id,catalog_group,external_item_id,ownership)
      values('${brewery.id}','${connectionId}','${first.brandId}','poured','MISSING-ITEM','mgr');
      insert into public.pos_catalog_ownership(brewery_id,connection_id,brand_id,catalog_group,format_id,external_item_id,external_variation_id)
      values('${brewery.id}','${connectionId}','${first.brandId}','poured','${first.formats[0]}','MISSING-ITEM','MISSING-VAR')`);
    restore();
    const deleted = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(JSON.stringify({ object: {
      type: "ITEM", id: "MISSING-ITEM", is_deleted: true,
    } }), { status: 200 }));
    await expect(publishSquareCatalogItem(ctx, { posLocationId: "L1", brandId: first.brandId }, crypto.randomUUID(),
      new SquareClient(config, deleted), "publish_pos_item")).rejects.toMatchObject({ status: 409 });
    expect(sql(`select count(*) from public.pos_catalog_items where brand_id='${first.brandId}'`)).toEqual(["0"]);
    restore();
    for (const object of [undefined, { type: "ITEM_VARIATION", id: "MISSING-ITEM", version: 5 },
      { type: "ITEM", id: "WRONG-ITEM", version: 5, is_deleted: true }, { type: "ITEM", id: "MISSING-ITEM" },
      { type: "ITEM", id: "MISSING-ITEM", version: 5, item_data: { variations: [
        { type: "ITEM_VARIATION", id: "MISSING-VAR", item_variation_data: { item_id: "MISSING-ITEM" } },
      ] } }]) {
      const malformed = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(JSON.stringify({ object }), { status: 200 }));
      await expect(publishSquareCatalogItem(ctx, { posLocationId: "L1", brandId: first.brandId }, crypto.randomUUID(),
        new SquareClient(config, malformed), "publish_pos_item")).rejects.toMatchObject({ status: 409 });
      expect(sql(`select external_item_id from public.pos_catalog_items where brand_id='${first.brandId}';
        select external_variation_id from public.pos_catalog_ownership where brand_id='${first.brandId}'`)).toEqual(["MISSING-ITEM", "MISSING-VAR"]);
    }
    expect(sql(`select error_code from private.square_publications where brand_id='${first.brandId}' order by created_at,id`))
      .toEqual(["provider_missing", "provider_missing", ...Array<string>(5).fill("provider_invalid")]);
    const next = await beginSquarePublication(ctx, { posLocationId: "L1", brandId: second!.brandId },
      crypto.randomUUID(), "publish_pos_item");
    expect(next.status).toBe("needs_snapshot");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("recovers a missing first menu item without losing sales history (sold out: %s)", async (soldOut) => {
    // Shared pours make historical brand attribution depend on publication history, not a one-brand fallback.
    const f = await fixture(true, true);
    const provider = createCatalogFetch();
    const client = new SquareClient(config, provider.fetch);
    await publishSquareMenu(f.ctx, { posLocationId: "L1" }, crypto.randomUUID(), client);
    const dead = [f.first, f.second!].sort((a, b) => a.brandId.localeCompare(b.brandId))[0]!;
    const [itemId, variationId] = sql(`select external_item_id||':'||external_variation_id from public.pos_catalog_ownership
      where brand_id='${dead.brandId}' and format_id='${dead.formats[0]}'`)[0]!.split(":");
    const recordSale = async (qty: number) => {
      const sale = await admin.from("pos_sales").insert({ brewery_id: f.brewery.id, connection_id: f.connectionId,
        external_order_id: crypto.randomUUID(), external_line_id: "line", external_item_id: itemId, external_variation_id: variationId,
        external_location_id: "L1", sold_at: new Date(Date.now() + 1000).toISOString(), qty }).select("id").single();
      expect(sale.error).toBeNull();
      expect(sql(`select private.reconcile_pos_sale('${f.brewery.id}','${sale.data!.id}')::text`)).toEqual(["true"]);
      const expected = await admin.from("pos_sale_expectations").select("brand_id,format_id,serving_ounces,expected_bbl").eq("sale_id", sale.data!.id).single();
      expect(expected.data).toMatchObject({ brand_id: dead.brandId, format_id: dead.formats[0], serving_ounces: 16 });
      expect(expected.data!.expected_bbl).toBeCloseTo(qty * 16 / 3968, 8);
      return sale.data!.id;
    };
    const oldSale = await recordSale(1);
    const history = () => sql(`select row_to_json(m)::text from public.pos_item_mappings m
      where connection_id='${f.connectionId}' and external_item_id='${itemId}' order by external_variation_id;
      select row_to_json(v)::text from public.pos_catalog_variations v
      where connection_id='${f.connectionId}' and external_item_id='${itemId}' order by external_variation_id;
      select row_to_json(e)::text from public.pos_sale_expectations e where sale_id='${oldSale}'`);
    const before = history();
    provider.store.delete(itemId!);
    if (soldOut) {
      const keg = sql(`select id from public.skus where brand_id='${dead.brandId}'`)[0]!;
      await runCommand("record_movement", { skuId: keg, locationId: f.location.id, binId: f.location.binId,
        qty: -1, type: "adjustment" }, f.ctx, execution());
    }
    const requestId = crypto.randomUUID();
    provider.bodies.length = 0;
    await expect(publishSquareMenu(f.ctx, { posLocationId: "L1" }, requestId, client)).rejects.toMatchObject({ status: 409 });
    expect(sql(`select status from private.square_menu_publications where brewery_id='${f.brewery.id}' and request_id='${requestId}'`))
      .toEqual(["rejected"]);
    expect(provider.bodies).toEqual([]);
    expect(sql(`select count(*) from public.pos_catalog_items where brand_id='${dead.brandId}';
      select count(*) from public.pos_catalog_ownership where brand_id='${dead.brandId}'`)).toEqual(["0", "0"]);
    expect(history()).toEqual(before);
    expect(await runCommand("list_pos_variations", { selling: true }, f.ctx)).toEqual([]);
    // A replay stays rejected and cannot accept a replacement under the old attempt.
    await expect(publishSquareMenu(f.ctx, { posLocationId: "L1" }, requestId, client)).rejects.toMatchObject({ status: 409 });
    await recordSale(2);
    await expect(publishSquareMenu(f.ctx, { posLocationId: "L1", retryConflict: true }, crypto.randomUUID(), client))
      .resolves.toMatchObject({ published: true });
    const links = sql(`select external_item_id from public.pos_catalog_items where brand_id='${dead.brandId}'`);
    if (soldOut) expect(links).toEqual([]);
    else {
      expect(links).toHaveLength(1);
      expect(links[0]).not.toBe(itemId);
    }
    expect(provider.bodies).toHaveLength(soldOut ? 1 : 2);
    expect(history()).toEqual(before);
    expect(await runCommand("list_pos_variations", { selling: true }, f.ctx)).toEqual([]);
    expect(await runCommand("list_pos_variations", {}, f.ctx)).toContainEqual(
      expect.objectContaining({ externalVariationId: variationId }));
    const rejected = sql(`select id from private.square_publications where brewery_id='${f.brewery.id}' and error_code='provider_missing'`)[0]!;
    await expect(finishSquarePublication(f.ctx, rejected, null, { catalogObject: { type: "ITEM", id: "LATE", version: 99 }, idMappings: [] }))
      .resolves.toMatchObject({ published: false, errorCode: "provider_missing" });
    expect(sql(`select external_item_id from public.pos_catalog_items where brand_id='${dead.brandId}'`)).toEqual(links);
  });

  it("scopes publication-history exclusion to the authorized tenant and exact catalog identity", async () => {
    const f = await fixture();
    const provider = createCatalogFetch();
    const client = new SquareClient(config, provider.fetch);
    await publishSquareMenu(f.ctx, { posLocationId: "L1" }, crypto.randomUUID(), client);
    const [itemId, variationId] = sql(`select external_item_id||':'||external_variation_id
      from public.pos_catalog_ownership where brand_id='${f.first.brandId}' limit 1`)[0]!.split(":");
    const other = await fixture();
    expect((await admin.from("pos_catalog_variations").insert({ brewery_id: other.brewery.id,
      connection_id: other.connectionId, external_item_id: itemId, external_variation_id: variationId,
      external_item_name: "External beer", source_version: 1 })).error).toBeNull();
    expect((await admin.from("pos_sales").insert({ brewery_id: other.brewery.id, connection_id: other.connectionId,
      external_order_id: "EXTERNAL", external_line_id: "line", external_item_id: itemId,
      external_variation_id: variationId, sold_at: new Date().toISOString(), qty: 1 })).error).toBeNull();
    expect(await runCommand("list_pos_variations", { selling: true }, other.ctx)).toEqual([
      expect.objectContaining({ externalVariationId: variationId, disposition: "queued" }),
    ]);
    const lookup = `public.pos_variation_was_published('${f.brewery.id}','${f.connectionId}','${itemId}','${variationId}')`;
    const asStaff = (userId: string, query: string) => sql(`set local role authenticated;
      set local "request.jwt.claim.sub"='${userId}'; ${query}`, true);
    expect(asStaff(f.ctx.userId, `select ${lookup};
      select public.pos_variation_was_published('${f.brewery.id}','${other.connectionId}','${itemId}','${variationId}');
      select public.pos_variation_was_published('${f.brewery.id}','${f.connectionId}','OTHER','${variationId}')`))
      .toEqual(["t", "f", "f"]);
    expect(asStaff(other.ctx.userId, `select ${lookup};
      select count(*) from public.selling_pos_catalog_variations where brewery_id='${f.brewery.id}'`)).toEqual(["f", "0"]);
    for (const role of ["sales", "taproom"] as const) {
      const staff = await makeStaffCtx(f.brewery.id, role);
      expect(asStaff(staff.userId, `select ${lookup};
        select count(*) from public.selling_pos_catalog_variations where brewery_id='${f.brewery.id}'`)).toEqual(["f", "0"]);
      await expect(runCommand("list_pos_variations", { selling: true }, staff)).rejects.toMatchObject({ status: 403 });
    }
    expect(sql(`select has_function_privilege('anon',
      'public.pos_variation_was_published(uuid,uuid,text,text)','execute')`, true)).toEqual(["f"]);
  });

  it("can explicitly adopt a remade item after the old owned item is confirmed missing", async () => {
    const f = await fixture();
    const provider = createCatalogFetch();
    const client = new SquareClient(config, provider.fetch);
    await publishSquareMenu(f.ctx, { posLocationId: "L1" }, crypto.randomUUID(), client);
    const oldItem = sql(`select external_item_id from public.pos_catalog_items where brand_id='${f.first.brandId}'`)[0]!;
    provider.store.delete(oldItem);
    await expect(publishSquareCatalogItem(f.ctx, { posLocationId: "L1", brandId: f.first.brandId }, crypto.randomUUID(),
      client, "publish_pos_item")).rejects.toMatchObject({ status: 409 });
    expect((await admin.from("pos_catalog_variations").insert({ brewery_id: f.brewery.id, connection_id: f.connectionId,
      external_item_id: "REMADE", external_variation_id: "REMADE-VAR", external_item_name: "Seller beer",
      external_variation_name: "Seller pint", source_version: 7, available: true })).error).toBeNull();
    expect((await admin.from("pos_item_mappings").insert({ brewery_id: f.brewery.id, connection_id: f.connectionId,
      external_item_id: "REMADE", external_variation_id: "REMADE-VAR", format_id: f.first.formats[0], ignored: false })).error).toBeNull();
    provider.store.set("REMADE", { type: "ITEM", id: "REMADE", version: 7, item_data: { name: "Seller beer", variations: [
      { type: "ITEM_VARIATION", id: "REMADE-VAR", version: 7, item_variation_data: { item_id: "REMADE", name: "Seller pint" } },
    ] } });
    await expect(publishSquareCatalogItem(f.ctx, { posLocationId: "L1", brandId: f.first.brandId,
      adoptItemId: "REMADE", adoptVariationId: "REMADE-VAR" }, crypto.randomUUID(), client, "publish_pos_item"))
      .resolves.toMatchObject({ published: true, externalItemId: "REMADE", ownership: "adopted" });
    expect(sql(`select external_item_id||':'||ownership from public.pos_catalog_items where brand_id='${f.first.brandId}'`))
      .toEqual(["REMADE:adopted"]);
  });

  it("refuses an upsert response that omits a variation found in the provider snapshot", async () => {
    const f = await fixture();
    const provider = createCatalogFetch();
    await publishSquareMenu(f.ctx, { posLocationId: "L1" }, crypto.randomUUID(), new SquareClient(config, provider.fetch));
    const ownership = sql(`select external_item_id||':'||external_variation_id from public.pos_catalog_ownership
      where brand_id='${f.first.brandId}' order by format_id`);
    const itemId = ownership[0]!.split(":")[0]!;
    (provider.store.get(itemId)!.item_data as Record<string, unknown>).name = "Old name";
    const incomplete = vi.fn<typeof globalThis.fetch>().mockImplementation(async (input, init) => {
      const response = await provider.fetch(input, init);
      if (!init?.method) return response;
      const data = await response.json();
      data.catalog_object.item_data.variations.pop();
      return new Response(JSON.stringify(data), { status: 200 });
    });
    await expect(publishSquareMenu(f.ctx, { posLocationId: "L1" }, crypto.randomUUID(), new SquareClient(config, incomplete)))
      .rejects.toThrow("Square publication result could not be recorded");
    expect(sql(`select external_item_id||':'||external_variation_id from public.pos_catalog_ownership
      where brand_id='${f.first.brandId}' order by format_id`)).toEqual(ownership);
    expect(sql(`select status from private.square_publications where brand_id='${f.first.brandId}' order by created_at desc limit 1`))
      .toEqual(["prepared"]);
  });

  it.each(["absent", "deleted"] as const)("recovers a %s owned variation without replacing its parent item", async (missingKind) => {
    for (const offered of [true, false]) {
      const f = await fixture();
      const provider = createCatalogFetch();
      const client = new SquareClient(config, provider.fetch);
      await publishSquareMenu(f.ctx, { posLocationId: "L1" }, crypto.randomUUID(), client);
      const formatId = f.first.formats[0]!;
      const [itemId, oldVariationId] = sql(`select external_item_id||':'||external_variation_id from public.pos_catalog_ownership
        where brand_id='${f.first.brandId}' and format_id='${formatId}'`)[0]!.split(":");
      const sale = await admin.from("pos_sales").insert({ brewery_id: f.brewery.id, connection_id: f.connectionId,
        external_order_id: crypto.randomUUID(), external_line_id: "line", external_item_id: itemId,
        external_variation_id: oldVariationId, external_location_id: "L1",
        sold_at: new Date(Date.now() + 1000).toISOString(), qty: 1 }).select("id").single();
      expect(sale.error).toBeNull();
      expect(sql(`select private.reconcile_pos_sale('${f.brewery.id}','${sale.data!.id}')::text`)).toEqual(["true"]);
      const mapping = sql(`select row_to_json(m)::text from public.pos_item_mappings m
        where connection_id='${f.connectionId}' and external_variation_id='${oldVariationId}'`);
      const item = provider.store.get(itemId!)!;
      const data = item.item_data as { variations: Array<Record<string, unknown>> };
      if (missingKind === "absent") data.variations = data.variations.filter((v) => v.id !== oldVariationId);
      else data.variations.find((v) => v.id === oldVariationId)!.is_deleted = true;
      if (!offered) {
        sql(`delete from public.channel_prices where brewery_id='${f.brewery.id}' and format_id='${formatId}'`);
      }
      await expect(publishSquareMenu(f.ctx, { posLocationId: "L1" }, crypto.randomUUID(), client)).resolves.toMatchObject({ published: true });
      expect(sql(`select external_item_id from public.pos_catalog_items where brand_id='${f.first.brandId}'`)).toEqual([itemId]);
      const variation = sql(`select external_variation_id from public.pos_catalog_ownership
        where brand_id='${f.first.brandId}' and format_id='${formatId}'`)[0]!;
      expect(variation === oldVariationId).toBe(!offered);
      const current = provider.store.get(itemId!)!.item_data as { variations: Array<Record<string, unknown>> };
      expect(current.variations.some((v) => v.id === oldVariationId)).toBe(false);
      expect(current.variations).toHaveLength(offered ? 2 : 1);
      expect(await runCommand("list_pos_variations", { selling: true }, f.ctx)).toEqual([]);
      expect(sql(`select row_to_json(m)::text from public.pos_item_mappings m
        where connection_id='${f.connectionId}' and external_variation_id='${oldVariationId}'`)).toEqual(mapping);
      const late = await admin.from("pos_sales").insert({ brewery_id: f.brewery.id, connection_id: f.connectionId,
        external_order_id: crypto.randomUUID(), external_line_id: "line", external_item_id: itemId,
        external_variation_id: oldVariationId, external_location_id: "L1",
        sold_at: new Date(Date.now() + 2000).toISOString(), qty: 2 }).select("id").single();
      expect(late.error).toBeNull();
      expect(sql(`select private.reconcile_pos_sale('${f.brewery.id}','${late.data!.id}')::text;
        select brand_id||':'||format_id||':'||(serving_ounces=16)::text from public.pos_sale_expectations where sale_id='${late.data!.id}'`))
        .toEqual(["true", `${f.first.brandId}:${formatId}:true`]);
    }
  });

  it("keeps a transient provider read failure recoverable under the same attempt", async () => {
    const { brewery, ctx, connectionId, first } = await fixture();
    sql(`insert into public.pos_catalog_items(brewery_id,connection_id,brand_id,catalog_group,external_item_id,ownership)
      values('${brewery.id}','${connectionId}','${first.brandId}','poured','RETRY-ITEM','mgr');
      insert into public.pos_catalog_ownership(brewery_id,connection_id,brand_id,catalog_group,format_id,external_item_id,external_variation_id)
      values('${brewery.id}','${connectionId}','${first.brandId}','poured','${first.formats[0]}','RETRY-ITEM','RETRY-VAR')`);
    const requestId = crypto.randomUUID();
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response("temporary", { status: 503 }));
    await expect(publishSquareCatalogItem(ctx, { posLocationId: "L1", brandId: first.brandId }, requestId,
      new SquareClient(config, fetch), "publish_pos_item")).rejects.toThrow("Square is unavailable");
    const attemptId = sql(`select id from private.square_publications where brand_id='${first.brandId}'`)[0]!;
    expect(sql(`select status from private.square_publications where id='${attemptId}'`)).toEqual(["needs_snapshot"]);
    const replay = await beginSquarePublication(ctx, { posLocationId: "L1", brandId: first.brandId },
      requestId, "publish_pos_item");
    expect(replay.attemptId).toBe(attemptId);
    expect(replay.status).toBe("needs_snapshot");
    expect(sql(`select external_item_id from public.pos_catalog_items where brand_id='${first.brandId}';
      select external_variation_id from public.pos_catalog_ownership where brand_id='${first.brandId}'`)).toEqual(["RETRY-ITEM", "RETRY-VAR"]);
    // Even a NOT_FOUND body on a retryable status is not conclusive evidence of deletion.
    for (const status of [408, 429, 503]) {
      const retryable = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(JSON.stringify({ errors: [{ code: "NOT_FOUND" }] }), { status }));
      await expect(publishSquareCatalogItem(ctx, { posLocationId: "L1", brandId: first.brandId }, requestId,
        new SquareClient(config, retryable), "publish_pos_item")).rejects.toThrow("Square is unavailable");
      expect(sql(`select external_item_id from public.pos_catalog_items where brand_id='${first.brandId}';
        select external_variation_id from public.pos_catalog_ownership where brand_id='${first.brandId}'`)).toEqual(["RETRY-ITEM", "RETRY-VAR"]);
    }
  });
});

// A Square that keeps what it is sent: GET returns the stored item, an upsert
// of an existing item bumps its and its variations' versions.
function createCatalogFetch() {
  const created = createItemsFetch();
  const store = new Map<string, Record<string, unknown>>();
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (input, init) => {
    if (!init?.method) {
      const id = decodeURIComponent(String(input).split("/v2/catalog/object/")[1]!.split("?")[0]!);
      return store.has(id)
        ? new Response(JSON.stringify({ object: store.get(id) }), { status: 200 })
        : new Response(JSON.stringify({ errors: [{ code: "NOT_FOUND" }] }), { status: 404 });
    }
    const raw = JSON.parse(String(init.body)) as { object: Record<string, unknown> };
    if (raw.object.type === "ITEM_VARIATION") {
      const variationData = raw.object.item_variation_data as { item_id: string };
      const parent = store.get(variationData.item_id)!;
      const parentData = parent.item_data as { variations: Array<Record<string, unknown>> };
      const variation: Record<string, unknown> = { ...raw.object, version: (raw.object.version as number) + 1 };
      parentData.variations = parentData.variations.filter((v) => v.id !== variation.id && v.is_deleted !== true);
      parentData.variations.push(variation);
      return new Response(JSON.stringify({ catalog_object: variation, id_mappings: [] }), { status: 200 });
    }
    const body = squareUpsertSchema.parse(raw);
    if (body.object.id.startsWith("#")) {
      const response = await created.fetch(input, init);
      const data = await response.json() as { catalog_object: Record<string, unknown> };
      store.set(data.catalog_object.id as string, data.catalog_object);
      return new Response(JSON.stringify(data), { status: 200 });
    }
    const version = (body.object.version as number) + 1;
    const idMappings = body.object.item_data.variations.filter((v) => v.id.startsWith("#")).map((v, index) => ({
      client_object_id: v.id, object_id: `${body.object.id}-NEW-${version}-${index}`,
    }));
    const object = { ...body.object, version, item_data: { ...body.object.item_data,
      variations: body.object.item_data.variations.map((variation) => ({ ...variation,
        id: idMappings.find((m) => m.client_object_id === variation.id)?.object_id ?? variation.id,
        version: typeof variation.version === "number" ? variation.version + 1 : 1 })) } };
    store.set(object.id, object); created.bodies.push(body);
    return new Response(JSON.stringify({ catalog_object: object, id_mappings: idMappings }), { status: 200 });
  });
  return { bodies: created.bodies, fetch, store };
}

describe("Square packaged (Four Pack) publication", () => {
  // Hazy pours plus a Case (= 6 × Four Pack) SKU with two cases in the menu bin.
  async function caseFixture() {
    const f = await fixture();
    const adminCtx = await makeStaffCtx(f.brewery.id, "admin");
    const formats = await admin.from("formats").insert([
      { brewery_id: f.brewery.id, name: "Four Pack", basis: "packaged", package_type: "can", bbl_per_unit: 0.01612903, units_per_case: 4 },
      { brewery_id: f.brewery.id, name: "Case", basis: "packaged", package_type: "can", bbl_per_unit: 0.09677419 },
    ]).select("id,name");
    expect(formats.error).toBeNull();
    const fourId = formats.data!.find((row) => row.name === "Four Pack")!.id as string;
    const caseId = formats.data!.find((row) => row.name === "Case")!.id as string;
    await runCommand("replace_format_components", { formatId: caseId, components: [{ childFormatId: fourId, qty: 6 }] }, adminCtx);
    const sku = await admin.from("skus").insert({ brewery_id: f.brewery.id, brand_id: f.first.brandId, format_id: caseId,
      name: "Hazy case" }).select("id").single();
    expect(sku.error).toBeNull();
    await priceSku(f.brewery.id, { saleChannelId: f.channel, brandId: f.first.brandId, formatId: fourId, cents: 1400 });
    const move = (qty: number, type: "opening_balance" | "adjustment") => runCommand("record_movement", { skuId: sku.data!.id,
      locationId: f.location.id, binId: f.location.binId, qty, type }, f.ctx, execution());
    await move(2, "opening_balance");
    return { ...f, fourId, caseSkuId: sku.data!.id as string, move };
  }

  it("publishes case stock as a separate '<Brand> Four Pack' item whose variation maps to the Case SKU", async () => {
    const f = await caseFixture();
    const { bodies, fetch } = createCatalogFetch();
    await expect(publishSquareMenu(f.ctx, { posLocationId: "L1" }, crypto.randomUUID(), new SquareClient(config, fetch)))
      .resolves.toMatchObject({ published: true, items: [expect.any(Object), expect.any(Object)] });
    const packaged = bodies.find((body) => body.object.id === `#mgr-item-${f.first.brandId}-packaged`);
    expect(packaged?.object).toMatchObject({ item_data: { name: "Hazy Four Pack", variations: [
      { id: `#mgr-variation-${f.fourId}`, item_variation_data: { name: "Four Pack", price_money: { amount: 1400 } } },
    ] } });
    expect(packaged!.object.item_data.variations).toHaveLength(1);
    expect(bodies.find((body) => body.object.id === `#mgr-item-${f.first.brandId}-poured`)?.object.item_data.variations).toHaveLength(2);
    expect(sql(`select catalog_group||':'||format_id from public.pos_catalog_ownership
      where brewery_id='${f.brewery.id}' and catalog_group='packaged'`)).toEqual([`packaged:${f.fourId}`]);
    expect(sql(`select coalesce(m.sku_id::text,'-')||':'||coalesce(m.format_id::text,'-') from public.pos_item_mappings m
      join public.pos_catalog_ownership o on o.connection_id=m.connection_id and o.external_variation_id=m.external_variation_id
      where o.brewery_id='${f.brewery.id}' and o.catalog_group='packaged'`)).toEqual([`${f.caseSkuId}:-`]);
  });

  it("counts a sold Four Pack as one Four Pack, and a sold Case as one Case", async () => {
    const f = await caseFixture();
    await publishSquareMenu(f.ctx, { posLocationId: "L1" }, crypto.randomUUID(), new SquareClient(config, createCatalogFetch().fetch));
    const [fourPack] = sql(`select external_item_id||':'||external_variation_id from public.pos_catalog_ownership
      where brewery_id='${f.brewery.id}' and catalog_group='packaged'`);
    // A Square item MGR did not publish, mapped by staff to the same Case SKU.
    expect((await admin.from("pos_item_mappings").insert({ brewery_id: f.brewery.id, connection_id: f.connectionId,
      external_item_id: "CASE", external_variation_id: "CASE-VAR", sku_id: f.caseSkuId })).error).toBeNull();
    const expected = async (item: string, qty: number) => {
      const [itemId, variationId] = item.split(":");
      const sale = await admin.from("pos_sales").insert({ brewery_id: f.brewery.id, connection_id: f.connectionId,
        external_order_id: crypto.randomUUID(), external_line_id: "line", external_item_id: itemId, external_variation_id: variationId,
        external_location_id: "L1", sold_at: new Date(Date.now() + 1000).toISOString(), qty }).select("id").single();
      expect(sale.error).toBeNull();
      expect(sql(`select private.reconcile_pos_sale('${f.brewery.id}','${sale.data!.id}')::text`)).toEqual(["true"]);
      const row = await admin.from("pos_sale_expectations").select("sku_id,format_id,expected_bbl").eq("sale_id", sale.data!.id).single();
      return row.data;
    };
    expect(await expected(fourPack!, 1)).toEqual({ sku_id: f.caseSkuId, format_id: f.fourId, expected_bbl: 0.01612903 });
    const [itemId] = fourPack!.split(":");
    const missing = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response("", { status: 404 }));
    await expect(publishSquareMenu(f.ctx, { posLocationId: "L1" }, crypto.randomUUID(), new SquareClient(config, missing)))
      .rejects.toMatchObject({ status: 409 });
    expect(sql(`select count(*) from public.pos_catalog_ownership where brewery_id='${f.brewery.id}' and catalog_group='packaged'`)).toEqual(["0"]);
    expect(sql(`select count(*) from public.pos_item_mappings where connection_id='${f.connectionId}' and external_item_id='${itemId}'`)).toEqual(["1"]);
    expect(await expected(fourPack!, 2)).toEqual({ sku_id: f.caseSkuId, format_id: f.fourId, expected_bbl: 0.03225806 });
    expect(await runCommand("list_pos_variations", { selling: true }, f.ctx)).toEqual([]);
    expect(await expected("CASE:CASE-VAR", 1)).toMatchObject({ sku_id: f.caseSkuId, expected_bbl: 0.09677419 });
  });

  it("removes the Four Pack from the location when the cases run out", async () => {
    const f = await caseFixture();
    const { bodies, fetch } = createCatalogFetch();
    await publishSquareMenu(f.ctx, { posLocationId: "L1" }, crypto.randomUUID(), new SquareClient(config, fetch));
    const itemId = sql(`select external_item_id from public.pos_catalog_items
      where brewery_id='${f.brewery.id}' and catalog_group='packaged'`)[0]!;
    await f.move(-2, "adjustment");
    bodies.length = 0;
    await expect(publishSquareMenu(f.ctx, { posLocationId: "L1" }, crypto.randomUUID(), new SquareClient(config, fetch)))
      .resolves.toMatchObject({ published: true });
    expect(bodies.find((body) => body.object.id === itemId)?.object).toMatchObject({ present_at_location_ids: [],
      item_data: { is_archived: true, variations: [expect.objectContaining({ present_at_location_ids: [] })] } });
    expect(sql(`select (i.retired_at is not null)::text||':'||(o.retired_at is not null)::text||':'||m.sku_id
      from public.pos_catalog_items i join public.pos_catalog_ownership o using (connection_id,brand_id,catalog_group)
      join public.pos_item_mappings m on m.connection_id=o.connection_id and m.external_variation_id=o.external_variation_id
      where i.brewery_id='${f.brewery.id}' and i.catalog_group='packaged'`)).toEqual([`true:true:${f.caseSkuId}`]);
  });

  it("brings the same Square item and variation back when cases return, so sales stay one product", async () => {
    const f = await caseFixture();
    const { bodies, fetch } = createCatalogFetch();
    const publish = () => publishSquareMenu(f.ctx, { posLocationId: "L1" }, crypto.randomUUID(), new SquareClient(config, fetch));
    const ids = () => sql(`select o.external_item_id||':'||o.external_variation_id||':'||(o.retired_at is null)::text
      from public.pos_catalog_ownership o where o.brewery_id='${f.brewery.id}' and o.catalog_group='packaged'`);
    await publish();
    const [before] = ids();
    await f.move(-2, "adjustment");
    await publish();
    await f.move(1, "adjustment");
    bodies.length = 0;
    await expect(publish()).resolves.toMatchObject({ published: true });
    expect(ids()).toEqual([before]);
    const [itemId, variationId] = before!.split(":");
    expect(bodies.some((body) => body.object.id.startsWith(`#mgr-item-${f.first.brandId}-packaged`))).toBe(false);
    expect(bodies.find((body) => body.object.id === itemId)?.object).toMatchObject({ present_at_location_ids: ["L1"],
      item_data: { is_archived: false, variations: [expect.objectContaining({ id: variationId, present_at_location_ids: ["L1"] })] } });
  });

  it("archives a poured beer's Square item when its last keg leaves the menu bin", async () => {
    const f = await fixture();
    const { bodies, fetch } = createCatalogFetch();
    const publish = () => publishSquareMenu(f.ctx, { posLocationId: "L1" }, crypto.randomUUID(), new SquareClient(config, fetch));
    await publish();
    const itemId = sql(`select external_item_id from public.pos_catalog_items
      where brewery_id='${f.brewery.id}' and catalog_group='poured'`)[0]!;
    const keg = sql(`select id from public.skus where brewery_id='${f.brewery.id}' and brand_id='${f.first.brandId}'`)[0]!;
    await runCommand("record_movement", { skuId: keg, locationId: f.location.id, binId: f.location.binId,
      qty: -1, type: "adjustment" }, f.ctx, execution());
    bodies.length = 0;
    await expect(publish()).resolves.toMatchObject({ published: true });
    expect(bodies.find((body) => body.object.id === itemId)?.object).toMatchObject({ present_at_location_ids: [],
      item_data: { is_archived: true } });
  });
});
