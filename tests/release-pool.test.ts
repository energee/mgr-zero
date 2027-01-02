// tests/release-pool.test.ts — batch release pools, customer ceilings, calculated
// shares and suggested orders (docs/plans/release-pool-and-ceilings.md): every
// package of a batch draws one pool in barrels, a customer's barrels on a batch
// stay within their ceiling until it lifts, a calculated share counts stock
// purchases for more, and a suggestion is the customer's usual quantity.
import { beforeAll, describe, expect, it } from "vitest";
import { admin, asUser, ins, makeBrewery, makeCustomerUser, makeStaffCtx, priceSku, seedCatalog, seedCustomer, seedLocation, sql } from "./helpers";
import { runCommand } from "../lib/commands/registry";
import { fitSuggestions, toShopViewProps, type ShopCatalogItem } from "../lib/mgr/shop-view";
import { buildReleaseDigests, type DigestRow } from "../lib/mgr/release-digest";
import "../lib/commands/all";

type StaffCtx = Awaited<ReturnType<typeof makeStaffCtx>>;
type Buyer = { db: Awaited<ReturnType<typeof asUser>>; userId: string; breweryId: string; roles: ["customer"]; customerId: string; shipToId: string };
type Release = { id: string; sku_id: string };
type Row = { id: string; qty: number | null; remaining: number; pool_bbl: number | null; pool_left_bbl: number | null };
type Offer = { release_id: string; limit_left_bbl: number | null; limit_lifts_on: string | null };
let breweryId: string, adminCtx: StaffCtx, salesCtx: StaffCtx, saleChannelId: string, buyer: Buyer;

const day = (offset: number) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10);

async function makeBuyer(name: string): Promise<Buyer> {
  const customer = await seedCustomer(breweryId, { name });
  const user = await makeCustomerUser(customer.customerId);
  return { db: await asUser(user.email), userId: user.id, breweryId, roles: ["customer"], customerId: customer.customerId, shipToId: customer.shipToId };
}

/** A brand with a 0.5 bbl keg and a 0.1 bbl case, both priced, and a 10 bbl planned batch. */
async function beer(name: string, styleId?: string) {
  const keg = await seedCatalog(breweryId, { product: name, sku: `${name} keg`, packageType: "keg", bblPerUnit: 0.5, format: "Pool keg" });
  const caseFormat: { id: string } = (await admin.from("formats").select("id").eq("brewery_id", breweryId).eq("name", "Pool case").maybeSingle()).data
    ?? await ins("formats", { brewery_id: breweryId, name: "Pool case", basis: "packaged", package_type: "can", bbl_per_unit: 0.1 });
  const caseSku = await ins("skus", { brewery_id: breweryId, brand_id: keg.brandId, format_id: caseFormat.id, name: `${name} case` });
  await priceSku(breweryId, { saleChannelId, brandId: keg.brandId, formatId: keg.formatId, cents: 10000 });
  await priceSku(breweryId, { saleChannelId, brandId: keg.brandId, formatId: caseFormat.id, cents: 2000 });
  if (styleId) await admin.from("brands").update({ style_id: styleId }).eq("id", keg.brandId);
  const batch = await ins("batches", { brewery_id: breweryId, intended_brand_id: keg.brandId, planned_on: "2030-01-02", planned_bbl: 10, created_by: adminCtx.userId });
  return { brandId: keg.brandId, kegId: keg.skuId, caseId: caseSku.id, batchId: batch.id };
}

/** Releases both packages of a beer from its batch, sharing a pool of `wholesaleBbl`. */
async function releasePool(b: Awaited<ReturnType<typeof beer>>, wholesaleBbl: number, shipsFrom = "2030-01-16") {
  const made = (await runCommand("release_sku", { batchId: b.batchId, wholesaleBbl, shipsFrom, lines: [{ skuId: b.kegId }, { skuId: b.caseId }] }, salesCtx)) as { releases: Release[] };
  return { keg: made.releases.find((r) => r.sku_id === b.kegId)!.id, case: made.releases.find((r) => r.sku_id === b.caseId)!.id };
}

const rows = async (batchId: string) => new Map((await runCommand("list_releases", { batchIds: [batchId] }, salesCtx) as Row[]).map((r) => [r.id, r]));

async function submit(who: Buyer, lines: { skuId: string; qty: number; releaseId?: string }[], requestedShipDate = "2030-02-01") {
  const quote = await runCommand("portal_quote_order", { shipToId: who.shipToId, requestedShipDate, lines }, who) as { quoteId: string };
  return runCommand("portal_submit_quote", { quoteId: quote.quoteId }, who) as Promise<{ order_id: string }>;
}

const offers = async (who: Buyer) => (await who.db.rpc("portal_releases", { p_customer: who.customerId })).data as Offer[];

beforeAll(async () => {
  breweryId = (await makeBrewery()).id;
  [adminCtx, salesCtx] = await Promise.all([makeStaffCtx(breweryId, "admin"), makeStaffCtx(breweryId, "sales")]);
  const warehouse = await seedLocation(breweryId);
  await runCommand("set_portal_fulfillment_source", { locationId: warehouse.id }, adminCtx);
  buyer = await makeBuyer("Pool buyer");
  ({ saleChannelId } = await seedCustomer(breweryId, { name: "Channel holder" }));
});

describe("batch release pool", () => {
  it("lets every package of a batch draw one pool in barrels", async () => {
    const b = await beer("Pool Pils");
    const r = await releasePool(b, 6);
    let state = await rows(b.batchId);
    // 6 bbl is 12 kegs or 60 cases; neither package has a limit of its own.
    expect(state.get(r.keg)).toMatchObject({ qty: null, remaining: 12, pool_bbl: 6, pool_left_bbl: 6 });
    expect(state.get(r.case)).toMatchObject({ qty: null, remaining: 60 });
    await submit(buyer, [{ skuId: b.kegId, qty: 4, releaseId: r.keg }]);
    state = await rows(b.batchId);
    // Four kegs took 2 bbl from both packages' remaining.
    expect(state.get(r.keg)).toMatchObject({ remaining: 8, pool_left_bbl: 4 });
    expect(state.get(r.case)).toMatchObject({ remaining: 40 });
  });

  it("refuses an order whose lines together take the batch past its pool", async () => {
    const b = await beer("Pool Porter");
    const r = await releasePool(b, 4);
    // 5 kegs (2.5 bbl) and 20 cases (2 bbl) each fit alone; together they are 4.5 bbl.
    await expect(submit(buyer, [{ skuId: b.kegId, qty: 5, releaseId: r.keg }, { skuId: b.caseId, qty: 20, releaseId: r.case }])).rejects.toThrow(/Only 4 bbl of Pool Porter/);
    await expect(submit(buyer, [{ skuId: b.kegId, qty: 4, releaseId: r.keg }, { skuId: b.caseId, qty: 20, releaseId: r.case }])).resolves.toMatchObject({ order_id: expect.any(String) });
  });

  it("keeps the pool within the planned batch, and lets staff change it and limit one package", async () => {
    const b = await beer("Pool Stout");
    await expect(releasePool(b, 11)).rejects.toThrow(/planned/i);
    const r = await releasePool(b, 6);
    await runCommand("update_release", { releaseId: r.keg, qty: 4, ordersCloseOn: null, wholesaleBbl: 8 }, salesCtx);
    const state = await rows(b.batchId);
    // The keg is limited to 4; the case follows the larger pool.
    expect(state.get(r.keg)).toMatchObject({ qty: 4, remaining: 4, pool_bbl: 8 });
    expect(state.get(r.case)).toMatchObject({ remaining: 80 });
    await expect(runCommand("update_release", { releaseId: r.keg, qty: null, ordersCloseOn: null, wholesaleBbl: 12 }, salesCtx)).rejects.toThrow(/planned/i);
  });

  it("refuses a package with no size, which could not draw from the pool", async () => {
    const b = await beer("Pool Sizeless");
    const sizeless = await ins("formats", { brewery_id: breweryId, name: `Sizeless ${crypto.randomUUID().slice(0, 4)}`, basis: "packaged", package_type: "can" });
    const sku = await ins("skus", { brewery_id: breweryId, brand_id: b.brandId, format_id: sizeless.id, name: "Pool Sizeless mystery" });
    await expect(runCommand("release_sku", { batchId: b.batchId, wholesaleBbl: 6, lines: [{ skuId: sku.id }] }, salesCtx)).rejects.toThrow(/no barrels per unit/);
  });

  it("still needs a quantity to release packaged stock", async () => {
    const b = await beer("Pool Stock");
    await expect(runCommand("release_sku", { lines: [{ skuId: b.kegId }] }, salesCtx)).rejects.toThrow(/whole units/);
  });
});

// A sixtel is a sixth of a barrel, stored as 0.16666667, so whole sixtels come to a hair more than their barrels (#2701).
describe("packages whose barrels are rounded", () => {
  /** A beer with half barrels, and sixtels at `batchShare` of the batch. */
  async function sixtelBeer(name: string, batchShare?: number) {
    const b = await beer(name);
    const format: { id: string } = (await admin.from("formats").select("id").eq("brewery_id", breweryId).eq("name", "Pool sixtel").maybeSingle()).data
      ?? await ins("formats", { brewery_id: breweryId, name: "Pool sixtel", basis: "packaged", package_type: "keg", bbl_per_unit: 0.16666667 });
    const sku = await ins("skus", { brewery_id: breweryId, brand_id: b.brandId, format_id: format.id, name: `${name} sixtel`, batch_share: batchShare ?? null });
    await priceSku(breweryId, { saleChannelId, brandId: b.brandId, formatId: format.id, cents: 5000 });
    return { ...b, caseId: sku.id };
  }

  it("offers and sells every sixtel the pool holds, and not one more", async () => {
    const b = await sixtelBeer("Sixtel Porter");
    const r = await releasePool(b, 10);
    expect((await rows(b.batchId)).get(r.keg)).toMatchObject({ remaining: 20 });
    expect((await rows(b.batchId)).get(r.case)).toMatchObject({ remaining: 60 });
    await expect(submit(buyer, [{ skuId: b.caseId, qty: 61, releaseId: r.case }])).rejects.toThrow(/Only 60 of/);
    // Across packages too: 57 sixtels and a half barrel are 10 bbl.
    await expect(submit(buyer, [{ skuId: b.caseId, qty: 58, releaseId: r.case }, { skuId: b.kegId, qty: 1, releaseId: r.keg }])).rejects.toThrow(/Only 10 bbl of Sixtel Porter/);
    const order = await submit(buyer, [{ skuId: b.caseId, qty: 57, releaseId: r.case }, { skuId: b.kegId, qty: 1, releaseId: r.keg }]);
    expect((await rows(b.batchId)).get(r.case)).toMatchObject({ remaining: 0 });
    await runCommand("confirm_order", { orderId: order.order_id }, salesCtx);
    const pool = (wholesaleBbl: number) => runCommand("update_release", { releaseId: r.case, qty: null, ordersCloseOn: null, wholesaleBbl }, salesCtx);
    await expect(pool(9.9)).rejects.toThrow(/below the 10 bbl already confirmed/);
    await expect(pool(10)).resolves.toBeTruthy();
  });

  it("sells every sixtel within the buyer's limit, and then says none of it is left", async () => {
    const capped = await makeBuyer("Sixtel limit buyer");
    await admin.from("customers").update({ release_share_pct: 10 }).eq("id", capped.customerId);
    const b = await sixtelBeer("Sixtel Saison");
    const r = await releasePool(b, 10);
    await expect(submit(capped, [{ skuId: b.caseId, qty: 7, releaseId: r.case }])).rejects.toThrow(/limit on Sixtel Saison is 1 bbl until .*; 1 bbl of it is left/);
    await submit(capped, [{ skuId: b.caseId, qty: 5, releaseId: r.case }]);
    await expect(submit(capped, [{ skuId: b.caseId, qty: 2, releaseId: r.case }])).rejects.toThrow(/; 0.17 bbl of it is left/);
    await submit(capped, [{ skuId: b.caseId, qty: 1, releaseId: r.case }]);
    expect((await offers(capped)).find((o) => o.release_id === r.case)).toMatchObject({ limit_left_bbl: 0 });
  });

  it.each([
    { volume: 2, remaining: 1 },
    { volume: 2.0004, remaining: 1 },
    { volume: 2.00049999, remaining: 1 },
    { volume: 2.0005, remaining: 0 },
    { volume: 2.0008, remaining: 0 },
  ])("aligns a $volume bbl package's availability, suggestions and checkout at the 2 bbl boundary", async ({ volume, remaining }) => {
    const regular = await makeBuyer(`Precision buyer ${volume}`);
    const format = await ins("formats", { brewery_id: breweryId, name: `Precision ${volume}`, basis: "packaged", package_type: "keg", bbl_per_unit: volume });
    const packaged = async (name: string, pool: number) => {
      const b = await beer(name);
      const sku = await ins("skus", { brewery_id: breweryId, brand_id: b.brandId, format_id: format.id, name: `${name} package`, batch_share: 1 });
      await priceSku(breweryId, { saleChannelId, brandId: b.brandId, formatId: format.id, cents: 10000 });
      const { releases } = await runCommand("release_sku", { batchId: b.batchId, wholesaleBbl: pool, shipsFrom: "2030-01-16", lines: [{ skuId: sku.id }] }, salesCtx) as { releases: Release[] };
      return { ...b, skuId: sku.id, releaseId: releases[0].id };
    };
    const past = await packaged(`Precision past ${volume}`, 10);
    await submit(regular, [{ skuId: past.skuId, releaseId: past.releaseId, qty: 1 }]);
    const next = await packaged(`Precision next ${volume}`, 2);
    expect((await rows(next.batchId)).get(next.releaseId)).toMatchObject({ remaining });
    const suggested = await runCommand("portal_suggested_order", {}, regular) as { releaseId: string }[];
    expect(suggested.some(s => s.releaseId === next.releaseId)).toBe(remaining > 0);
    expect(sql(`select count(*) from private.suggested_order('${breweryId}', '${regular.customerId}', '[]'::jsonb, false) where release_id = '${next.releaseId}'`, true)).toEqual([String(remaining)]);
    const checkout = submit(regular, [{ skuId: next.skuId, releaseId: next.releaseId, qty: 1 }]);
    if (remaining) await expect(checkout).resolves.toMatchObject({ order_id: expect.any(String) });
    else await expect(checkout).rejects.toThrow(/left in this release/);
  });

  it("rejects a real combined overage even when each package fits alone", async () => {
    const b = await beer("Precision combined");
    const format = await ins("formats", { brewery_id: breweryId, name: "Precision combined case", basis: "packaged", package_type: "can", bbl_per_unit: 0.10005 });
    const sku = await ins("skus", { brewery_id: breweryId, brand_id: b.brandId, format_id: format.id, name: "Precision combined case" });
    await priceSku(breweryId, { saleChannelId, brandId: b.brandId, formatId: format.id, cents: 2000 });
    const r = await releasePool({ ...b, caseId: sku.id }, 2);
    await expect(submit(buyer, [{ skuId: b.kegId, releaseId: r.keg, qty: 2 }, { skuId: sku.id, releaseId: r.case, qty: 10 }])).rejects.toThrow(/Only 2 bbl/);
  });

  it("fits suggestions against barrels left by both cart selections and earlier package turns", async () => {
    const regular = await makeBuyer("Precision cart buyer");
    const style = await ins("styles", { brewery_id: breweryId, name: "Precision cart style" });
    const format = await ins("formats", { brewery_id: breweryId, name: "Precision cart package", basis: "packaged", package_type: "keg", bbl_per_unit: 2.0008 });
    const packaged = async (name: string, pool: number) => {
      const b = await beer(name, style.id);
      const sku = await ins("skus", { brewery_id: breweryId, brand_id: b.brandId, format_id: format.id, name: `${name} package` });
      await priceSku(breweryId, { saleChannelId, brandId: b.brandId, formatId: format.id, cents: 10000 });
      return { ...b, caseId: sku.id, releases: await releasePool({ ...b, caseId: sku.id }, pool) };
    };
    const past = await packaged("Precision cart past", 10);
    await submit(regular, [{ skuId: past.kegId, releaseId: past.releases.keg, qty: 2 }, { skuId: past.caseId, releaseId: past.releases.case, qty: 1 }]);
    const next = await packaged("Precision cart next", 3);
    // Half barrels spend the pool before the larger package's recursive turn.
    const first = `00000000-0000-4000-8000-${next.batchId.slice(-11)}0`;
    sql(`update public.releases set id = '${first}' where id = '${next.releases.keg}'`);
    next.releases.keg = first;
    const suggest = async (cart: { skuId: string; releaseId: string; qty: number }[] = []) =>
      (await runCommand("portal_suggested_order", { cart }, regular) as { releaseId: string; skuId: string; qty: number }[]).filter(s => Object.values(next.releases).includes(s.releaseId));
    expect(await suggest()).toMatchObject([{ releaseId: first, qty: 2 }]);
    const held = [{ skuId: next.kegId, releaseId: first, qty: 2 }];
    expect(await suggest(held)).toEqual([]);
    const smaller = [{ ...held[0], qty: 1 }];
    const offered = await suggest(smaller);
    expect(offered).toMatchObject([{ releaseId: next.releases.case, qty: 1 }]);
    await expect(submit(regular, [...smaller, ...offered])).resolves.toMatchObject({ order_id: expect.any(String) });
  });

  it("recovers at most the next tiny package, and none from an empty or oversold pool", () => {
    expect(sql(`select private.release_packages_in(bbl, 0.000003) from (values (0::numeric), (-0.00001), (0.00001)) v(bbl)`, true)).toEqual(["0", "0", "4"]);
    expect(sql(`select private.release_packages_in(2, v) from (values (2::numeric), (2.0004), (2.0005), (2.0008), (0.16666667)) u(v)`, true)).toEqual(["1", "1", "0", "0", "12"]);
  });

  it("projects whole sixtels from a planned batch", async () => {
    const b = await sixtelBeer("Sixtel Stout", 0.5);
    const { data } = await salesCtx.db.from("projected_batch_packaging_units").select("units").eq("batch_id", b.batchId);
    expect(data).toEqual([{ units: 30 }]);
  });
});

describe("customer ceiling", () => {
  it("holds a customer to their share of the pool until the ceiling lifts", async () => {
    const capped = await makeBuyer("Capped buyer");
    await admin.from("customers").update({ release_share_pct: 25 }).eq("id", capped.customerId);
    const b = await beer("Ceiling Saison");
    const r = await releasePool(b, 6);
    // 25% of 6 bbl is 1.5 bbl: three kegs, not four.
    expect((await offers(capped)).find((o) => o.release_id === r.keg)).toMatchObject({ limit_left_bbl: 1.5, limit_lifts_on: "2030-01-02" });
    await expect(submit(capped, [{ skuId: b.kegId, qty: 4, releaseId: r.keg }])).rejects.toThrow(/limit on Ceiling Saison is 1.5 bbl/);
    await submit(capped, [{ skuId: b.kegId, qty: 3, releaseId: r.keg }]);
    expect((await offers(capped)).find((o) => o.release_id === r.case)).toMatchObject({ limit_left_bbl: 0 });
    await expect(submit(capped, [{ skuId: b.caseId, qty: 1, releaseId: r.case }])).rejects.toThrow(/limit on Ceiling Saison/);
    // A customer with no share is held only by the pool.
    await expect(submit(buyer, [{ skuId: b.kegId, qty: 4, releaseId: r.keg }])).resolves.toMatchObject({ order_id: expect.any(String) });
  });

  it("lifts the ceiling the set number of days before ship", async () => {
    const capped = await makeBuyer("Lifted buyer");
    await admin.from("customers").update({ release_share_pct: 25 }).eq("id", capped.customerId);
    const b = await beer("Lifted Lager");
    // Ships in 10 days: inside the default 14-day window, so no ceiling applies.
    const r = await releasePool(b, 6, day(10));
    expect((await offers(capped)).find((o) => o.release_id === r.keg)).toMatchObject({ limit_left_bbl: null, limit_lifts_on: null });
    await expect(submit(capped, [{ skuId: b.kegId, qty: 4, releaseId: r.keg }], day(10))).resolves.toMatchObject({ order_id: expect.any(String) });
  });
});

describe("ceiling on a batch released for two ship dates", () => {
  it("matches joined and separate warnings to quote and sequential submission without bypassing the pool (#2925)", async () => {
    const joinedBuyer = await makeBuyer("Joined allowance demo");
    const separateBuyer = await makeBuyer("Separate allowance demo");
    const { error } = await admin.from("customers").update({ release_share_pct: 10 })
      .in("id", [joinedBuyer.customerId, separateBuyer.customerId]);
    if (error) throw error;
    const b = await beer("Joined Allowance Saison");
    const early = day(10), late = day(30);
    const release = async (skuId: string, shipsFrom: string) =>
      ((await runCommand("release_sku", { batchId: b.batchId, wholesaleBbl: 10, shipsFrom, lines: [{ skuId }] }, salesCtx)) as { releases: Release[] }).releases[0].id;
    const keg = await release(b.kegId, early), cases = await release(b.caseId, late);
    const lines = [{ skuId: b.kegId, qty: 3, releaseId: keg }, { skuId: b.caseId, qty: 5, releaseId: cases }];
    const catalog = await runCommand("portal_catalog", {}, joinedBuyer) as ShopCatalogItem[];
    const cart = catalog.map((i) => {
      const line = lines.find((l) => l.skuId === i.skuId);
      return { ...i, qty: line?.qty ?? 0, offer: line?.releaseId };
    });
    const snapshot = { catalog: cart, shipTos: [], shipToId: joinedBuyer.shipToId, requestedDate: late, source: { name: "WH" } };
    const separate = toShopViewProps(snapshot);
    const joined = toShopViewProps({ ...snapshot, shipWith: { [early]: late } });
    const warning = (view: typeof joined) => view.preOrder!.groups.find((g) => g.product === "Joined Allowance Saison" && g.shipsFrom === late)!;
    expect(warning(separate)).toMatchObject({ overLimit: true, limit: expect.stringContaining("1 bbl over") });
    expect(warning(joined)).toMatchObject({ limit: expect.stringContaining("0.5 bbl more") });
    expect(warning(joined).overLimit).toBeUndefined();
    await expect(runCommand("portal_quote_order", { shipToId: joinedBuyer.shipToId, requestedShipDate: late, lines }, joinedBuyer))
      .resolves.toMatchObject({ quoteId: expect.any(String) });
    await expect(runCommand("portal_quote_order", {
      shipToId: joinedBuyer.shipToId, requestedShipDate: late, lines: [{ ...lines[0], qty: 21 }, lines[1]],
    }, joinedBuyer)).rejects.toThrow(/left in this release/);
    // A separate lifted order is already used beer when the capped order is placed.
    await submit(separateBuyer, [lines[0]], early);
    await expect(submit(separateBuyer, [lines[1]], late)).rejects.toThrow(/limit on Joined Allowance Saison/);
    expect((await offers(separateBuyer)).find((o) => o.release_id === cases)).toMatchObject({ limit_left_bbl: 0 });
  });

  it("keeps an emptied capped date's saved joined allowance aligned with its next quote (#2925)", async () => {
    const capped = await makeBuyer("Emptied capped allowance demo");
    const { error } = await admin.from("customers").update({ release_share_pct: 15 }).eq("id", capped.customerId);
    if (error) throw error;
    const b = await beer("Emptied Capped Saison");
    const early = day(30), late = day(45);
    const release = async (skuId: string, shipsFrom: string) =>
      ((await runCommand("release_sku", { batchId: b.batchId, wholesaleBbl: 10, shipsFrom, lines: [{ skuId }] }, salesCtx)) as { releases: Release[] }).releases[0].id;
    const keg = await release(b.kegId, early), cases = await release(b.caseId, late);
    const catalog = await runCommand("portal_catalog", {}, capped) as ShopCatalogItem[];
    const cart = catalog.filter((i) => i.skuId === b.kegId || i.skuId === b.caseId)
      .map((i) => ({ ...i, qty: i.skuId === b.caseId ? 15 : 0, offer: i.skuId === b.kegId ? keg : cases }));
    const view = toShopViewProps({
      catalog: cart, shipTos: [], shipToId: capped.shipToId, requestedDate: late, source: { name: "WH" },
      shipWith: { [early]: late },
    });
    expect(view.preOrder!.groups.filter((g) => g.product === "Emptied Capped Saison").map((g) => g.limit))
      .toEqual(Array(2).fill(expect.stringContaining("You have reached your limit")));
    const lines = [{ skuId: b.caseId, qty: 15, releaseId: cases }];
    await expect(runCommand("portal_quote_order", { shipToId: capped.shipToId, requestedShipDate: late, lines }, capped))
      .resolves.toMatchObject({ quoteId: expect.any(String) });
    await expect(runCommand("portal_quote_order", {
      shipToId: capped.shipToId, requestedShipDate: late, lines: [...lines, { skuId: b.kegId, qty: 1, releaseId: keg }],
    }, capped)).rejects.toThrow(/limit on Emptied Capped Saison/);
  });

  it("lifts each release on its own ship date, so an earlier one cannot lift a later one's ceiling", async () => {
    const capped = await makeBuyer("Two-date buyer");
    await admin.from("customers").update({ release_share_pct: 25 }).eq("id", capped.customerId);
    const b = await beer("Two Date Tripel");
    const release = async (skuId: string, shipsFrom: string) =>
      ((await runCommand("release_sku", { batchId: b.batchId, wholesaleBbl: 6, shipsFrom, lines: [{ skuId }] }, salesCtx)) as { releases: Release[] }).releases.find((r) => r.sku_id === skuId)!.id;
    const [keg, cases] = [await release(b.kegId, "2030-01-16"), await release(b.caseId, day(10))];
    // The cases ship inside the 14-day window, so they are open; one of them on the order must not open the kegs.
    await expect(submit(capped, [{ skuId: b.kegId, qty: 4, releaseId: keg }, { skuId: b.caseId, qty: 1, releaseId: cases }])).rejects.toThrow(/limit on Two Date Tripel is 1.5 bbl/);
    await expect(submit(capped, [{ skuId: b.caseId, qty: 5, releaseId: cases }])).resolves.toMatchObject({ order_id: expect.any(String) });
  });
});

describe("planned barrels after a withdrawn release", () => {
  it("cannot be cut below what is already confirmed on the batch (#2729)", async () => {
    const b = await beer("Withdrawn Pils");
    const r = await releasePool(b, 8);
    const order = await submit(buyer, [{ skuId: b.kegId, qty: 13, releaseId: r.keg }, { skuId: b.caseId, qty: 5, releaseId: r.case }]);
    await runCommand("confirm_order", { orderId: order.order_id }, salesCtx);
    for (const releaseId of [r.keg, r.case]) await runCommand("withdraw_release", { releaseId }, salesCtx);
    const cut = (plannedBbl: number) => runCommand("reschedule_batch", { batchId: b.batchId, plannedOn: "2030-01-02", plannedBbl }, adminCtx);
    // 13 kegs and 5 cases are 7 bbl.
    await expect(cut(6.999)).rejects.toThrow("cannot lower the planned barrels below the 7 bbl already confirmed");
    expect(await cut(7)).toMatchObject({ planned_bbl: 7 });
  });

  it("names a confirmed total that both the pool and the plan then accept (#2729)", async () => {
    // A sixtel is stored as 0.16666667 bbl, so 42 of them are 7.00000014.
    const sixtel = await seedCatalog(breweryId, { product: "Sixtel Pils", sku: "Sixtel Pils keg", packageType: "keg", bblPerUnit: 0.16666667, format: "Pool sixtel" });
    await priceSku(breweryId, { saleChannelId, brandId: sixtel.brandId, formatId: sixtel.formatId, cents: 5000 });
    const batch = await ins("batches", { brewery_id: breweryId, intended_brand_id: sixtel.brandId, planned_on: "2030-01-02", planned_bbl: 10, created_by: adminCtx.userId });
    const { releases: [release] } = await runCommand("release_sku", { batchId: batch.id, wholesaleBbl: 8, shipsFrom: "2030-01-16", lines: [{ skuId: sixtel.skuId }] }, salesCtx) as { releases: Release[] };
    const order = await submit(buyer, [{ skuId: sixtel.skuId, qty: 42, releaseId: release.id }]);
    await runCommand("confirm_order", { orderId: order.order_id }, salesCtx);

    // The function itself: the command takes a pool in steps too coarse for 6.999.
    const pool = async (wholesaleBbl: number) => (await salesCtx.db.rpc("update_release", { p_brewery: breweryId, p_release: release.id, p_qty: null as unknown as number,
      p_orders_close_on: null as unknown as string, p_request_id: crypto.randomUUID(), p_wholesale_bbl: wholesaleBbl })).error?.message;
    expect(await pool(6.999)).toBe("cannot lower the pool below the 7 bbl already confirmed");
    expect(await pool(7)).toBeUndefined();
    expect((await rows(batch.id)).get(release.id)).toMatchObject({ pool_bbl: 7 });

    await runCommand("withdraw_release", { releaseId: release.id }, salesCtx);
    const cut = (plannedBbl: number) => runCommand("reschedule_batch", { batchId: batch.id, plannedOn: "2030-01-02", plannedBbl }, adminCtx);
    await expect(cut(6.999)).rejects.toThrow("cannot lower the planned barrels below the 7 bbl already confirmed");
    expect(await cut(7)).toMatchObject({ planned_bbl: 7 });
  });
});

describe("calculated share", () => {
  it("is each customer's part of recent purchases, counting stock barrels for more, up to the maximum", async () => {
    const other = (await makeBrewery()).id;
    const [admin2, sales2] = await Promise.all([makeStaffCtx(other, "admin"), makeStaffCtx(other, "sales")]);
    const hold = { breweryId, adminCtx, salesCtx, saleChannelId };
    // A brewery of its own, so the suite's other orders do not enter the shares.
    breweryId = other; adminCtx = admin2; salesCtx = sales2;
    try {
      const warehouse = await seedLocation(other);
      await runCommand("set_portal_fulfillment_source", { locationId: warehouse.id }, admin2);
      const early = await makeBuyer("Pre-order buyer");
      const clearer = await makeBuyer("Stock buyer");
      const quiet = await makeBuyer("New buyer");
      ({ saleChannelId } = await seedCustomer(other, { name: "Channel holder" }));
      const b = await beer("Share Bock");
      const r = await releasePool(b, 6);
      const share = async () => new Map((await runCommand("list_release_shares", {}, sales2) as { customer_id: string; pct: number | null; base_pct: number | null }[]).map((s) => [s.customer_id, s]));
      // Off until a history window is set.
      expect((await share()).get(early.customerId)).toMatchObject({ pct: null });
      await runCommand("set_release_defaults", { openPct: 75, orderByDays: 7, capLiftDays: 14, shareWindowDays: 90, stockMultiplier: 2, maxSharePct: 60, digestDay: null }, admin2);
      // Two barrels each: one as a pre-order, one from stock.
      const preOrder = await submit(early, [{ skuId: b.kegId, qty: 4, releaseId: r.keg }]);
      const fromStock = await submit(clearer, [{ skuId: b.kegId, qty: 4 }]);
      for (const order of [preOrder, fromStock]) await runCommand("confirm_order", { orderId: order.order_id }, sales2);
      const shares = await share();
      // Weighted 2 against 4: a third and two thirds, the larger held to the 60% maximum.
      // (A share is never calculated below 5%, so a small buyer can still order.)
      expect(shares.get(early.customerId)).toMatchObject({ pct: 33.3, base_pct: 50 });
      expect(shares.get(clearer.customerId)).toMatchObject({ pct: 60, base_pct: 50 });
      // No purchases in the window: no calculated ceiling.
      expect(shares.get(quiet.customerId)).toMatchObject({ pct: null });
      // A typed share wins.
      await admin.from("customers").update({ release_share_pct: 10 }).eq("id", clearer.customerId);
      expect((await share()).get(clearer.customerId)).toMatchObject({ pct: 10 });
    } finally { ({ breweryId, adminCtx, salesCtx, saleChannelId } = hold); }
  });
});

describe("suggested order size", () => {
  it("suggests the usual quantity of each beer, however many ship on one date", async () => {
    const regular = await makeBuyer("Order-size buyer");
    const style = await ins("styles", { brewery_id: breweryId, name: `Sized ${crypto.randomUUID().slice(0, 6)}` });
    // Two earlier orders, each four kegs of one beer.
    for (let n = 0; n < 2; n++) {
      const past = await beer(`Sized past ${crypto.randomUUID().slice(0, 4)}`, style.id);
      await submit(regular, [{ skuId: past.kegId, qty: 4, releaseId: (await releasePool(past, 6)).keg }]);
    }
    // Two beers ship on one date, and a third on a later one.
    const [first, second, later] = [await beer("Sized Amber", style.id), await beer("Sized Brown", style.id), await beer("Sized Later", style.id)];
    const [a, b2, c] = [await releasePool(first, 6, "2030-03-06"), await releasePool(second, 6, "2030-03-06"), await releasePool(later, 6, "2030-03-13")];
    const suggested = new Map((await runCommand("portal_suggested_order", {}, regular) as { releaseId: string; qty: number }[]).map((s) => [s.releaseId, s.qty]));
    // Past order sizes are not trusted (imports merge weeks), so a date is not scaled to one: every beer gets the usual four.
    expect([suggested.get(a.keg), suggested.get(b2.keg), suggested.get(c.keg)]).toEqual([4, 4, 4]);
  });
});

describe("suggested order without matching history", () => {
  it("falls back to the package for a new style, and ignores orders older than 180 days", async () => {
    const regular = await makeBuyer("Fallback buyer");
    const known = await ins("styles", { brewery_id: breweryId, name: `Known ${crypto.randomUUID().slice(0, 6)}` });
    const fresh = await ins("styles", { brewery_id: breweryId, name: `Fresh ${crypto.randomUUID().slice(0, 6)}` });
    const past = await beer(`Known keg ${crypto.randomUUID().slice(0, 4)}`, known.id);
    const order = await submit(regular, [{ skuId: past.kegId, qty: 4, releaseId: (await releasePool(past, 6)).keg }]);
    const next = await beer("Fresh Farmhouse", fresh.id);
    const r = await releasePool(next, 6);
    const suggest = async () => (await runCommand("portal_suggested_order", {}, regular) as { releaseId: string; qty: number }[]).filter((s) => s.releaseId === r.keg || s.releaseId === r.case);
    // Never ordered this style: the usual keg order stands in. Never ordered a case: none suggested.
    expect(await suggest()).toMatchObject([{ releaseId: r.keg, qty: 4 }]);
    // The only order is now seven months old: nothing to go on.
    sql(`update public.orders set created_at = now() - interval '200 days' where id = '${order.order_id}'`, true);
    expect(await suggest()).toEqual([]);
  });
});

describe("weekly digest", () => {
  it("lists a customer's open pre-orders once per portal user on the brewery's digest day, and queues one digest a week", async () => {
    const other = (await makeBrewery()).id;
    const [admin2, sales2] = await Promise.all([makeStaffCtx(other, "admin"), makeStaffCtx(other, "sales")]);
    const hold = { breweryId, adminCtx, salesCtx, saleChannelId };
    breweryId = other; adminCtx = admin2; salesCtx = sales2;
    try {
      const reader = await makeBuyer("Digest buyer");
      ({ saleChannelId } = await seedCustomer(other, { name: "Channel holder" }));
      const b = await beer("Digest Dunkel");
      const r = await releasePool(b, 6);
      const mine = async () => ((await admin.rpc("release_digest_rows")).data ?? []).filter((row) => row.brewery_id === other);
      // No digest day: nothing.
      expect(await mine()).toEqual([]);
      const timeZone = (await admin.from("breweries").select("timezone").eq("id", other).single()).data!.timezone;
      const today = new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());
      const digestDay = new Date(`${today}T12:00:00Z`).getUTCDay();
      await runCommand("set_release_defaults", { openPct: 75, orderByDays: 7, capLiftDays: 14, shareWindowDays: null, stockMultiplier: 2, maxSharePct: 50, digestDay }, admin2);
      const rows = await mine();
      expect(rows.map((row) => [row.customer_id, row.user_id, row.brand, row.release_id].join())).toEqual(expect.arrayContaining([
        [reader.customerId, reader.userId, "Digest Dunkel", r.keg].join(), [reader.customerId, reader.userId, "Digest Dunkel", r.case].join(),
      ]));
      // The key is the Monday of the week, so a changed digest day cannot send a second digest that week.
      const monday = new Date(Date.parse(`${today}T12:00:00Z`) - ((digestDay + 6) % 7) * 864e5).toISOString().slice(0, 10);
      expect(rows[0]).toMatchObject({ digest_week: monday, today, customer_name: "Digest buyer", new_this_week: true, ships_from: "2030-01-16", batch_id: b.batchId });
      // A customer who sees releases a week late still reads one as new the week it opens to them.
      sql(`update public.releases set released_at = now() - interval '8 days' where id in ('${r.keg}', '${r.case}')`, true);
      expect((await mine())[0]).toMatchObject({ new_this_week: false });
      await admin.from("customers").update({ release_delay_days: 7 }).eq("id", reader.customerId);
      expect((await mine())[0]).toMatchObject({ new_this_week: true });
      // The day after the digest day makes up a missed run, under the digest day's own week.
      const yesterdayDow = (digestDay + 6) % 7;
      await runCommand("set_release_defaults", { openPct: 75, orderByDays: 7, capLiftDays: 14, shareWindowDays: null, stockMultiplier: 2, maxSharePct: 50, digestDay: yesterdayDow }, admin2);
      const yesterdaysMonday = new Date(Date.parse(`${today}T12:00:00Z`) - (1 + (yesterdayDow + 6) % 7) * 864e5).toISOString().slice(0, 10);
      expect((await mine())[0]).toMatchObject({ digest_week: yesterdaysMonday, today });
      // Another weekday: nothing again.
      await runCommand("set_release_defaults", { openPct: 75, orderByDays: 7, capLiftDays: 14, shareWindowDays: null, stockMultiplier: 2, maxSharePct: 50, digestDay: (digestDay + 1) % 7 }, admin2);
      expect(await mine()).toEqual([]);
      const queue = () => admin.rpc("queue_release_digest", { p_brewery: other, p_customer: reader.customerId, p_user: reader.userId, p_week: monday, p_subject: "Pre-orders", p_text: "Body" });
      expect((await queue()).data).toBe(true);
      // The same user and week again is ignored, so the job can run twice.
      expect((await queue()).data).toBe(false);
      // A buyer cannot read the rows or queue mail.
      expect((await reader.db.rpc("release_digest_rows")).error).not.toBeNull();
    } finally { ({ breweryId, adminCtx, salesCtx, saleChannelId } = hold); }
  });
});

describe("weekly digest rows", () => {
  // The digest reads every brewery, so each case turns the day on for this one and rolls back.
  const digest = (daysAgo: 0 | 1, setup: string, select: string) => sql(`begin;
    update public.breweries set release_digest_dow = extract(dow from private.brewery_today(id) - ${daysAgo}) where id = '${breweryId}';
    ${setup}; ${select}; rollback;`, true);

  it("works out each customer's offers and usual order once, for all their logins and releases", async () => {
    const [one, two] = [await makeBuyer("Digest one"), await makeBuyer("Digest two")];
    const partner = await makeCustomerUser(two.customerId);
    const beers = [await beer("Digest Alt"), await beer("Digest Bock")];
    for (const b of beers) await releasePool(b, 6);
    const [rows, calls] = digest(0, `
      -- The planner may remember an answer and hide repeated calls. It cannot be relied on to.
      set local enable_memoize = off; set local track_functions = 'all';
      create temp table digest_rows on commit drop as select * from public.release_digest_rows()`, `
      select json_object_agg(user_id, n) from (select user_id, count(*) n from digest_rows where user_id in ('${one.userId}','${two.userId}','${partner.id}') and brand like 'Digest %' group by 1) mine;
      select json_object_agg(f.funcname, f.calls = due.customers) from pg_stat_xact_user_functions f, (
        select count(distinct c.id) customers from public.customers c join public.customer_users cu on cu.customer_id = c.id
        join public.breweries b on b.id = c.brewery_id and b.release_digest_dow = extract(dow from private.brewery_today(b.id))) due
      where f.funcname in ('customer_releases', 'suggested_order')`).map((line) => JSON.parse(line));
    expect(rows).toEqual({ [one.userId]: 4, [two.userId]: 4, [partner.id]: 4 });
    expect(calls).toEqual({ customer_releases: true, suggested_order: true });
  });

  it.each([
    { name: "an older date is absent from Your usual", sameDate: false, oldKeg: true, pool: 1, share: null, expected: [0, 5] },
    { name: "an older date cannot spend the fresh date's ceiling", sameDate: false, oldKeg: true, pool: 1, share: 50, expected: [0, 5] },
    { name: "an older package shares a fresh batch/date group", sameDate: true, oldKeg: true, pool: 1.5, share: null, expected: [2, 5] },
    { name: "two fresh dates jointly spend one scarce pool", sameDate: false, oldKeg: false, pool: 1, share: null, expected: [2, 0] },
  ])("allocates only displayed fresh groups: $name", async ({ sameDate, oldKeg, pool, share, expected }) => {
    const reader = await makeBuyer(`Digest allocation ${crypto.randomUUID()}`);
    await admin.from("customers").update({ release_share_pct: share }).eq("id", reader.customerId);
    const style = await ins("styles", { brewery_id: breweryId, name: `Digest allocation ${crypto.randomUUID()}` });
    const past = await beer(`Digest history ${crypto.randomUUID()}`, style.id);
    const history = await releasePool(past, 6);
    await submit(reader, [{ skuId: past.kegId, releaseId: history.keg, qty: 2 }, { skuId: past.caseId, releaseId: history.case, qty: 5 }]);
    const b = await beer(`Digest allocation ${crypto.randomUUID()}`, style.id);
    const r = await releasePool(b, pool);
    const [encoded] = digest(0, `
      update public.releases set released_at = now() - interval '30 days' where id in ('${history.keg}', '${history.case}');
      update public.releases set released_at = now() - interval '${oldKeg ? 30 : 1} days' where id = '${r.keg}';
      update public.releases set ships_from = '${sameDate ? "2030-01-16" : "2030-01-23"}' where id = '${r.case}'`,
      `select jsonb_agg(to_jsonb(r)) from public.release_digest_rows() r where user_id = '${reader.userId}' and batch_id = '${b.batchId}'`);
    const digestRows = JSON.parse(encoded) as DigestRow[];
    const quantities = [r.keg, r.case].map(id => digestRows.find(row => row.release_id === id)?.suggested_qty ?? 0);
    expect(quantities).toEqual(expected);
    const [mail] = buildReleaseDigests(digestRows, "https://mgr.test");
    const fresh = mail.text.split("NEW THIS WEEK\n")[1].split("\n\n")[0];
    if (sameDate) {
      expect(fresh).toContain("2 × Pool keg");
      expect(fresh).toContain("5 × Pool case");
    } else if (oldKeg) {
      expect(fresh).toContain("Your usual: 5 × Pool case");
      expect(fresh).not.toContain("Pool keg");
    }
    if (share) expect(fresh).toContain("You can order 0.5 bbl more of this batch");
    const suggested = digestRows.filter(row => (row.suggested_qty ?? 0) > 0);
    expect(suggested.reduce((total, row) => total + row.suggested_qty! * row.bbl_per_unit!, 0)).toBeLessThanOrEqual(pool);
    await expect(submit(reader, suggested.map(row => ({ skuId: row.sku_id, releaseId: row.release_id, qty: row.suggested_qty! })))).resolves.toMatchObject({ order_id: expect.any(String) });
    expect(Number((await rows(b.batchId)).get(r.keg)!.pool_left_bbl)).toBeGreaterThanOrEqual(0);
  });

  it("leaves out a login with no email, and a closed brewery", async () => {
    const reader = await makeBuyer("Digest no email");
    await releasePool(await beer("Digest Ale"), 6);
    const count = `select count(*) > 0 from public.release_digest_rows() where user_id = '${reader.userId}'`;
    expect(digest(0, "select", count)).toEqual(["t"]);
    expect(digest(0, `update auth.users set email = null where id = '${reader.userId}'`, count)).toEqual(["f"]);
    expect(digest(0, `update public.breweries set closed_at = now() where id = '${breweryId}'`, count)).toEqual(["f"]);
  });

  // The last digest day is 7 days before this one, and 8 days ago when today makes up a missed run.
  it.each([
    { run: "on the day", daysAgo: 0, released: "7 days", at: "00:00", delay: 0, isNew: true },
    { run: "on the day", daysAgo: 0, released: "8 days", at: "23:59", delay: 0, isNew: false },
    { run: "a day late", daysAgo: 1, released: "7 days", at: "00:30", delay: 0, isNew: true },
    { run: "a day late", daysAgo: 1, released: "9 days", at: "23:59", delay: 0, isNew: false },
    { run: "on the day", daysAgo: 0, released: "14 days", at: "12:00", delay: 7, isNew: true },
    { run: "on the day", daysAgo: 0, released: "15 days", at: "12:00", delay: 7, isNew: false },
  ] as const)("sent $run, a beer released $released ago at $at to a customer who waits $delay days: new is $isNew", async ({ daysAgo, released, at, delay, isNew }) => {
    const reader = await makeBuyer(`Digest reader ${crypto.randomUUID()}`);
    const { keg } = await releasePool(await beer(`Digest Kolsch ${crypto.randomUUID()}`), 6);
    expect(digest(daysAgo, `
      update public.customers set release_delay_days = ${delay} where id = '${reader.customerId}';
      update public.releases r set released_at = (private.brewery_today(r.brewery_id) - interval '${released}' + time '${at}') at time zone b.timezone
        from public.breweries b where b.id = r.brewery_id and r.id = '${keg}'`,
      `select new_this_week from public.release_digest_rows() where user_id = '${reader.userId}' and release_id = '${keg}'`)).toEqual([isNew ? "t" : "f"]);
  });
});

describe("suggested order", () => {
  it("follows recent orders: the latest counts most, less what is already ordered, within what is left", async () => {
    const regular = await makeBuyer("Regular buyer");
    const style = await ins("styles", { brewery_id: breweryId, name: `Suggest ${crypto.randomUUID().slice(0, 6)}` });
    // Three earlier keg orders of the style, oldest first: 2, 4 and 6.
    for (const qty of [2, 4, 6]) {
      const past = await beer(`Past ${qty} ${crypto.randomUUID().slice(0, 4)}`, style.id);
      const r = await releasePool(past, 6);
      await submit(regular, [{ skuId: past.kegId, qty, releaseId: r.keg }]);
    }
    const next = await beer("Suggested Sour", style.id);
    const r = await releasePool(next, 6);
    const suggest = async () => await runCommand("portal_suggested_order", {}, regular) as { releaseId: string; skuId: string; qty: number; lastOn: string }[];
    // (6 + 4/2 + 2/4) / (1 + 1/2 + 1/4) = 4.86: five, not the plain average of four. No case history, so no case suggestion.
    expect((await suggest()).filter((s) => s.releaseId === r.keg || s.releaseId === r.case)).toMatchObject([{ releaseId: r.keg, skuId: next.kegId, qty: 5, lastOn: sql(`select private.brewery_today('${breweryId}')`, true)[0] }]);
    await submit(regular, [{ skuId: next.kegId, qty: 3, releaseId: r.keg }]);
    // Three of the five are ordered.
    expect((await suggest()).find((s) => s.releaseId === r.keg)).toMatchObject({ qty: 2 });
    // Another buyer takes the rest of the pool (9 kegs): nothing is left to suggest.
    await submit(buyer, [{ skuId: next.kegId, qty: 9, releaseId: r.keg }]);
    expect((await suggest()).some((s) => s.releaseId === r.keg)).toBe(false);
  });

  it("dates the latest order on the brewery's day, not UTC's", async () => {
    const regular = await makeBuyer("Evening buyer");
    const style = await ins("styles", { brewery_id: breweryId, name: `Evening ${crypto.randomUUID().slice(0, 6)}` });
    const past = await beer(`Evening past ${crypto.randomUUID().slice(0, 4)}`, style.id);
    const { order_id } = await submit(regular, [{ skuId: past.kegId, qty: 2, releaseId: (await releasePool(past, 6)).keg }]);
    // 23:30 at the brewery two days ago is already the next day in UTC.
    const [orderedOn, utcDay] = sql(`with moved as (
        update public.orders o set created_at = (private.brewery_today('${breweryId}') - 2 + time '23:30') at time zone b.timezone
        from public.breweries b where b.id = o.brewery_id and o.id = '${order_id}' returning o.created_at)
      select private.brewery_today('${breweryId}') - 2, (created_at at time zone 'UTC')::date from moved`, true)[0].split("|");
    expect(utcDay).not.toBe(orderedOn);
    const next = await releasePool(await beer("Evening Sour", style.id), 6);
    const suggested = await runCommand("portal_suggested_order", {}, regular) as { releaseId: string; lastOn: string }[];
    expect(suggested.find((s) => s.releaseId === next.keg)).toMatchObject({ lastOn: orderedOn });
  });

  describe("when little of a batch is left (#2714)", () => {
    type Suggestion = { releaseId: string; skuId: string; qty: number; canRoundUp: boolean };
    /** A buyer who has ordered `cases` cases and `kegs` kegs of a style. */
    async function regularOf(styleId: string, cases: number, kegs: number) {
      const regular = await makeBuyer(`Usual ${crypto.randomUUID().slice(0, 6)}`);
      const past = await beer(`Usual past ${crypto.randomUUID().slice(0, 6)}`, styleId);
      const r = await releasePool(past, 10);
      await submit(regular, [{ skuId: past.caseId, qty: cases, releaseId: r.case }, { skuId: past.kegId, qty: kegs, releaseId: r.keg }]);
      return regular;
    }
    const newStyle = () => ins("styles", { brewery_id: breweryId, name: `Little left ${crypto.randomUUID().slice(0, 6)}` });
    const suggestedOn = async (who: Buyer, releaseIds: string[]) =>
      (await runCommand("portal_suggested_order", {}, who) as Suggestion[]).filter((s) => releaseIds.includes(s.releaseId));
    const linesOf = (suggested: Suggestion[]) => suggested.map(({ skuId, qty, releaseId }) => ({ skuId, qty, releaseId }));

    it("suggests a batch's packages only as far as they fit together, and an order of them is accepted", async () => {
      const style = await newStyle();
      const regular = await regularOf(style.id, 8, 1);
      const b = await beer("Little Left Lager", style.id);
      const r = await releasePool(b, 1);
      // Eight cases (0.8 bbl) and one keg (0.5 bbl) each fit in 1 bbl alone.
      const suggested = await suggestedOn(regular, [r.keg, r.case]);
      const barrels = suggested.reduce((n, s) => n + s.qty * (s.skuId === b.kegId ? 0.5 : 0.1), 0);
      expect(barrels).toBeGreaterThan(0);
      expect(barrels).toBeLessThanOrEqual(1);
      await expect(submit(regular, linesOf(suggested))).resolves.toMatchObject({ order_id: expect.any(String) });
    });

    it("offers scarce ship dates as alternatives, refits after cart changes, and keeps email jointly fitted", async () => {
      const style = await newStyle();
      const regular = await regularOf(style.id, 5, 2);
      const b = await beer("Alternative Amber", style.id);
      const r = await releasePool(b, 1, "2030-01-16");
      sql(`update public.releases set ships_from = '2030-01-23' where id = '${r.case}'`);
      const suggest = async (cart: { skuId: string; releaseId?: string; qty: number }[] = []) =>
        (await runCommand("portal_suggested_order", { cart }, regular) as Suggestion[]).filter(s => [r.keg, r.case].includes(s.releaseId));
      expect((await suggest()).map(s => [s.releaseId, s.qty])).toEqual([[r.keg, 2], [r.case, 5]]);
      expect(await suggest([{ skuId: b.kegId, releaseId: r.keg, qty: 2 }])).toEqual([]);
      expect(await suggest([{ skuId: b.kegId, releaseId: r.keg, qty: 1 }])).toMatchObject([{ releaseId: r.case, qty: 5 }]);
      expect((await suggest()).map(s => s.qty)).toEqual([2, 5]);
      const email = sql(`select coalesce(sum(s.qty * f.bbl_per_unit), 0) from private.suggested_order('${breweryId}', '${regular.customerId}', '[]'::jsonb, false) s join public.skus k on k.id = s.sku_id join public.formats f on f.id = k.format_id where s.release_id in ('${r.keg}', '${r.case}')`);
      expect(Number(email[0])).toBeLessThanOrEqual(1);
      await expect(submit(regular, linesOf(await suggest()))).rejects.toThrow(/Only 1 bbl/);
      await expect(submit(regular, [{ skuId: b.kegId, releaseId: r.keg, qty: 1 }, ...linesOf(await suggest([{ skuId: b.kegId, releaseId: r.keg, qty: 1 }]))])).resolves.toMatchObject({ order_id: expect.any(String) });
    });

    it("keeps buyer ceilings separate from the remaining physical pool for date alternatives", async () => {
      const style = await newStyle();
      const regular = await regularOf(style.id, 5, 2);
      await admin.from("customers").update({ release_share_pct: 50 }).eq("id", regular.customerId);
      const b = await beer("Alternative Ceiling", style.id);
      const r = await releasePool(b, 1);
      sql(`update public.releases set ships_from = '2030-01-23' where id = '${r.case}'`);
      const catalog = (await runCommand("portal_catalog", {}, regular) as Omit<ShopCatalogItem, "qty">[]).map(item => ({ ...item, qty: 0 }));
      const suggestions = await suggestedOn(regular, [r.keg, r.case]);
      expect(fitSuggestions(suggestions, catalog).map(s => [s.releaseId, s.qty])).toEqual([[r.keg, 1], [r.case, 5]]);
      const held = [{ skuId: b.kegId, releaseId: r.keg, qty: 1 }];
      const remaining = (await runCommand("portal_suggested_order", { cart: held }, regular) as Suggestion[]).filter(s => s.releaseId === r.case);
      expect(remaining).toMatchObject([{ qty: 5 }]); // Physical beer remains; this buyer has used their ceiling.
      expect(fitSuggestions(remaining, catalog.map(item => item.skuId === b.kegId ? { ...item, qty: 1, offer: r.keg } : item))).toEqual([]);
    });

    it("does not make unpooled dates compete, and leaves cart-selected stock packages alone", async () => {
      const style = await newStyle();
      const regular = await regularOf(style.id, 8, 1);
      const b = await beer("Unpooled Alternatives", style.id);
      const { releases } = await runCommand("release_sku", { batchId: b.batchId, shipsFrom: "2030-01-16", lines: [{ skuId: b.kegId, qty: 1 }, { skuId: b.caseId, qty: 8 }] }, salesCtx) as { releases: Release[] };
      const keg = releases.find(r => r.sku_id === b.kegId)!.id;
      const cases = releases.find(r => r.sku_id === b.caseId)!.id;
      sql(`update public.releases set ships_from = '2030-01-23' where id = '${cases}'`);
      for (const releaseId of [keg, undefined]) {
        const suggested = await runCommand("portal_suggested_order", { cart: [{ skuId: b.kegId, qty: 1, releaseId }] }, regular) as Suggestion[];
        expect(suggested.filter(s => releases.some(r => r.id === s.releaseId))).toMatchObject([{ releaseId: cases, qty: 8 }]);
      }
    });

    it("allows layer rounding per alternative date only while the cart leaves that layer available", async () => {
      const style = await newStyle();
      const regular = await regularOf(style.id, 8, 1);
      const b = await beer("Alternative Layers", style.id);
      const r = await releasePool(b, 1.8);
      sql(`update public.releases set ships_from = '2030-01-23' where id = '${r.case}'`);
      await admin.from("formats").update({ pallet_fit: 10 }).eq("brewery_id", breweryId).eq("name", "Pool case");
      try {
        expect((await suggestedOn(regular, [r.case]))[0]).toMatchObject({ qty: 8, canRoundUp: true });
        const suggested = await runCommand("portal_suggested_order", { cart: [{ skuId: b.kegId, releaseId: r.keg, qty: 1 }] }, regular) as Suggestion[];
        expect(suggested.find(s => s.releaseId === r.case)).toMatchObject({ qty: 8, canRoundUp: false });
      } finally {
        await admin.from("formats").update({ pallet_fit: null }).eq("brewery_id", breweryId).eq("name", "Pool case");
      }
    });

    it("subtracts composed cases before fitting a later keg and its rounding allowance", async () => {
      const style = await newStyle();
      const regular = await makeBuyer("Composed-case buyer");
      const four = await runCommand("upsert_format", { name: "Suggestion 4pk 16oz", basis: "packaged", packageType: "can", bblPerUnit: 0.016129 }, adminCtx) as { id: string };
      const cases = await runCommand("upsert_format", { name: "Suggestion case 6x4pk", basis: "packaged", packageType: "can" }, adminCtx) as { id: string };
      await runCommand("replace_format_components", { formatId: cases.id, components: [{ childFormatId: four.id, qty: 6 }] }, adminCtx);
      const packaged = async (name: string, pool: number) => {
        const keg = await seedCatalog(breweryId, { product: name, sku: `${name} keg`, packageType: "keg", bblPerUnit: 0.5, format: "Composed suggestion keg" });
        await admin.from("brands").update({ style_id: style.id }).eq("id", keg.brandId);
        const caseSku = await ins("skus", { brewery_id: breweryId, brand_id: keg.brandId, format_id: cases.id, name: `${name} case` });
        for (const formatId of [keg.formatId, cases.id]) await priceSku(breweryId, { saleChannelId, brandId: keg.brandId, formatId, cents: 2000 });
        await admin.from("formats").update({ pallet_fit: 1 }).eq("id", keg.formatId);
        const batch = await ins("batches", { brewery_id: breweryId, intended_brand_id: keg.brandId, planned_on: "2030-01-02", planned_bbl: 10, created_by: adminCtx.userId });
        const { releases } = await runCommand("release_sku", { batchId: batch.id, wholesaleBbl: pool, shipsFrom: "2030-01-16", lines: [{ skuId: caseSku.id }, { skuId: keg.skuId }] }, salesCtx) as { releases: Release[] };
        return { kegId: keg.skuId, caseId: caseSku.id, keg: releases.find(r => r.sku_id === keg.skuId)!.id, cases: releases.find(r => r.sku_id === caseSku.id)!.id };
      };
      const past = await packaged("Composed history", 10);
      await submit(regular, [{ skuId: past.caseId, releaseId: past.cases, qty: 10 }, { skuId: past.kegId, releaseId: past.keg, qty: 1 }]);
      const next = await packaged("Composed alternatives", 1);
      sql(`update public.releases set ships_from = '2030-01-23' where id = '${next.keg}'`);
      expect((await admin.from("formats").select("bbl_per_unit").eq("id", cases.id).single()).data?.bbl_per_unit).toBeNull();
      const suggest = async (qty: number) => (await runCommand("portal_suggested_order", { cart: qty ? [{ skuId: next.caseId, releaseId: next.cases, qty }] : [] }, regular) as Suggestion[]).find(s => s.releaseId === next.keg);
      expect(await suggest(0)).toMatchObject({ qty: 1, canRoundUp: true });
      expect(await suggest(5)).toMatchObject({ qty: 1, canRoundUp: false });
      expect(await suggest(10)).toBeUndefined();
      expect(await suggest(0)).toMatchObject({ qty: 1, canRoundUp: true });
    });

    it("still suggests a package when an earlier one of the batch did not fit", async () => {
      const style = await newStyle();
      const regular = await regularOf(style.id, 5, 1);
      const firkin = await ins("formats", { brewery_id: breweryId, name: "Pool firkin", basis: "packaged", package_type: "keg", bbl_per_unit: 0.25 });
      const withFirkin = async (name: string, wholesaleBbl: number) => {
        const b = await beer(name, style.id);
        const sku = await ins("skus", { brewery_id: breweryId, brand_id: b.brandId, format_id: firkin.id, name: `${name} firkin` });
        await priceSku(breweryId, { saleChannelId, brandId: b.brandId, formatId: firkin.id, cents: 5000 });
        const { releases } = await runCommand("release_sku", { batchId: b.batchId, wholesaleBbl, shipsFrom: "2030-01-16", lines: [sku.id, b.kegId, b.caseId].map((skuId) => ({ skuId })) }, salesCtx) as { releases: Release[] };
        // Packages take their turn by release id.
        for (const [i, skuId] of [sku.id, b.kegId, b.caseId].entries()) {
          const release = releases.find((r) => r.sku_id === skuId)!;
          const id = `00000000-0000-4000-8000-${b.batchId.slice(-11)}${i}`;
          sql(`update public.releases set id = '${id}' where id = '${release.id}'`);
          release.id = id;
        }
        return { firkinId: sku.id, caseId: b.caseId, releases };
      };
      const past = await withFirkin("Past Porter", 5);
      await submit(regular, [{ skuId: past.firkinId, qty: 2, releaseId: past.releases.find((r) => r.sku_id === past.firkinId)!.id }]);
      const { firkinId, caseId, releases } = await withFirkin("Short Schwarzbier", 0.6);
      // Two firkins take 0.5 of the 0.6 bbl. The usual keg does not fit, and one of the five cases does.
      expect((await suggestedOn(regular, releases.map((r) => r.id))).map((s) => [s.skuId, s.qty])).toEqual([[firkinId, 2], [caseId, 1]]);
    });

    it("still suggests the usual of both when they fit, and on a batch with no pool", async () => {
      const style = await newStyle();
      const regular = await regularOf(style.id, 8, 1);
      const roomy = await releasePool(await beer("Roomy Rye", style.id), 6);
      const unpooled = await beer("Unpooled Pale", style.id);
      const { releases } = await runCommand("release_sku", { batchId: unpooled.batchId, shipsFrom: "2030-01-16", lines: [{ skuId: unpooled.kegId, qty: 1 }, { skuId: unpooled.caseId, qty: 8 }] }, salesCtx) as { releases: Release[] };
      for (const ids of [[roomy.keg, roomy.case], releases.map((r) => r.id)]) {
        expect((await suggestedOn(regular, ids)).map((s) => s.qty).sort()).toEqual([1, 8]);
      }
    });

    it("lets a batch's packages round up to a full layer only when the pool holds a layer of each", async () => {
      const style = await newStyle();
      const regular = await regularOf(style.id, 8, 1);
      // The two formats this file's beers share: ten cases or two kegs to a layer, 1 bbl each.
      const layers = (cases: number | null, kegs: number | null) => Promise.all([["Pool case", cases], ["Pool keg", kegs]].map(([name, pallet_fit]) =>
        admin.from("formats").update({ pallet_fit: pallet_fit as number | null }).eq("brewery_id", breweryId).eq("name", name as string)));
      await layers(10, 2);
      try {
        const roundUps = async (name: string, wholesaleBbl: number) => {
          const r = await releasePool(await beer(name, style.id), wholesaleBbl);
          return (await suggestedOn(regular, [r.keg, r.case])).filter((s) => s.canRoundUp).length;
        };
        // The usual order is 1.3 bbl, and a layer of each is 2 bbl more.
        expect(await roundUps("Tight Tripel", 3.2)).toBe(0);
        expect(await roundUps("Wide Wit", 3.3)).toBe(2);
      } finally { await layers(null, null); }
    });

    it("sells the last barrels once when two buyers place their suggested orders at the same time", async () => {
      const style = await newStyle();
      const buyers = [await regularOf(style.id, 8, 1), await regularOf(style.id, 8, 1)];
      const b = await beer("Last Barrel Bock", style.id);
      const r = await releasePool(b, 1);
      const quotes = await Promise.all(buyers.map(async (who) => await runCommand("portal_quote_order",
        { shipToId: who.shipToId, requestedShipDate: "2030-02-01", lines: linesOf(await suggestedOn(who, [r.keg, r.case])) }, who) as { quoteId: string }));
      const placed = await Promise.allSettled(buyers.map((who, i) => runCommand("portal_submit_quote", { quoteId: quotes[i].quoteId }, who)));
      expect(placed.map((p) => p.status).sort()).toEqual(["fulfilled", "rejected"]);
      expect(String((placed.find((p) => p.status === "rejected") as PromiseRejectedResult).reason)).toMatch(/left in this release/);
      expect(Number((await rows(b.batchId)).get(r.keg)!.pool_left_bbl)).toBeGreaterThanOrEqual(0);
    });
  });
});
