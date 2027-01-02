// tests/search.test.ts — Program 10 task 3: one registered search across the
// entity kinds the caller may read. A document number (ORD-0001) matches
// exactly and sorts first; names and aliases match at word starts after prefix
// matches; a customer role is refused.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { asUser, channelId, ins, makeBrewery, makeCustomerUser, makeStaffCtx, priceSku, seedMaterial } from "./helpers";
import { runCommand, type Ctx as CommandCtx } from "@/lib/commands/registry";
import { SEARCH_KINDS, type SearchHit } from "@/lib/commands/search";
import "@/lib/commands/all";
import { POST } from "@/app/api/command/route";

type Ctx = Awaited<ReturnType<typeof makeStaffCtx>>;
let b: { id: string }, adminCtx: Ctx, salesCtx: Ctx, orderId: string, skuId: string, customerId: string;

beforeAll(async () => {
  b = await makeBrewery();
  adminCtx = await makeStaffCtx(b.id, "admin");
  salesCtx = await makeStaffCtx(b.id, "sales");
  const wh = await ins("locations", { brewery_id: b.id, name: "WH", uses: ["warehouse"] });
  const brand = await ins("brands", { brewery_id: b.id, name: "Hazy IPA" });
  const format = await ins("formats", { brewery_id: b.id, name: "1/2 bbl keg", basis: "packaged", package_type: "keg", keg_size: "half_bbl", bbl_per_unit: 0.5 });
  skuId = (await ins("skus", { brewery_id: b.id, brand_id: brand.id, format_id: format.id, name: "Hazy IPA 1/2 bbl" })).id;
  const wholesale = await channelId(b.id, "Wholesale");
  customerId = (await ins("customers", { brewery_id: b.id, name: "Ridgeline Tap Room", type: "retailer", state: "PA", sale_channel_id: wholesale })).id;
  await priceSku(b.id, { saleChannelId: wholesale, brandId: brand.id, formatId: format.id, cents: 12000 });
  const shipTo = await ins("ship_tos", { brewery_id: b.id, customer_id: customerId, label: "m", address1: "1", city: "P", state: "PA", zip: "19100" });
  orderId = ((await runCommand("create_order", { kind: "wholesale", customerId, shipToId: shipTo.id, fromLocationId: wh.id, poNumber: "PO-1A", lines: [{ skuId, qty: 1 }] }, adminCtx)) as { order_id: string }).order_id;
});

const search = (q: string, ctx: CommandCtx = adminCtx, kinds?: string[]) => runCommand("search_entities", { q, kinds }, ctx) as Promise<SearchHit[]>;

describe("search_entities", () => {
  it("accepts 80-character terms and rejects longer terms before database reads (#1296)", async () => {
    await expect(search("a".repeat(80), salesCtx, ["customer"])).resolves.toEqual([]);
    const fetch = vi.spyOn(globalThis, "fetch");
    try {
      await expect(search("a".repeat(81), salesCtx, ["customer"])).rejects.toMatchObject({ status: 400, code: "invalid_input" });
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });
  it("a document number matches exactly and sorts first", async () => {
    const hits = await search("ORD-0001");
    expect(hits[0]).toMatchObject({ kind: "order", id: orderId, href: `/orders/${orderId}` });
  });
  it("reaches an old open order after it falls beyond the newest fifty", async () => {
    const original = await adminCtx.db.from("orders").select("order_no,status").eq("id", orderId).single();
    expect(original.error).toBeNull();
    expect(original.data!.status).toBe("draft");
    const base = await adminCtx.db.from("orders").select("customer_id,ship_to_id,from_location_id").eq("id", orderId).single();
    expect(base.error).toBeNull();
    for (let index = 0; index < 55; index += 1) {
      await runCommand("create_order", {
        kind: "wholesale", customerId: base.data!.customer_id!, shipToId: base.data!.ship_to_id!,
        fromLocationId: base.data!.from_location_id!, lines: [{ skuId, qty: 1 }],
      }, adminCtx);
    }
    const { rows: newest } = await runCommand("list_orders", {}, adminCtx) as { rows: { id: string }[] };
    expect(newest).toHaveLength(50);
    expect(newest.map((row) => row.id)).not.toContain(orderId);

    const hits = await search(`ORD-${original.data!.order_no}`);
    expect(hits).toContainEqual(expect.objectContaining({ kind: "order", id: orderId, href: `/orders/${orderId}` }));
    expect((await runCommand("get_order", { orderId }, adminCtx) as { order: { status: string } }).order.status).toBe("draft");
  });
  it("a name matches on prefix across kinds", async () => {
    const hits = await search("Haz");
    expect(hits.map((h) => `${h.kind}:${h.id}`)).toContain(`sku:${skuId}`);
    // A SKU hit opens that SKU's page, not the unfiltered Catalog.
    expect(hits).toContainEqual(expect.objectContaining({ kind: "sku", id: skuId, href: `/inventory/${skuId}` }));
    expect((await search("ridge")).map((h) => h.id)).toContain(customerId);
    expect((await search("tap room", salesCtx, ["customer"])).map(h => h.id)).toEqual([customerId]);
    expect((await search("IPA", adminCtx, ["sku"])).map(h => h.id)).toEqual([skuId]);
    expect(await search("zzz-nothing")).toEqual([]);
  });
  it("finds later customer-name and alias words once, with prefix matches ranked first", async () => {
    const channel = await channelId(b.id, "Wholesale");
    const word = await ins("customers", { brewery_id: b.id, name: "Demo Juniper Bottle Shop", alias: 'Local Juniper (Downtown), "North"', type: "retailer", state: "PA", sale_channel_id: channel });
    const prefix = await ins("customers", { brewery_id: b.id, name: "Juniper Wholesale", type: "retailer", state: "PA", sale_channel_id: channel });
    const alias = await ins("customers", { brewery_id: b.id, name: "Zebra Bottles", alias: "Juniper trade", type: "retailer", state: "PA", sale_channel_id: channel });
    expect((await search("jUnIpEr", salesCtx, ["customer"])).map(h => h.id)).toEqual([prefix.id, alias.id, word.id]);
    expect(await search("Demo Jun", salesCtx, ["customer"])).toEqual([expect.objectContaining({ id: word.id })]);
    expect(await search("Bottle", salesCtx, ["customer"])).toEqual([
      expect.objectContaining({ id: word.id, wordMatch: true }), expect.objectContaining({ id: alias.id, wordMatch: true }),
    ]);
    expect(await search('Juniper (Downtown), "N', salesCtx, ["customer"])).toEqual([expect.objectContaining({ id: word.id, wordMatch: true })]);
    expect(await search("uniper", salesCtx, ["customer"])).toEqual([]);
    const brewer = await makeStaffCtx(b.id, "brewer");
    expect(await search("Juniper", brewer, ["customer"])).toEqual([]);
    const other = await makeBrewery();
    expect(await search("Juniper", await makeStaffCtx(other.id, "admin"), ["customer"])).toEqual([]);
  });
  it("finds a record by several of its words in any order, with other words between them (#2753)", async () => {
    const channel = await channelId(b.id, "Wholesale");
    const customer = (name: string) => ins("customers", { brewery_id: b.id, name, type: "retailer", state: "PA", sale_channel_id: channel });
    const tap = await customer("Quarry Street Tap House");
    expect((await search("quarry house", salesCtx, ["customer"])).map(h => h.id)).toEqual([tap.id]);
    expect((await search("House  quar", salesCtx, ["customer"])).map(h => h.id)).toEqual([tap.id]);
    // Every word must be there, each at the start of a word.
    expect(await search("quarry tavern", salesCtx, ["customer"])).toEqual([]);
    expect(await search("quarry ouse", salesCtx, ["customer"])).toEqual([]);
    const first = await customer("Tap Quarry");
    expect((await search("tap quarry", salesCtx, ["customer"])).map(h => [h.id, Boolean(h.wordMatch)])).toEqual([[first.id, false], [tap.id, true]]);

    const brand = await ins("brands", { brewery_id: b.id, name: "Lantern Light Porter", alias: "Field Notes #14" });
    const sku = async (name: string, keg_size: string) => {
      const format = await ins("formats", { brewery_id: b.id, name, basis: "packaged", package_type: "keg", keg_size, bbl_per_unit: 0.1 });
      return ins("skus", { brewery_id: b.id, brand_id: brand.id, format_id: format.id, name: `Lantern Light Porter · ${name}` });
    };
    const [sixtel, quarter] = [await sku("Sixtel keg", "sixth_bbl"), await sku("Quarter keg", "quarter_bbl")];
    for (const q of ["lantern sixtel", "sixtel lantern", "porter · sixtel"]) expect((await search(q, salesCtx, ["sku"])).map(h => h.id)).toEqual([sixtel.id]);
    // A typed word may start with a symbol.
    expect((await search("notes #14", salesCtx, ["sku"])).map(h => h.id).sort()).toEqual([sixtel.id, quarter.id].sort());
    const recipe = await ins("recipes", { brewery_id: b.id, name: "Pilot", brand_id: brand.id });
    expect((await search("porter lantern", adminCtx, ["recipe"])).map(h => h.id)).toEqual([recipe.id]);
  });
  it("keeps header name prefixes ahead of supplier-lot contains matches", async () => {
    const material = await ins("materials", { brewery_id: b.id, name: "Demo Hoptide pellets", category: "hop", base_uom: "lb", purchase_uom: "lb" });
    await Promise.all(Array.from({ length: 25 }, (_, index) => ins("material_lots", {
      brewery_id: b.id, material_id: material.id, lot_code: `2026-${index}`, received_on: "2026-09-01",
    })));
    const customer = await ins("customers", { brewery_id: b.id, name: "Hoptide House", type: "retailer", state: "PA", sale_channel_id: await channelId(b.id, "Wholesale") });
    const hits = await search("Hoptide");
    expect(hits[0].id).toBe(customer.id);
    expect(hits[0].wordMatch).toBeUndefined();
    expect(hits.filter(hit => hit.kind === "material_lot")).toEqual(expect.arrayContaining([expect.objectContaining({ wordMatch: true })]));
  });
  it("keeps an older exact supplier code ahead of more recent prefix and material-name matches", async () => {
    const material = await ins("materials", { brewery_id: b.id, name: "TRACE101 hops", category: "hop", base_uom: "lb", purchase_uom: "lb" });
    const exact = await ins("material_lots", { brewery_id: b.id, material_id: material.id, lot_code: "TRACE101", received_on: "2026-01-01" });
    await Promise.all(Array.from({ length: 26 }, (_, index) => ins("material_lots", {
      brewery_id: b.id, material_id: material.id, lot_code: `TRACE101-${index}`, received_on: "2026-09-01",
    })));
    expect((await search("trace101", salesCtx, ["material_lot"]))[0]).toMatchObject({ id: exact.id, exact: true });
  });
  it("keeps document numbers above name prefixes and later words", async () => {
    const channel = await channelId(b.id, "Wholesale");
    const word = await ins("customers", { brewery_id: b.id, name: "Demo ORD-0001 account", type: "retailer", state: "PA", sale_channel_id: channel });
    const prefix = await ins("customers", { brewery_id: b.id, name: "ORD-0001 account", type: "retailer", state: "PA", sale_channel_id: channel });
    expect((await search("ORD-0001", adminCtx, ["customer", "order"])).map(h => h.id)).toEqual([orderId, prefix.id, word.id]);
  });
  it("does not let later-word matches crowd prefixes out of the result limit", async () => {
    const channel = await channelId(b.id, "Wholesale");
    const word = await ins("customers", { brewery_id: b.id, name: "A Quince outlet", type: "retailer", state: "PA", sale_channel_id: channel });
    const prefixes = await Promise.all(Array.from({ length: 25 }, (_, index) =>
      ins("customers", { brewery_id: b.id, name: `Quince ${String(index).padStart(2, "0")}`, type: "retailer", state: "PA", sale_channel_id: channel })));
    const hits = await search("Quince", salesCtx, ["customer"]);
    expect(hits.map(h => h.id)).toEqual(prefixes.map(row => row.id));
    expect(hits.map(h => h.id)).not.toContain(word.id);
  });
  it("* is literal text in the prefix match, on names and brand aliases (#1029)", async () => {
    const star = await ins("customers", { brewery_id: b.id, name: "Star* Tavern", type: "retailer", state: "PA", sale_channel_id: await channelId(b.id, "Wholesale") });
    const brand = await ins("brands", { brewery_id: b.id, name: "Wild Card", alias: "Wild*Card" });
    const format = await ins("formats", { brewery_id: b.id, name: "16oz can", basis: "packaged", package_type: "can", bbl_per_unit: 0.004 });
    const sku = await ins("skus", { brewery_id: b.id, brand_id: brand.id, format_id: format.id, name: "Wild Card 16oz" });
    expect((await search("*", adminCtx, ["customer", "sku"])).map((h) => h.id)).toEqual([]);
    expect((await search("star*", adminCtx, ["customer"])).map((h) => h.id)).toEqual([star.id]);
    expect((await search("tar*", adminCtx, ["customer"])).map((h) => h.id)).toEqual([]);
    expect((await search("wild*", adminCtx, ["sku"])).map((h) => h.id)).toEqual([sku.id]);
    expect((await search("Card", adminCtx, ["sku"])).map(h => h.id)).toEqual([sku.id]);
    const run = await ins("packaging_runs", { brewery_id: b.id, brand_id: brand.id, planned_on: "2026-09-01", created_by: adminCtx.userId });
    const lot = await ins("lots", { brewery_id: b.id, packaging_run_id: run.id, brand_id: brand.id, code: "STAR*LOT", packaged_on: "2026-09-01" });
    const material = await ins("materials", { brewery_id: b.id, name: "Star hops", category: "hop", base_uom: "lb", purchase_uom: "lb" });
    const materialLot = await ins("material_lots", { brewery_id: b.id, material_id: material.id, lot_code: "STAR*HOP", received_on: "2026-09-01" });
    expect((await search("*", adminCtx, ["lot", "material_lot"])).map(h => h.id)).toEqual([materialLot.id]);
    expect((await search("star*l", adminCtx, ["lot", "material_lot"])).map((h) => h.id)).toEqual([lot.id]);
    expect((await search("star*h", adminCtx, ["lot", "material_lot"])).map((h) => h.id)).toEqual([materialLot.id]);
  });
  it("names a foreign customer's country, never null, and finds a customer by its alias", async () => {
    const jp = await ins("customers", { brewery_id: b.id, name: "Harbor Imports KK", alias: "Tokyo account", type: "distributor", country: "JP", state: null, sale_channel_id: await channelId(b.id, "Wholesale") });
    const byName = await search("Harbor", adminCtx, ["customer"]);
    expect(byName).toEqual([expect.objectContaining({ id: jp.id, detail: "customer · Japan" })]);
    expect((await search("toky", adminCtx, ["customer"])).map(h => h.id)).toContain(jp.id);
    expect((await search("account", adminCtx, ["customer"])).map(h => h.id)).toContain(jp.id);
  });
  it("finds recipe brand-name and alias words without duplicating the recipe", async () => {
    const brand = await ins("brands", { brewery_id: b.id, name: "Demo Amber Finch", alias: "Local Copper Kite" });
    const recipe = await ins("recipes", { brewery_id: b.id, name: "Pilot Copper Kite", brand_id: brand.id });
    const prefix = await ins("recipes", { brewery_id: b.id, name: "Finch pilot" });
    const brewer = await makeStaffCtx(b.id, "brewer");
    expect((await search("Finch", brewer, ["recipe"])).map(h => h.id)).toEqual([prefix.id, recipe.id]);
    expect(await search("Kite", brewer, ["recipe"])).toEqual([
      expect.objectContaining({ id: recipe.id, wordMatch: true, label: "Demo Amber Finch · Local Copper Kite" }),
    ]);
    expect(await search("inch", brewer, ["recipe"])).toEqual([]);
  });
  it("finds a renamed beer's SKUs by the new name and not the old one (#2732)", async () => {
    const brand = await runCommand("upsert_brand", { name: "Gilded Wern" }, adminCtx) as { id: string };
    const format = await ins("formats", { brewery_id: b.id, name: "Wren case", basis: "packaged", package_type: "can", bbl_per_unit: 0.07 });
    const sku = await runCommand("create_sku", { brandId: brand.id, formatId: format.id }, adminCtx) as { id: string };
    await runCommand("upsert_brand", { id: brand.id, name: "Gilded Finch" }, adminCtx);
    expect(await search("Gilded Finch", salesCtx, ["sku"])).toEqual([expect.objectContaining({ id: sku.id, label: "Gilded Finch · Wren case" })]);
    expect(await search("Gilded Wern", salesCtx, ["sku"])).toEqual([]);
  });
  it("a document number past the column's range is no match, not an error", async () => {
    await expect(search("ORD-99999999999999999999")).resolves.toEqual([]);
    await expect(search("INV-2147483648")).resolves.toEqual([]);
  });
  it("a batch number returns the batch with its brand (#1473)", async () => {
    const brand = await ins("brands", { brewery_id: b.id, name: "Batch Brand" });
    const batch = await ins<{ id: string; batch_no: number }>("batches", { brewery_id: b.id, intended_brand_id: brand.id, planned_on: "2026-09-01", planned_bbl: 15, created_by: adminCtx.userId });
    const hits = await search(`b-${batch.batch_no}`, adminCtx, ["batch"]);
    expect(hits).toEqual([expect.objectContaining({ kind: "batch", id: batch.id, href: `/batches/${batch.id}` })]);
    expect(hits[0].label).toContain("Batch Brand");
  });
  it("opens an order from a customer PO prefix, without treating it as the MGR number", async () => {
    expect(await search("po-1", salesCtx)).toContainEqual(expect.objectContaining({
      id: orderId, exact: false, detail: "Draft · PO PO-1A", href: `/orders/${orderId}`,
    }));
    expect(await search("1A", salesCtx, ["order"])).toEqual([]);
    expect((await search("ORD-0001", adminCtx, ["order"]))[0]).toMatchObject({ exact: true, detail: "Draft · PO PO-1A" });
    expect(await search("po-1", await makeStaffCtx(b.id, "brewer"), ["order"])).toEqual([]);
  });
  it("lists the exact order before a numeric PO and matches POs beyond the order number range", async () => {
    const { data, error } = await adminCtx.db.from("orders").select("ship_to_id,from_location_id").eq("id", orderId).single();
    if (error) throw error;
    const { order_id } = await runCommand("create_order", {
      kind: "wholesale", customerId, shipToId: data.ship_to_id, fromLocationId: data.from_location_id,
      poNumber: "12345678901", lines: [{ skuId, qty: 1 }],
    }, adminCtx) as { order_id: string };
    expect((await search("1", salesCtx, ["order"])).map(h => [h.id, h.exact])).toEqual([[orderId, true], [order_id, false]]);
    expect(await search("12345678901", salesCtx, ["order"])).toEqual([expect.objectContaining({ id: order_id, exact: false })]);
  });
  it("lists the newest 25 matching batches by brand or alias, with no hits for Sales", async () => {
    const brand = await ins("brands", { brewery_id: b.id, name: "Harbor Pale", alias: "1842 Beacon" });
    const format = await ins("formats", { brewery_id: b.id, name: "Harbor keg", basis: "packaged", package_type: "keg", keg_size: "half_bbl", bbl_per_unit: 0.5 });
    const sku = await ins("skus", { brewery_id: b.id, brand_id: brand.id, format_id: format.id, name: "Harbor Pale keg" });
    const brewer = await makeStaffCtx(b.id, "brewer");
    const batches = await Promise.all(Array.from({ length: 26 }, () =>
      ins<{ id: string; batch_no: number }>("batches", { brewery_id: b.id, intended_brand_id: brand.id, planned_on: "2026-11-01", planned_bbl: 10, created_by: brewer.userId })));
    const ids = batches.sort((a, b) => b.batch_no - a.batch_no).slice(0, 25).map(batch => batch.id);
    for (const q of ["harbor", "Beacon", "1842", "pale"]) expect((await search(q, brewer, ["batch"])).map(h => h.id)).toEqual(ids);
    const mixed = await search("Harbor Pale");
    expect(mixed).toContainEqual(expect.objectContaining({ id: sku.id, kind: "sku" }));
    expect(mixed.filter(h => h.kind === "batch").map(h => h.id)).toEqual(ids.slice(0, 24));
    expect(await search("Harbor", salesCtx, ["batch"])).toEqual([]);
  });
  it("matches a recipe name only when the batch has no intended brand", async () => {
    const recipe = await ins("recipes", { brewery_id: b.id, name: "Daybreak Porter" });
    const materialId = await seedMaterial(b.id, { name: "Porter malt", category: "malt" });
    const version = await runCommand("create_recipe_version", {
      recipeId: recipe.id, mashSchedule: [{ name: "Rest", kind: "infusion", tempF: 152, minutes: 60 }], brewhouseEfficiency: 0.75, yeastAttenuation: 0.8,
      ingredients: [{ materialId, perBblQty: 40, stage: "mash" }],
    }, adminCtx) as { id: string };
    const brand = await ins("brands", { brewery_id: b.id, name: "Evening Stout" });
    const plan = { plannedOn: "2026-12-01", plannedBbl: 10, recipeVersionId: version.id };
    const batch = await runCommand("schedule_batch", plan, adminCtx) as { id: string };
    await runCommand("schedule_batch", { ...plan, intendedBrandId: brand.id }, adminCtx);
    expect(await search("Porter", adminCtx, ["batch"])).toEqual([
      expect.objectContaining({ id: batch.id, label: expect.stringContaining("Daybreak Porter"), wordMatch: true }),
    ]);
  });
  it("every record kind is found by name and links to its page (#1473)", async () => {
    const location = await ins("locations", { brewery_id: b.id, name: "Zest Cellar", uses: ["warehouse"] });
    const route = await ins("routes", { brewery_id: b.id, name: "Zest Loop", delivery_date: "2026-09-02" });
    const recipe = await ins("recipes", { brewery_id: b.id, name: "Zest Pils" });
    const vessel = await ins("vessels", { brewery_id: b.id, name: "Zest FV1", kind: "fermenter", capacity_bbl: 15 });
    const vendor = await ins("vendors", { brewery_id: b.id, name: "Zest Malt Co" });
    await ins("ship_tos", { brewery_id: b.id, customer_id: customerId, label: "Zest Dock", address1: "1", city: "P", state: "PA", zip: "19100" });
    await ins("materials", { brewery_id: b.id, name: "Zest Searchhops", category: "hop", base_uom: "lb", purchase_uom: "lb" });
    await ins("keg_pools", { brewery_id: b.id, name: "Zest kegs", kind: "owned" });
    await ins("bins", { brewery_id: b.id, location_id: location.id, name: "Zest rack" });
    await ins("brewery_state_licenses", { brewery_id: b.id, state: "PA", kind: "wholesale", license_no: "ZEST-42" });
    await ins("water_profiles", { brewery_id: b.id, name: "Zest water", calcium_ppm: 0, magnesium_ppm: 0, sodium_ppm: 0, sulfate_ppm: 0, chloride_ppm: 0, bicarbonate_ppm: 0 });
    const hits = await search("zest");
    expect(Object.fromEntries(hits.map((h) => [h.kind, h.href]))).toEqual({
      route: `/routes/${route.id}`, recipe: `/recipes/${recipe.id}`, vessel: `/cellar/vessels/${vessel.id}`,
      vendor: `/vendors/${vendor.id}`, ship_to: `/customers/${customerId}`, material: "/materials", keg_pool: "/kegs",
      bin: `/locations/${location.id}`, license: "/compliance/licenses", water_profile: "/catalog/water-profiles",
    });
    for (const [kind, word] of [
      ["route", "Loop"], ["recipe", "Pils"], ["vessel", "FV1"], ["vendor", "Malt"],
      ["ship_to", "Dock"], ["material", "Searchhops"], ["keg_pool", "kegs"], ["bin", "rack"], ["water_profile", "water"],
    ] as const) {
      const expected = hits.find(hit => hit.kind === kind)!;
      expect(await search(word, adminCtx, [kind])).toEqual([expect.objectContaining({ id: expected.id, href: expected.href, wordMatch: true })]);
    }
    expect(await search("42", adminCtx, ["license"])).toEqual([]);
  });
  it("finds a credit memo by its CM- number and names it that way", async () => {
    const memo = await ins<{ id: string; invoice_no: number }>("invoices", { brewery_id: b.id, customer_id: customerId, kind: "credit_memo", issued_on: "2026-09-02" });
    const number = `CM-${String(memo.invoice_no).padStart(4, "0")}`;
    expect(await search(number, salesCtx)).toEqual([expect.objectContaining({
      kind: "invoice", id: memo.id, label: `${number} · Ridgeline Tap Room`, detail: "Credit memo", href: `/invoices/${memo.id}`, exact: true,
    })]);
  });

  it("shows what happened at a shipped order's stop, as the Orders list does", async () => {
    const fresh = await makeBrewery();
    const ctx = await makeStaffCtx(fresh.id, "warehouse");
    const from = await ins("locations", { brewery_id: fresh.id, name: "WH", uses: ["warehouse"] });
    const channel = await channelId(fresh.id, "Wholesale");
    const customer = await ins("customers", { brewery_id: fresh.id, name: "Stop Bar", type: "retailer", state: "PA", sale_channel_id: channel });
    const shipTo = await ins("ship_tos", { brewery_id: fresh.id, customer_id: customer.id, label: "m", address1: "1", city: "P", state: "PA", zip: "19100" });
    const order = await ins<{ id: string; order_no: number }>("orders", { brewery_id: fresh.id, status: "shipped", customer_id: customer.id, ship_to_id: shipTo.id, from_location_id: from.id, sale_channel_id: channel, created_by: ctx.userId, shipped_at: "2026-09-02T12:00:00Z" });
    const shipment = await ins("shipments", { brewery_id: fresh.id, order_id: order.id, created_by: ctx.userId });
    const detail = async () => (await search(`ORD-${order.order_no}`, ctx, ["order"]))[0].detail;
    expect(await detail()).toBe("Shipped");
    const route = await ins("routes", { brewery_id: fresh.id, delivery_date: "2026-09-02", departed_at: "2026-09-02T13:00:00Z" });
    await ins("deliveries", { brewery_id: fresh.id, route_id: route.id, shipment_id: shipment.id, stop_no: 1, delivered_at: "2026-09-02T14:00:00Z", outcome: "refused" });
    expect(await detail()).toBe("Refused");
  });

  it("keeps an exact finished-goods lot code when more than 25 codes share its start", async () => {
    const brand = await ins("brands", { brewery_id: b.id, name: "Lot Lager" });
    const lot = async (code: string, packagedOn: string) => {
      const run = await ins("packaging_runs", { brewery_id: b.id, brand_id: brand.id, planned_on: packagedOn, created_by: adminCtx.userId });
      return ins("lots", { brewery_id: b.id, packaging_run_id: run.id, brand_id: brand.id, code, packaged_on: packagedOn });
    };
    await Promise.all(Array.from({ length: 30 }, (_, index) => lot(`FG77-${index}`, "2026-09-01")));
    const exact = await lot("FG77", "2026-01-01");
    // Lot codes are unique by case, so both of these match "fg77" exactly.
    const otherCase = await lot("fg77", "2025-12-01");
    const hits = await search("fg77", salesCtx, ["lot"]);
    expect(hits.filter(hit => hit.exact).map(hit => hit.id)).toEqual(expect.arrayContaining([exact.id, otherCase.id]));
    expect(hits.slice(0, 2).every(hit => hit.exact)).toBe(true);
    expect(hits).toHaveLength(25);
  });

  it("RUN- and TRF- numbers match exactly, and a bare number searches every numbered kind (#1473)", async () => {
    const fresh = await makeBrewery();
    const ctx = await makeStaffCtx(fresh.id, "admin");
    const brand = await ins("brands", { brewery_id: fresh.id, name: "Fresh" });
    const [from, to] = [await ins("locations", { brewery_id: fresh.id, name: "A", uses: ["warehouse"] }), await ins("locations", { brewery_id: fresh.id, name: "B", uses: ["warehouse"] })];
    const batch = await ins<{ id: string; batch_no: number }>("batches", { brewery_id: fresh.id, intended_brand_id: brand.id, planned_on: "2026-09-01", planned_bbl: 15, created_by: ctx.userId });
    const run = await ins<{ id: string; run_no: number }>("packaging_runs", { brewery_id: fresh.id, brand_id: brand.id, planned_on: "2026-09-01", created_by: ctx.userId });
    const trf = await ins<{ id: string; transfer_no: number }>("stock_transfers", { brewery_id: fresh.id, from_location_id: from.id, to_location_id: to.id, created_by: ctx.userId });
    expect([batch.batch_no, run.run_no, trf.transfer_no]).toEqual([1, 1, 1]);
    expect(await search("RUN-0001", ctx)).toEqual([expect.objectContaining({ kind: "packaging_run", id: run.id, href: `/packaging/${run.id}`, exact: true })]);
    expect(await search("trf-1", ctx)).toEqual([expect.objectContaining({ kind: "transfer", id: trf.id, href: `/transfers/${trf.id}`, exact: true })]);
    expect((await search("0001", ctx)).map((h) => `${h.kind}:${h.id}`).sort()).toEqual([`batch:${batch.id}`, `packaging_run:${run.id}`, `transfer:${trf.id}`].sort());
  });

  it("kinds narrow the search and never widen it", async () => {
    const hits = await search("Haz", adminCtx, ["customer"]);
    expect(hits.map((h) => h.kind)).not.toContain("sku");
  });
  it.each([SEARCH_KINDS.length + 1, SEARCH_KINDS.length * 2])("rejects %i kinds before any database reads", async (count) => {
    const fetch = vi.spyOn(globalThis, "fetch");
    try {
      await expect(search("Haz", salesCtx, Array(count).fill("sku"))).rejects.toMatchObject({ status: 400, code: "invalid_input" });
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });
  it.each([2, SEARCH_KINDS.length])("searches %i repeated SKU kinds only once", async (count) => {
    const fetch = vi.spyOn(globalThis, "fetch");
    try {
      const expected = await search("Haz", salesCtx, ["sku"]);
      const reads = fetch.mock.calls.map(([url]) => String(url));
      fetch.mockClear();
      const hits = await search("Haz", salesCtx, Array(count).fill("sku"));
      expect(hits).toEqual(expected);
      expect(hits).toEqual([expect.objectContaining({ kind: "sku", id: skuId })]);
      expect(fetch.mock.calls.map(([url]) => String(url))).toEqual(reads);
    } finally {
      fetch.mockRestore();
    }
  });
  it("accepts every kind while retaining role-filtered results", async () => {
    const expected = await search("Haz", salesCtx);
    expect(expected).toContainEqual(expect.objectContaining({ kind: "sku", id: skuId }));
    expect(await search("Haz", salesCtx, [...SEARCH_KINDS])).toEqual(expected);
    const fetch = vi.spyOn(globalThis, "fetch");
    try {
      expect(await search("PO-0001", salesCtx, ["po", "po"])).toEqual([]);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });
  it("bounds actual search reads through the authenticated HTTP endpoint", async () => {
    const { data: { session } } = await salesCtx.db.auth.getSession();
    expect(session).not.toBeNull();
    const fetch = vi.spyOn(globalThis, "fetch");
    try {
      for (const count of [1, 2, SEARCH_KINDS.length + 1]) {
        fetch.mockClear();
        const response = await POST(new Request("http://localhost/api/command", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${session!.access_token}` },
          body: JSON.stringify({ breweryId: b.id, name: "search_entities", input: { q: "IPA", kinds: Array(count).fill("sku") } }),
        }));
        const body = await response.json();
        const skuReads = fetch.mock.calls.filter(([url]) => new URL(String(url)).pathname === "/rest/v1/skus");
        if (count > SEARCH_KINDS.length) {
          expect(response.status).toBe(400);
          expect(body).toMatchObject({ ok: false, error: { code: "invalid_input" } });
          expect(skuReads).toHaveLength(0);
        } else {
          expect(response.status).toBe(200);
          expect(body).toMatchObject({ ok: true, data: [expect.objectContaining({ kind: "sku", id: skuId, wordMatch: true })] });
          expect(body.data).toHaveLength(1);
          expect(skuReads.length).toBeLessThanOrEqual(4);
        }
      }
    } finally {
      fetch.mockRestore();
    }
  });
  it("refuses a customer role", async () => {
    const u = await makeCustomerUser(customerId);
    const db = await asUser(u.email);
    await expect(search("Haz", { db, userId: u.id, breweryId: b.id, roles: ["customer"], customerId })).rejects.toThrow(/permission denied/);
  });
});
