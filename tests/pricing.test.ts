import { rawDatabase } from "./raw-database";
// tests/pricing.test.ts — the price grid: channel × group × format (spec 2026-09-07-mgr-pricing-grid-naming).
import { describe, it, expect, beforeAll } from "vitest";
import { insertFixture, orderLineBaseline, admin, makeBrewery, makeStaffCtx, seedCatalog, seedCustomer, seedLocation, seedPriceGroup, priceSku, channelId, makeCustomerUser, asUser } from "./helpers"
import { runCommand } from "@/lib/commands/registry";
import { itemsEstimate } from "@/lib/mgr/new-order-view";
import { toOrderViewProps, type OrderSnapshot } from "@/lib/mgr/order-view";
import "@/lib/commands/all";

let b: { id: string }; let ctx: Awaited<ReturnType<typeof makeStaffCtx>>;
let cat: Awaited<ReturnType<typeof seedCatalog>>; let wholesale: string; let taproom: string; let group: string;
beforeAll(async () => {
  b = await makeBrewery(); ctx = await makeStaffCtx(b.id, ["sales", "pricing_manager"]); cat = await seedCatalog(b.id);
  wholesale = await channelId(b.id, "Wholesale"); taproom = await channelId(b.id, "Taproom");
  group = await seedPriceGroup(b.id, "1", 1);   // the one row every describe below prices on
});

// The grid RPCs run as staff: assert_staff reads auth.uid(), which the service
// key does not carry, so these go through the pricing manager's client.
async function setCell(channel: string, group: string, cents: number) {
  return ctx.db.rpc("set_channel_price", { p_brewery: b.id, p_sale_channel: channel, p_price_group: group, p_format: cat.formatId, p_unit_price_cents: cents, p_request_id: crypto.randomUUID() });
}

const group_rpc = (p: Record<string, unknown>) => rawDatabase(ctx.db).rpc("upsert_price_group", { p_brewery: b.id, p_id: null, p_cost_ceiling_cents: null, p_request_id: crypto.randomUUID(), ...p });

describe("price groups", () => {
  it("a group is unique by name and by position within a brewery", async () => {
    const dupName = await admin.from("price_groups").insert({ brewery_id: b.id, name: "1", position: 9 });
    const dupPos = await admin.from("price_groups").insert({ brewery_id: b.id, name: "9", position: 1 });
    expect(dupName.error?.code).toBe("23505"); expect(dupPos.error?.code).toBe("23505");
  });
  it("upsert_price_group creates, renames, and refuses a duplicate name or position", async () => {
    const made = await group_rpc({ p_name: "2", p_position: 2 });
    expect(made.error).toBeNull();
    expect(made.data).toMatchObject({ name: "2", position: 2, cost_ceiling_cents: null });
    const id = (made.data as { id: string }).id;

    // an update keeps the row and takes the ceiling (#189 D7: it only suggests)
    const renamed = await group_rpc({ p_id: id, p_name: "2A", p_position: 2, p_cost_ceiling_cents: 4200 });
    expect(renamed.error).toBeNull();
    expect(renamed.data).toMatchObject({ id, name: "2A", cost_ceiling_cents: 4200 });

    const dupName = await group_rpc({ p_name: "1", p_position: 7 });
    expect(dupName.error).toMatchObject({ code: "P0001" });
    const dupPos = await group_rpc({ p_name: "7", p_position: 1 });
    expect(dupPos.error).toMatchObject({ code: "P0001" });
    expect(dupPos.error?.message).not.toBe(dupName.error?.message);
    const dupOnUpdate = await group_rpc({ p_id: id, p_name: "1", p_position: 2 });
    expect(dupOnUpdate.error).toMatchObject({ code: "P0001" });
    expect(dupOnUpdate.error?.message).toBe(dupName.error?.message);
  });
  it("upsert_price_group and delete_price_group refuse an unknown id", async () => {
    const unknown = crypto.randomUUID();
    const updated = await group_rpc({ p_id: unknown, p_name: "ghost", p_position: 99 });
    expect(updated.error?.message).toBe("price group not found");
    const deleted = await ctx.db.rpc("delete_price_group", { p_brewery: b.id, p_id: unknown, p_request_id: crypto.randomUUID() });
    expect(deleted.error?.message).toBe("price group not found");
  });
  it("delete_price_group removes an unused group but a group a brand sits on is held by the FK", async () => {
    const spare = await group_rpc({ p_name: "spare", p_position: 50 });
    const spareId = (spare.data as { id: string }).id;
    const gone = await ctx.db.rpc("delete_price_group", { p_brewery: b.id, p_id: spareId, p_request_id: crypto.randomUUID() });
    expect(gone.error).toBeNull();
    expect(gone.data).toEqual({ id: spareId, deleted: true });
    expect((await admin.from("price_groups").select("id").eq("id", spareId).maybeSingle()).data).toBeNull();

    // cat.brandId sits on `group` (set below); the composite FK raises 23503.
    await admin.from("brands").update({ price_group_id: group }).eq("id", cat.brandId);
    const held = await ctx.db.rpc("delete_price_group", { p_brewery: b.id, p_id: group, p_request_id: crypto.randomUUID() });
    expect(held.error?.code).toBe("23503");
  });
  it("a brand on another brewery's group is rejected by the composite FK", async () => {
    const other = await makeBrewery(); const foreign = await seedPriceGroup(other.id, "1", 1);
    const { error } = await admin.from("brands").update({ price_group_id: foreign }).eq("id", cat.brandId);
    expect(error?.code).toBe("23503");
  });
});

describe("channel prices resolve one cell per channel × group × format", () => {
  beforeAll(async () => {
    await admin.from("brands").update({ price_group_id: group }).eq("id", cat.brandId);
  });
  it("an unpriced sku is not in sku_prices; a cell prices every sku of that brand's group on that channel", async () => {
    const before = await admin.from("sku_prices").select("sku_id").eq("brewery_id", b.id);
    expect(before.data).toEqual([]);
    const { error } = await setCell(wholesale, group, 13200); expect(error).toBeNull();
    const rows = await admin.from("sku_prices").select("sale_channel_id, sku_id, unit_price_cents").eq("brewery_id", b.id);
    expect(rows.data).toEqual([{ sale_channel_id: wholesale, sku_id: cat.skuId, unit_price_cents: 13200 }]);
  });
  it("the same sku prices differently per channel and repricing a cell replaces it", async () => {
    await setCell(taproom, group, 700);
    await setCell(wholesale, group, 13500);
    const rows = await admin.from("sku_prices").select("sale_channel_id, unit_price_cents").eq("sku_id", cat.skuId).order("unit_price_cents");
    expect(rows.data).toEqual([{ sale_channel_id: taproom, unit_price_cents: 700 }, { sale_channel_id: wholesale, unit_price_cents: 13500 }]);
  });
  it("clearing a cell unprices the sku on that channel only", async () => {
    const { error } = await ctx.db.rpc("clear_channel_price", { p_brewery: b.id, p_sale_channel: taproom, p_price_group: group, p_format: cat.formatId, p_request_id: crypto.randomUUID() });
    expect(error).toBeNull();
    const rows = await admin.from("sku_prices").select("sale_channel_id").eq("sku_id", cat.skuId);
    expect(rows.data).toEqual([{ sale_channel_id: wholesale }]);
  });
  it("a channel, group or format with a cell cannot be deleted", async () => {
    const t = await admin.from("price_groups").delete().eq("id", group); expect(t.error?.code).toBe("23503");
    const f = await admin.from("formats").delete().eq("id", cat.formatId); expect(f.error?.code).toBe("23503");
    const c = await admin.from("sale_channels").delete().eq("id", wholesale); expect(c.error?.code).toBe("23503");
  });
});

describe("customers and orders carry the channel", () => {
  it("a customer needs a sale channel", async () => {
    const { error } = await rawDatabase(admin).from("customers").insert({ brewery_id: b.id, name: "NoChan", type: "retailer", state: "PA" });
    expect(error?.code).toBe("23502");
    // and the RPC says so in words rather than letting the not-null speak
    const rpc = await ctx.db.rpc("upsert_customer", {
      p_brewery: b.id, p_id: null, p_name: "NoChan RPC", p_type: "retailer", p_state: "PA",
      p_sale_channel: null, p_license_no: null, p_payment_terms: null, p_tax_treatment: null,
      p_request_id: crypto.randomUUID(),
    });
    expect(rpc.error?.message).toBe("customer needs a sale channel");
  });
  it("create_order copies the customer's channel and prices lines from it; an unpriced sku is refused", async () => {
    const cust = await seedCustomer(b.id, { name: "Grid Bar" });
    const loc = await seedLocation(b.id);
    const created = await runCommand("create_order", { kind: "wholesale", customerId: cust.customerId, shipToId: cust.shipToId, fromLocationId: loc.id, lines: [{ skuId: cat.skuId, qty: 2 }] }, ctx) as { order_id: string };
    const o = await admin.from("orders").select("sale_channel_id, order_lines(unit_price_cents)").eq("id", created.order_id).single();
    expect(o.data!.sale_channel_id).toBe(wholesale);
    expect(o.data!.order_lines).toEqual([{ unit_price_cents: 13500 }]);
    const dtc = await seedCustomer(b.id, { name: "DTC Buyer", saleChannelId: await channelId(b.id, "DTC") });
    // #490: the refusal names the SKU, never its id
    const refused = await runCommand("create_order", { kind: "wholesale", customerId: dtc.customerId, shipToId: dtc.shipToId, fromLocationId: loc.id, lines: [{ skuId: cat.skuId, qty: 1 }] }, ctx).catch((e: Error) => e);
    expect((refused as Error).message).toMatch(/IPA case is not active and priced/);
    expect((refused as Error).message).not.toContain(cat.skuId);
  });
  it("list_skus narrowed to a sale channel offers only the SKUs priced on it (#490)", async () => {
    const priced = await runCommand("list_skus", { saleChannelId: wholesale }, ctx) as { id: string }[];
    expect(priced.map(s => s.id)).toContain(cat.skuId);
    expect(await runCommand("list_skus", { saleChannelId: await channelId(b.id, "DTC") }, ctx)).toEqual([]);
  });
  it("a portal customer reads only its own channel prices through the portal projection", async () => {
    const foreignCell = await setCell(taproom, group, 700);
    expect(foreignCell.error).toBeNull();
    const cust = await seedCustomer(b.id, { name: "Portal Co" });
    const email = (await makeCustomerUser(cust.customerId)).email; const db = await asUser(email);
    const base = await db.from("channel_prices").select("sale_channel_id");
    expect(base.error).toBeNull();
    expect(base.data).toEqual([]);
    const prices = await db.from("portal_sku_prices").select("sale_channel_id, sku_id, unit_price_cents");
    expect(prices.error).toBeNull();
    expect(prices.data!.every((r) => r.sale_channel_id === wholesale)).toBe(true);
    expect(prices.data).toContainEqual({ sale_channel_id: wholesale, sku_id: cat.skuId, unit_price_cents: 13500 });
    const foreign = await db.from("portal_sku_prices").select("sku_id").eq("sale_channel_id", taproom);
    expect(foreign.error).toBeNull();
    expect(foreign.data).toEqual([]);
    const chans = await db.from("sale_channels").select("id"); expect(chans.data).toEqual([]);
  });
});

// The commands over those RPCs. Its own brewery: the describes above leave
// `b` with groups "1" and "2A", and these assert on the whole group list.
describe("pricing commands", () => {
  let cb: { id: string }; let cctx: Awaited<ReturnType<typeof makeStaffCtx>>;
  let ccat: Awaited<ReturnType<typeof seedCatalog>>; let cWholesale: string;
  beforeAll(async () => {
    cb = await makeBrewery(); cctx = await makeStaffCtx(cb.id, ["sales", "pricing_manager"]); ccat = await seedCatalog(cb.id);
    cWholesale = await channelId(cb.id, "Wholesale");
    await seedPriceGroup(cb.id, "1", 1);
  });

  it("upsert_price_group creates and renames; a duplicate position is refused without changing groups", async () => {
    const t = await runCommand("upsert_price_group", { name: "2", position: 2 }, cctx) as { id: string; name: string };
    expect(t.name).toBe("2");
    const renamed = await runCommand("upsert_price_group", { id: t.id, name: "two", position: 2, costCeilingCents: 900 }, cctx) as { name: string; cost_ceiling_cents: number };
    expect(renamed).toMatchObject({ name: "two", cost_ceiling_cents: 900 });
    await expect(runCommand("upsert_price_group", { name: "three", position: 1 }, cctx)).rejects.toMatchObject({ code: "bad_request", status: 400 });
    const groups = await runCommand("list_price_groups", {}, cctx) as { name: string }[];
    expect(groups.map((x) => x.name)).toEqual(["1", "two"]);
  });

  it("set_channel_price fills a cell, list_channel_prices reads it, clear_channel_price empties it; a group in use cannot be deleted", async () => {
    const groups = await runCommand("list_price_groups", {}, cctx) as { id: string; name: string }[];
    const t2 = groups.find((x) => x.name === "two")!.id;
    await runCommand("set_channel_price", { saleChannelId: cWholesale, priceGroupId: t2, formatId: ccat.formatId, unitPriceCents: 15400 }, cctx);
    const cells = await runCommand("list_channel_prices", { saleChannelId: cWholesale }, cctx) as { price_group_id: string; unit_price_cents: number; price_groups: { name: string }; formats: { name: string } }[];
    const cell = cells.find((c) => c.price_group_id === t2)!;
    expect(cell.unit_price_cents).toBe(15400);
    expect(cell.price_groups.name).toBe("two");
    expect(cell.formats.name).toBeTruthy();
    await expect(runCommand("delete_price_group", { priceGroupId: t2 }, cctx)).rejects.toThrow(/in use/);
    await runCommand("clear_channel_price", { saleChannelId: cWholesale, priceGroupId: t2, formatId: ccat.formatId }, cctx);
    await runCommand("delete_price_group", { priceGroupId: t2 }, cctx);
    expect((await runCommand("list_price_groups", {}, cctx) as unknown[]).length).toBe(1);
  });

  it("a price for a group a coworker just deleted says it is gone, not a database error (#2692)", async () => {
    const { id: gone } = await runCommand("upsert_price_group", { name: "Gone", position: 98 }, cctx) as { id: string };
    await runCommand("delete_price_group", { priceGroupId: gone }, cctx);
    await expect(runCommand("set_channel_price", { saleChannelId: cWholesale, priceGroupId: gone, formatId: ccat.formatId, unitPriceCents: 1250 }, cctx))
      .rejects.toMatchObject({ status: 404, code: "not_found" });
  });

  it("upsert_customer requires a sale channel and upsert_brand takes a price group", async () => {
    await expect(runCommand("upsert_customer", { name: "X", type: "retailer", state: "PA" }, cctx)).rejects.toThrow();
    const c = await runCommand("upsert_customer", { name: "X", type: "retailer", state: "PA", saleChannelId: cWholesale }, cctx) as { id: string; sale_channel_id: string };
    expect(c.sale_channel_id).toBe(cWholesale);
    const listed = await runCommand("list_customers", {}, cctx) as { id: string; sale_channels: { name: string } }[];
    expect(listed.find((r) => r.id === c.id)!.sale_channels.name).toBe("Wholesale");
    const pg = (await runCommand("list_price_groups", {}, cctx) as { id: string }[])[0].id;
    const br = await runCommand("upsert_brand", { id: ccat.brandId, name: "Hazy", priceGroupId: pg }, cctx) as { price_group_id: string };
    expect(br.price_group_id).toBe(pg);
  });

  it("warehouse can list groups but not set a price", async () => {
    const wh = await makeStaffCtx(cb.id, "warehouse");
    await runCommand("list_price_groups", {}, wh);
    const pg = (await runCommand("list_price_groups", {}, cctx) as { id: string }[])[0].id;
    await expect(runCommand("set_channel_price", { saleChannelId: cWholesale, priceGroupId: pg, formatId: ccat.formatId, unitPriceCents: 1 }, wh)).rejects.toThrow();
  });
});

// #2523: New order quotes a price before anything is saved, so what it shows must be what the save charges.
describe("the price New order shows is the price a saved order gets", () => {
  it("matches on each customer's own channel, and a package with no price there is neither offered nor saved", async () => {
    const nb = await makeBrewery();
    const sales = await makeStaffCtx(nb.id, "sales");
    const cans = await seedCatalog(nb.id, { product: "Alpha", sku: "Alpha case" });
    const keg = await seedCatalog(nb.id, { product: "Beta", sku: "Beta keg", packageType: "keg", bblPerUnit: 0.5 });
    const loc = await seedLocation(nb.id);
    const dtc = await channelId(nb.id, "DTC");
    const buyers = [await seedCustomer(nb.id, { name: "Bar" }), await seedCustomer(nb.id, { name: "Club", saleChannelId: dtc })];
    await priceSku(nb.id, { ...cans, saleChannelId: buyers[0].saleChannelId, cents: 4850 });
    await priceSku(nb.id, { ...cans, saleChannelId: dtc, cents: 6125 });
    await priceSku(nb.id, { ...keg, saleChannelId: buyers[0].saleChannelId, cents: 18900 });
    const offered = (saleChannelId: string) => runCommand("list_skus", { saleChannelId }, sales) as Promise<{ id: string; unit_price_cents: number }[]>;
    const create = (buyer: typeof buyers[number], lines: { skuId: string; qty: number }[]) =>
      runCommand("create_order", { kind: "wholesale", customerId: buyer.customerId, shipToId: buyer.shipToId, fromLocationId: loc.id, lines }, sales) as Promise<{ order_id: string }>;

    const quoted = [];
    for (const buyer of buyers) {
      const shown = await offered(buyer.saleChannelId);
      const { order_id: orderId } = await create(buyer, shown.map(sku => ({ skuId: sku.id, qty: 3 })));
      const { data } = await admin.from("order_lines").select("sku_id, unit_price_cents").eq("order_id", orderId).order("sku_id").throwOnError();
      expect(data).toEqual(shown.map(sku => ({ sku_id: sku.id, unit_price_cents: sku.unit_price_cents })).sort((a, b) => a.sku_id < b.sku_id ? -1 : 1));
      // The estimate beside the save buttons is the one the saved draft opens with.
      const draft = await runCommand("get_order", { orderId }, sales) as Omit<OrderSnapshot, "timeZone">;
      expect(toOrderViewProps({ ...draft, timeZone: "UTC" }).summary.total)
        .toEqual({ label: "Items estimate", value: itemsEstimate(shown.map(sku => ({ skuId: sku.id, qty: "3", unitPriceCents: sku.unit_price_cents }))) });
      quoted.push(shown.map(sku => sku.unit_price_cents));
    }
    expect(quoted).toEqual([[4850, 18900], [6125]]);
    await expect(create(buyers[1], [{ skuId: keg.skuId, qty: 1 }])).rejects.toThrow(/Beta keg is not active and priced/);
  });

  // #2875: Edit draft and an added line on the order page show the same price and stock before they save.
  it("matches on Edit draft and on a line added after confirm, and the stock shown leaves out only confirmed beer", async () => {
    const nb = await makeBrewery();
    const sales = await makeStaffCtx(nb.id, "sales");
    const cans = await seedCatalog(nb.id, { product: "Alpha", sku: "Alpha case" });
    const kegs = await seedCatalog(nb.id, { product: "Beta", sku: "Beta keg", format: "Beta keg" });
    const loc = await seedLocation(nb.id);
    const buyer = await seedCustomer(nb.id);
    const price = (sku: typeof cans, cents: number) => priceSku(nb.id, { ...sku, saleChannelId: buyer.saleChannelId, cents });
    await price(cans, 4800); await price(kegs, 3000);
    insertFixture("inventory_movements", { brewery_id: nb.id, sku_id: cans.skuId, location_id: loc.id, bin_id: loc.binId, created_by: sales.userId, qty: 10, type: "opening_balance", occurred_on: "2026-01-01" });
    const available = async () => ((await runCommand("get_atp", { skuId: cans.skuId }, sales)) as { qty: number }[]).map(row => Number(row.qty));
    const order = async () => await runCommand("get_order", { orderId }, sales) as { lines: { id: string; sku_id: string; qty_ordered: number; unit_price_cents: number }[] };
    const expected = async () => Object.fromEntries((await order()).lines.map(line => [line.id, Number(line.qty_ordered)]));
    const saved = async () => Object.fromEntries((await order()).lines.map(line => [line.sku_id, line.unit_price_cents]));

    const { order_id: orderId } = await runCommand("create_order", { kind: "wholesale", customerId: buyer.customerId, shipToId: buyer.shipToId, fromLocationId: loc.id,
      lines: [{ skuId: cans.skuId, qty: 4 }] }, sales) as { order_id: string };
    expect(await available()).toEqual([10]);
    await price(cans, 5100);
    await runCommand("update_draft_order", { orderId, expectedLines: await expected(), lines: [{ skuId: cans.skuId, qty: 6 }] }, sales);
    expect(await saved()).toEqual({ [cans.skuId]: 5100 });
    // A saved draft holds nothing, so Edit draft shows the same stock as New order.
    expect(await available()).toEqual([10]);

    await runCommand("submit_order", { orderId }, sales);
    await runCommand("confirm_order", { orderId, expectedLines: await expected() }, sales);
    expect(await available()).toEqual([4]);
    // A beer the order holds keeps its price and its reservation, even in a save that adds another at today's price.
    await price(cans, 9900); await price(kegs, 3300);
    await runCommand("adjust_order_lines", { orderId, expectedLines: await expected(), reasonCode: "customer_request",
      lines: [{ skuId: cans.skuId, qty: 5 }, { skuId: kegs.skuId, qty: 2 }] }, sales);
    expect(await saved()).toEqual({ [cans.skuId]: 5100, [kegs.skuId]: 3300 });
    expect(await available()).toEqual([5]);
  });

  it("gives no price to a role that cannot read the price grid", async () => {
    for (const role of ["warehouse", "brewer", "taproom"] as const) {
      expect(await runCommand("list_skus", { saleChannelId: wholesale }, await makeStaffCtx(b.id, role))).toEqual([]);
    }
    // Without a channel nobody is sent a price.
    for (const sku of await runCommand("list_skus", {}, ctx) as object[]) expect(sku).not.toHaveProperty("unit_price_cents");
  });
});

// An order carries the channel it was created on, and every later line price
// is resolved from that channel's cells — not from the brewery's Wholesale row.
describe("order lines reprice from orders.sale_channel_id", () => {
  it("a line added by adjust_order_lines takes the order channel's current cell price", async () => {
    const rb = await makeBrewery();
    const rctx = await makeStaffCtx(rb.id, "admin");
    const a = await seedCatalog(rb.id, { product: "Alpha", sku: "Alpha case" });
    const bb = await seedCatalog(rb.id, { product: "Beta", sku: "Beta case" });
    const rgroup = await seedPriceGroup(rb.id, "1", 1);
    await admin.from("brands").update({ price_group_id: rgroup }).in("id", [a.brandId, bb.brandId]);
    const rDtc = await channelId(rb.id, "DTC");
    const rWholesale = await channelId(rb.id, "Wholesale");
    const cell = (channel: string, cents: number) => rctx.db.rpc("set_channel_price", {
      p_brewery: rb.id, p_sale_channel: channel, p_price_group: rgroup, p_format: a.formatId,
      p_unit_price_cents: cents, p_request_id: crypto.randomUUID(),
    });
    await cell(rDtc, 2000);
    await cell(rWholesale, 999);

    const cust = await seedCustomer(rb.id, { name: "DTC Repricer", saleChannelId: rDtc });
    const loc = await seedLocation(rb.id);
    const created = await runCommand("create_order", { kind: "wholesale", customerId: cust.customerId, shipToId: cust.shipToId, fromLocationId: loc.id, lines: [{ skuId: a.skuId, qty: 1 }] }, rctx) as { order_id: string };
    expect((await admin.from("orders").select("sale_channel_id").eq("id", created.order_id).single()).data!.sale_channel_id).toBe(rDtc);
    await rctx.db.rpc("submit_order", { p_order: created.order_id, p_request_id: crypto.randomUUID() });
    const confirmed = await rctx.db.rpc("confirm_order", { p_order: created.order_id, p_request_id: crypto.randomUUID() });
    expect(confirmed.error).toBeNull();

    // Move the DTC cell after the order exists; the adjust must read the new one.
    await cell(rDtc, 2500);
    const adjusted = await rctx.db.rpc("adjust_order_lines", { p_order: created.order_id, p_expected_lines: orderLineBaseline(created.order_id), p_lines: [{ sku_id: a.skuId, qty: 1 }, { sku_id: bb.skuId, qty: 2 }],
    p_reason_code: "customer_request", p_reason: "customer added a brand", p_request_id: crypto.randomUUID(), });
    expect(adjusted.error).toBeNull();
    const lines = await admin.from("order_lines").select("sku_id, unit_price_cents").eq("order_id", created.order_id);
    expect(lines.data!.find((l) => l.sku_id === bb.skuId)!.unit_price_cents).toBe(2500);
  });
});
