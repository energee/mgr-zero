import { describe, expect, it, vi } from "vitest";
import { admin, channelId, makeBrewery, makeStaffCtx, seedCatalog, seedLocation, seedPour, sql } from "./helpers";
import { runCommand } from "@/lib/commands/registry";
import "@/lib/commands/all";

async function connected(breweryId: string, merchantId = `merchant-${crypto.randomUUID()}`) {
  const row = await admin.from("pos_connections").insert({
    brewery_id: breweryId, merchant_id: merchantId, state: "connected", credential_version: 1,
  }).select("id").single();
  expect(row.error).toBeNull();
  sql(`insert into private.integration_tokens(brewery_id,provider,connection_id,access_token,refresh_token,credential_version)
    values('${breweryId}','square','${row.data!.id}','access','refresh',1)`);
  return row.data!.id as string;
}

describe("Square explicit mapping", () => {
  it("lists the newest 100 of 150 sales from one ingestion in descending sale time", async () => {
    const brewery = await makeBrewery();
    const connectionId = await connected(brewery.id);
    const ctx = await makeStaffCtx(brewery.id, "admin");
    const idPrefix = crypto.randomUUID().slice(0, 24);
    const sales = Array.from({ length: 150 }, (_, index) => ({
      id: `${idPrefix}${String(index).padStart(12, "0")}`,
      brewery_id: brewery.id, connection_id: connectionId, external_order_id: `RECENT-${index}`,
      external_line_id: "line", source_version: 1, fact_kind: "sale", fact_status: "accepted",
      ingested_at: "2030-01-01T00:00:00Z",
      sold_at: new Date(Date.UTC(2026, 8, 1, index)).toISOString(), qty: 1, source_quantity: "1",
    }));
    expect((await admin.from("pos_sales").insert(sales)).error).toBeNull();

    const listing = await runCommand("list_pos_sales", {}, ctx) as {
      sales: Array<{ externalOrderId: string; soldAt: string }>;
    };
    expect(listing.sales.map(sale => ({
      externalOrderId: sale.externalOrderId, soldAt: new Date(sale.soldAt).toISOString(),
    }))).toEqual(sales.slice(-100).reverse().map(sale => ({
      externalOrderId: sale.external_order_id, soldAt: sale.sold_at,
    })));
  });

  it("marks a recent old fact historical when the durable newer revision is outside the recent page", async () => {
    const brewery = await makeBrewery();
    const connectionId = await connected(brewery.id);
    const ctx = await makeStaffCtx(brewery.id, "warehouse");
    const target = { brewery_id: brewery.id, connection_id: connectionId, external_order_id: "PAGE-CURRENT",
      external_line_id: "line", source_version: 1, fact_kind: "sale", fact_status: "accepted",
      sold_at: "2026-09-10T12:00:00Z", ingested_at: "2030-01-01T00:00:00Z", qty: 1, source_quantity: "1" };
    const newer = { ...target, source_version: 2, ingested_at: "2000-01-01T00:00:00Z", qty: 2, source_quantity: "2" };
    const fillers = Array.from({ length: 100 }, (_, index) => ({ ...target,
      external_order_id: `FILLER-${index}`, external_line_id: `filler-${index}`,
      ingested_at: `2029-01-${String((index % 28) + 1).padStart(2, "0")}T00:00:00Z`,
    }));
    expect((await admin.from("pos_sales").insert([target, newer, ...fillers])).error).toBeNull();
    sql(`insert into private.square_order_snapshots(brewery_id,connection_id,merchant_id,external_order_id,source_version,snapshot_hash)
      values('${brewery.id}','${connectionId}','merchant-page','PAGE-CURRENT',1,'v1'),
        ('${brewery.id}','${connectionId}','merchant-page','PAGE-CURRENT',2,'v2')`);

    const listing = await runCommand("list_pos_sales", {}, ctx) as { sales: Array<{ externalOrderId: string; sourceVersion: string; current: boolean }> };
    expect(listing.sales).toHaveLength(100);
    expect(listing.sales).toContainEqual(expect.objectContaining({ externalOrderId: "PAGE-CURRENT", sourceVersion: "1", current: false }));
    expect(listing.sales).not.toContainEqual(expect.objectContaining({ externalOrderId: "PAGE-CURRENT", sourceVersion: "2" }));
  });

  it("completes sale enrichment and retained revision reads beyond the Data API row cap", async () => {
    const brewery = await makeBrewery();
    const connectionId = await connected(brewery.id);
    const ctx = await makeStaffCtx(brewery.id, "warehouse");
    const variations = Array.from({ length: 1001 }, (_, index) => ({
      brewery_id: brewery.id, connection_id: connectionId, external_item_id: `I-${String(index).padStart(4, "0")}`,
      external_variation_id: `V-${String(index).padStart(4, "0")}`, external_item_name: `Item ${index}`,
      external_variation_name: `Variation ${index}`, source_version: 1,
    }));
    expect((await admin.from("pos_catalog_variations").insert(variations)).error).toBeNull();
    expect((await admin.from("pos_item_mappings").insert(variations.map(row => ({
      brewery_id: row.brewery_id, connection_id: row.connection_id, external_item_id: row.external_item_id,
      external_variation_id: row.external_variation_id, ignored: true,
    })))).error).toBeNull();
    expect((await admin.from("pos_sales").insert({ brewery_id: brewery.id, connection_id: connectionId,
      external_order_id: "O-TARGET", external_line_id: "target", external_item_id: "I-1000", external_variation_id: "V-1000",
      sold_at: "2026-09-10T12:00:00Z", qty: 1, source_quantity: "1" })).error).toBeNull();
    const listing = await runCommand("list_pos_sales", {}, ctx) as { sales: { itemName: string; variationName: string; mappingStatus: string }[] };
    expect(listing.sales).toContainEqual(expect.objectContaining({ itemName: "Item 1000", variationName: "Variation 1000", mappingStatus: "ignored" }));

    const revisions = Array.from({ length: 1001 }, (_, index) => ({
      brewery_id: brewery.id, connection_id: connectionId, external_order_id: "O-MANY", external_line_id: `line-${String(index).padStart(4, "0")}`,
      source_version: 1, fact_kind: "sale", fact_status: "accepted", sold_at: "2026-09-10T13:00:00Z", qty: 1, source_quantity: "1",
    }));
    expect((await admin.from("pos_sales").insert(revisions)).error).toBeNull();
    const selected = await admin.from("pos_sales").select("id").eq("brewery_id", brewery.id).eq("external_order_id", "O-MANY").eq("external_line_id", "line-1000").single();
    expect(selected.error).toBeNull();
    const detail = await runCommand("get_pos_sale", { saleId: selected.data!.id }, ctx) as { revisions: unknown[] };
    expect(detail.revisions).toHaveLength(1001);
  }, 30_000);

  it("keeps pint and half-pint identities distinct and freezes reconciled expectations without movements", async () => {
    const brewery = await makeBrewery();
    const ctx = await makeStaffCtx(brewery.id, "admin");
    const connectionId = await connected(brewery.id);
    const location = await seedLocation(brewery.id, { name: "Taproom", uses: ["taproom"] });
    const brand = await seedCatalog(brewery.id, { product: "Hazy", sku: "Hazy half", packageType: "keg", bblPerUnit: 0.5 });
    const pint = { id: await seedPour(brewery.id, { brandId: brand.brandId, name: "Pint", ounces: 16 }) };
    const half = { id: await seedPour(brewery.id, { brandId: brand.brandId, name: "Half pint", ounces: 8 }) };
    expect((await admin.from("pos_locations").insert({ brewery_id: brewery.id, connection_id: connectionId,
      external_location_id: "L1", external_name: "Square Taproom", external_status: "ACTIVE" })).error).toBeNull();
    expect((await admin.from("pos_catalog_variations").insert([
      { brewery_id: brewery.id, connection_id: connectionId, external_item_id: "I1", external_variation_id: "V16", external_item_name: "Hazy", external_variation_name: "Pint", source_version: 1 },
      { brewery_id: brewery.id, connection_id: connectionId, external_item_id: "I1", external_variation_id: "V8", external_item_name: "Hazy", external_variation_name: "Half pint", source_version: 2 },
    ])).error).toBeNull();
    expect((await admin.from("pos_sales").insert([
      { brewery_id: brewery.id, connection_id: connectionId, external_order_id: "O1", external_line_id: "1", external_item_id: "I1", external_variation_id: "V16", external_location_id: "L1", sold_at: new Date().toISOString(), qty: 1 },
      { brewery_id: brewery.id, connection_id: connectionId, external_order_id: "O1", external_line_id: "2", external_item_id: "I1", external_variation_id: "V8", external_location_id: "L1", sold_at: new Date().toISOString(), qty: 1 },
    ])).error).toBeNull();

    await runCommand("set_pos_location_mapping", { posLocationId: "L1", mgrLocationId: location.id }, ctx, { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() });
    await runCommand("set_pos_item_mapping", { externalItemId: "I1", externalVariationId: "V16", formatId: pint.id, disposition: "mapped" }, ctx, { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() });
    await runCommand("set_pos_item_mapping", { externalItemId: "I1", externalVariationId: "V8", formatId: half.id, disposition: "mapped" }, ctx, { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() });

    const frozen = await admin.from("pos_sale_expectations").select("format_id,serving_ounces,expected_bbl").eq("brewery_id", brewery.id).order("serving_ounces", { ascending: false });
    expect(frozen.data).toMatchObject([{ format_id: pint.id, serving_ounces: 16 }, { format_id: half.id, serving_ounces: 8 }]);
    expect((await admin.from("inventory_movements").select("id").eq("brewery_id", brewery.id)).data).toEqual([]);

    await runCommand("set_pos_item_mapping", { externalItemId: "I1", externalVariationId: "V16", formatId: half.id, disposition: "mapped" }, ctx, { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() });
    expect((await admin.from("pos_sale_expectations").select("format_id,serving_ounces").eq("brewery_id", brewery.id).order("serving_ounces", { ascending: false })).data)
      .toMatchObject([{ format_id: pint.id, serving_ounces: 16 }, { format_id: half.id, serving_ounces: 8 }]);

    expect((await admin.from("pos_sales_coverage").insert({ brewery_id: brewery.id, connection_id: connectionId,
      external_location_id: "L1", location_id: location.id, starts_at: "2026-09-01T00:00:00Z", ends_at: "2026-09-02T00:00:00Z", complete: true })).error).toBeNull();
    const warehouseCtx = await makeStaffCtx(brewery.id, "warehouse");
    const listing = await runCommand("list_pos_sales", {}, warehouseCtx) as { sales: { id: string; mappingStatus: string; expectedBbl: number | null; current: boolean }[]; coverage: { complete: boolean }[] };
    expect(listing.sales).toHaveLength(2);
    expect(listing.sales).toEqual(expect.arrayContaining([
      expect.objectContaining({ mappingStatus: "mapped", expectedBbl: expect.any(Number), current: true }),
    ]));
    expect(listing.coverage).toEqual([expect.objectContaining({ complete: true })]);
    const detail = await runCommand("get_pos_sale", { saleId: listing.sales[0].id }, warehouseCtx) as { sale: { id: string }; revisions: { id: string }[] };
    expect(detail.sale.id).toBe(listing.sales[0].id);
    expect(detail.revisions).toHaveLength(2);
    expect(detail.revisions).toEqual(expect.arrayContaining([
      expect.objectContaining({ mappingLabel: "Pour · Pint" }),
      expect.objectContaining({ mappingLabel: "Pour · Half pint" }),
    ]));
    await expect(runCommand("list_pos_sales", {}, await makeStaffCtx(brewery.id, "sales"))).rejects.toMatchObject({ status: 403 });
  });

  it("refuses duplicate, cross-tenant, and historically observed location remaps", async () => {
    const brewery = await makeBrewery();
    const ctx = await makeStaffCtx(brewery.id, "admin");
    const connectionId = await connected(brewery.id);
    const one = await seedLocation(brewery.id, { name: "One" });
    const two = await seedLocation(brewery.id, { name: "Two" });
    const foreign = await makeBrewery();
    const foreignLocation = await seedLocation(foreign.id, { name: "Foreign" });
    expect((await admin.from("pos_locations").insert([
      { brewery_id: brewery.id, connection_id: connectionId, external_location_id: "L1", external_name: "One" },
      { brewery_id: brewery.id, connection_id: connectionId, external_location_id: "L2", external_name: "Two" },
    ])).error).toBeNull();
    const call = (posLocationId: string, mgrLocationId: string) => runCommand("set_pos_location_mapping", { posLocationId, mgrLocationId }, ctx, { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() });
    await expect(call("L1", one.id)).resolves.toMatchObject({ mapped: true });
    await expect(call("L2", one.id)).rejects.toMatchObject({ status: 409 });
    await expect(call("L2", foreignLocation.id)).rejects.toMatchObject({ status: 403 });

    expect((await admin.from("pos_sales_coverage").insert({ brewery_id: brewery.id, connection_id: connectionId,
      external_location_id: "L1", location_id: one.id, starts_at: "2026-09-01T00:00:00Z", ends_at: "2026-09-02T00:00:00Z", complete: true })).error).toBeNull();
    await expect(call("L1", two.id)).rejects.toMatchObject({ status: 409, message: expect.stringContaining("history") });
  });

  it("retires a mistaken mapping and preserves old and late-arriving historical sales across its replacement", async () => {
    const brewery = await makeBrewery();
    const ctx = await makeStaffCtx(brewery.id, "admin");
    const warehouse = await makeStaffCtx(brewery.id, "warehouse");
    const connectionId = await connected(brewery.id);
    const old = await seedLocation(brewery.id, { name: "Mistaken taproom" });
    const corrected = await seedLocation(brewery.id, { name: "Correct taproom" });
    const catalog = await seedCatalog(brewery.id, { sku: "Hazy case" });
    expect((await admin.from("pos_catalog_variations").insert({ brewery_id: brewery.id, connection_id: connectionId, external_item_id: "I", external_variation_id: "V", external_item_name: "Test beer", external_variation_name: "Each", source_version: 1 })).error).toBeNull();
    expect((await admin.from("pos_locations").insert({ brewery_id: brewery.id, connection_id: connectionId, external_location_id: "L1" })).error).toBeNull();
    await runCommand("set_pos_location_mapping", { posLocationId: "L1", mgrLocationId: old.id }, ctx);
    expect((await admin.from("pos_sales_coverage").insert({ brewery_id: brewery.id, connection_id: connectionId, external_location_id: "L1", location_id: old.id, starts_at: "2026-09-01T00:00:00Z", ends_at: "2026-09-02T00:00:00Z", complete: true })).error).toBeNull();
    await expect(runCommand("retire_pos_location_mapping", { posLocationId: "L1" }, warehouse)).rejects.toMatchObject({ status: 403 });
    const requestId = crypto.randomUUID();
    const result = await runCommand("retire_pos_location_mapping", { posLocationId: "L1" }, ctx, { requestId, correlationId: requestId });
    expect(await runCommand("retire_pos_location_mapping", { posLocationId: "L1" }, ctx, { requestId, correlationId: requestId })).toEqual(result);
    await runCommand("set_pos_location_mapping", { posLocationId: "L1", mgrLocationId: corrected.id }, ctx);
    expect((await admin.from("pos_sales").insert([
      { brewery_id: brewery.id, connection_id: connectionId, external_order_id: "LATE-OLD", external_line_id: "1", external_item_id: "I", external_variation_id: "V", external_location_id: "L1", sold_at: "2026-09-01T12:00:00Z", qty: 1 },
      { brewery_id: brewery.id, connection_id: connectionId, external_order_id: "NEW", external_line_id: "1", external_item_id: "I", external_variation_id: "V", external_location_id: "L1", sold_at: "2030-01-01T12:00:00Z", qty: 1 },
    ])).error).toBeNull();
    await runCommand("set_pos_item_mapping", { externalItemId: "I", externalVariationId: "V", skuId: catalog.skuId, disposition: "mapped" }, ctx);
    expect((await admin.from("pos_sale_expectations").select("location_id").eq("brewery_id", brewery.id)).data)
      .toEqual(expect.arrayContaining([{ location_id: old.id }, { location_id: corrected.id }]));
    const listing = await runCommand("list_pos_sales", {}, warehouse) as { sales: { id: string; externalOrderId: string; locationName: string }[] };
    expect(listing.sales[0]).toMatchObject({ mappingLabel: "SKU · Hazy case" });
    expect(await runCommand("get_pos_sale", { saleId: listing.sales[0].id }, warehouse)).toMatchObject({
      sale: { mappingLabel: "SKU · Hazy case" },
      revisions: [{ mappingLabel: "SKU · Hazy case" }],
    });
    expect(listing.sales).toEqual(expect.arrayContaining([
      expect.objectContaining({ externalOrderId: "LATE-OLD", locationName: "Mistaken taproom" }),
      expect.objectContaining({ externalOrderId: "NEW", locationName: "Correct taproom" }),
    ]));
    sql(`insert into public.pos_sales_coverage(brewery_id,connection_id,external_location_id,location_id,starts_at,ends_at,complete)
      select '${brewery.id}','${connectionId}','L1','${corrected.id}',mapping_started_at-interval '1 hour',mapping_started_at+interval '1 hour',true
      from public.pos_locations where connection_id='${connectionId}' and external_location_id='L1'`);
    expect(sql(`select location_id from public.pos_sales_coverage where connection_id='${connectionId}' and ends_at>'2026-10-01' order by starts_at`))
      .toEqual([old.id, corrected.id]);
    expect((await admin.from("inventory_movements").select("id").eq("brewery_id", brewery.id)).data).toEqual([]);
  });

  it("explicitly clears an unobserved menu when its Square location is remapped", async () => {
    const brewery = await makeBrewery();
    const ctx = await makeStaffCtx(brewery.id, "admin");
    const connectionId = await connected(brewery.id);
    const first = await seedLocation(brewery.id, { name: "First taproom", uses: ["taproom"] });
    const second = await seedLocation(brewery.id, { name: "Second taproom", uses: ["taproom"] });
    expect((await admin.from("pos_locations").insert({ brewery_id: brewery.id, connection_id: connectionId,
      external_location_id: "L-MOVE", external_name: "Movable", location_id: first.id })).error).toBeNull();
    const saleChannelId = await channelId(brewery.id, "Taproom");
    const configured = await runCommand("configure_pos_menu", {
      posLocationId: "L-MOVE", binId: first.binId, saleChannelId,
    }, ctx) as { publicId: string };

    await expect(runCommand("set_pos_location_mapping", {
      posLocationId: "L-MOVE", mgrLocationId: second.id,
    }, ctx)).resolves.toEqual({ mapped: true, menuCleared: true });
    expect((await admin.from("pos_menus").select("id").eq("public_id", configured.publicId)).data).toEqual([]);
    await expect(runCommand("get_pos_menu", { posLocationId: "L-MOVE" }, ctx))
      .rejects.toMatchObject({ message: "Menu is not configured" });
    await expect(runCommand("configure_pos_menu", {
      posLocationId: "L-MOVE", binId: second.binId, saleChannelId,
    }, ctx)).resolves.toMatchObject({ configured: true });
  });

  it("keeps ignored and unavailable variations visible with their mapping history", async () => {
    const brewery = await makeBrewery();
    const adminCtx = await makeStaffCtx(brewery.id, "admin");
    const warehouseCtx = await makeStaffCtx(brewery.id, "warehouse");
    const connectionId = await connected(brewery.id);
    const location = await seedLocation(brewery.id, { name: "Guest taproom", uses: ["taproom"] });
    expect((await admin.from("pos_locations").insert({ brewery_id: brewery.id, connection_id: connectionId,
      external_location_id: "L1", external_name: "Square taproom" })).error).toBeNull();
    expect((await admin.from("pos_catalog_variations").insert([
      { brewery_id: brewery.id, connection_id: connectionId, external_item_id: "FOOD", external_variation_id: "GUEST", external_item_name: "Guest cider", external_variation_name: "Pint", source_version: 1 },
      { brewery_id: brewery.id, connection_id: connectionId, external_item_id: "I1", external_variation_id: "OLD", external_item_name: "Hazy", external_variation_name: "Retired", source_version: 2 },
    ])).error).toBeNull();
    expect((await admin.from("pos_sales").insert({ brewery_id: brewery.id, connection_id: connectionId,
      external_order_id: "GUEST-ORDER", external_line_id: "1", external_item_id: "FOOD", external_variation_id: "GUEST",
      external_location_id: "L1", sold_at: new Date().toISOString(), qty: 1 })).error).toBeNull();
    await runCommand("set_pos_location_mapping", { posLocationId: "L1", mgrLocationId: location.id }, adminCtx,
      { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() });
    await runCommand("set_pos_item_mapping", { externalItemId: "FOOD", externalVariationId: "GUEST", disposition: "ignored" }, warehouseCtx, { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() });
    expect((await admin.from("pos_sale_expectations").select("sale_id").eq("brewery_id", brewery.id)).data).toEqual([]);
    expect((await admin.from("pos_catalog_variations").update({ available: false }).eq("connection_id", connectionId).eq("external_variation_id", "GUEST")).error).toBeNull();
    expect((await admin.from("pos_catalog_variations").update({ available: false }).eq("connection_id", connectionId).eq("external_variation_id", "OLD")).error).toBeNull();

    const rows = await runCommand("list_pos_variations", {}, warehouseCtx) as Array<Record<string, unknown>>;
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ externalVariationId: "GUEST", disposition: "ignored", available: false }),
      expect.objectContaining({ externalVariationId: "OLD", disposition: "queued", available: false }),
    ]));
    await expect(runCommand("list_pos_variations", {}, await makeStaffCtx(brewery.id, "sales"))).rejects.toMatchObject({ status: 403 });
    expect(JSON.stringify(await runCommand("get_pos_integration_health", {}, adminCtx)))
      .not.toMatch(/"accessToken"|"refreshToken"|access-secret|refresh-secret/i);
  });

  it("pages selling variations without reading sales once per variation or counting duplicate sales as items", async () => {
    const brewery = await makeBrewery();
    const connectionId = await connected(brewery.id);
    const ctx = await makeStaffCtx(brewery.id, "warehouse");
    sql(`insert into public.pos_catalog_variations
      (brewery_id,connection_id,external_item_id,external_variation_id,external_item_name,source_version)
      select '${brewery.id}','${connectionId}','ITEM', 'V-'||lpad(n::text,4,'0'),'Item '||n,1
      from generate_series(0,1001) n;
      insert into public.pos_sales
      (brewery_id,connection_id,external_order_id,external_line_id,external_item_id,external_variation_id,sold_at,qty,fact_status,fact_kind)
      select '${brewery.id}','${connectionId}','ORDER-'||n||'-'||copy,'1','ITEM','V-'||lpad(n::text,4,'0'),now(),1,'accepted','sale'
      from generate_series(0,1000) n cross join generate_series(1,2) copy`);
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      const rows = await runCommand("list_pos_variations", { selling: true }, ctx) as { externalVariationId: string }[];
      expect(rows.map(row => row.externalVariationId)).toEqual(Array.from({ length: 1001 }, (_, n) => `V-${String(n).padStart(4, "0")}`));
      expect(fetchSpy.mock.calls.filter(([url]) => String(url).includes("/rest/v1/pos_sales"))).toHaveLength(0);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("lists only the Square items MGR did not publish that have an accepted sale, with their current decision", async () => {
    const brewery = await makeBrewery();
    const warehouseCtx = await makeStaffCtx(brewery.id, "warehouse");
    const connectionId = await connected(brewery.id);
    const keg = await seedCatalog(brewery.id, { product: "Hazy", sku: "Hazy half", packageType: "keg", bblPerUnit: 0.5, format: "Half" });
    const pint = await seedPour(brewery.id, { brandId: keg.brandId, name: "Pint", ounces: 16 });
    const variation = (item: string, id: string, name: string) => ({ brewery_id: brewery.id, connection_id: connectionId,
      external_item_id: item, external_variation_id: id, external_item_name: name, external_variation_name: "Each", source_version: 1 });
    expect((await admin.from("pos_catalog_variations").insert([variation("GUEST", "CIDER", "Guest cider"), variation("MERCH", "SHIRT", "Shirt"),
      variation("FOOD", "PRETZEL", "Pretzel"), variation("FOOD", "NACHOS", "Nachos"), variation("HAZY", "HAZY-PINT", "Hazy")])).error).toBeNull();
    // Hazy is MGR's own published item: its ownership row says so.
    sql(`insert into public.pos_catalog_items(brewery_id,connection_id,brand_id,catalog_group,external_item_id,ownership)
      values('${brewery.id}','${connectionId}','${keg.brandId}','poured','HAZY','mgr')`);
    sql(`insert into public.pos_catalog_ownership(brewery_id,connection_id,brand_id,catalog_group,format_id,external_item_id,external_variation_id)
      values('${brewery.id}','${connectionId}','${keg.brandId}','poured','${pint}','HAZY','HAZY-PINT')`);
    const sale = (item: string, id: string, extra: Record<string, unknown> = { qty: 1, fact_status: "accepted" }) => ({ brewery_id: brewery.id, connection_id: connectionId,
      external_order_id: `O-${id}`, external_line_id: "1", external_item_id: item, external_variation_id: id, external_location_id: "L9",
      sold_at: new Date().toISOString(), ...extra });
    // Cider, Shirt and Hazy sold; Nachos has only a removed fact; Pretzel never sold. L9 has no menu.
    expect((await admin.from("pos_sales").insert([sale("GUEST", "CIDER"), sale("MERCH", "SHIRT"), sale("HAZY", "HAZY-PINT"),
      sale("FOOD", "NACHOS", { qty: null, fact_status: "removed" })])).error).toBeNull();
    await runCommand("set_pos_item_mapping", { externalItemId: "MERCH", externalVariationId: "SHIRT", disposition: "ignored" }, warehouseCtx,
      { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() });

    const rows = await runCommand("list_pos_variations", { selling: true }, warehouseCtx) as Array<Record<string, unknown>>;
    expect(rows.map(row => [row.externalVariationId, row.disposition])).toEqual([["CIDER", "queued"], ["SHIRT", "ignored"]]);
    // Without the flag every observed variation still lists, for API callers such as adoption.
    expect((await runCommand("list_pos_variations", {}, warehouseCtx) as unknown[]).length).toBe(5);
  });
});
