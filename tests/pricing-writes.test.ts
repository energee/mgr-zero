import { beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { runCommand, type Ctx, type StaffRole } from "@/lib/commands/registry";
import { admin, asUser, ins, makeBrewery, makeCustomerUser, makeStaffCtx, orderLineBaseline, seedCatalog, seedCustomer, seedLocation, seedPriceGroup } from "./helpers";
import { rawDatabase } from "./raw-database";
import { BRAND_COLUMNS, CUSTOMER_COLUMNS, savedColumns } from "@/lib/mgr/saved-columns";
import "@/lib/commands/all";

let breweryId: string, groupId: string, formatId: string, saleChannelId: string;
let owner: Ctx, pricing: Ctx, sales: Ctx;

beforeAll(async () => {
  breweryId = (await makeBrewery()).id;
  owner = await makeStaffCtx(breweryId, "admin");
  pricing = await makeStaffCtx(breweryId, "pricing_manager");
  sales = await makeStaffCtx(breweryId, "sales");
  groupId = await seedPriceGroup(breweryId, "Standard", 1);
  formatId = (await seedCatalog(breweryId, { priceGroupId: groupId })).formatId;
  saleChannelId = (await seedCustomer(breweryId)).saleChannelId;
});

async function pricingRpc(ctx: Ctx, command: string, args: Record<string, unknown>) {
  return rawDatabase(ctx.db).rpc(command, { p_brewery: breweryId, p_request_id: crypto.randomUUID(), ...args });
}

const cell = () => ({ p_sale_channel: saleChannelId, p_price_group: groupId, p_format: formatId });

describe("pricing writes authorize at the database boundary", () => {
  const deniedRoles: StaffRole[][] = [["sales"], ["warehouse"], ["brewer"], ["taproom"], ["sales", "warehouse"]];
  it.each(deniedRoles.map(roles => ({ roles })))("refuses every pricing mutation for $roles", async ({ roles }) => {
    const ctx = await makeStaffCtx(breweryId, roles);
    const attempts = [
      ["upsert_price_group", { p_id: null, p_name: "Unauthorized", p_position: 99, p_cost_ceiling_cents: null }],
      ["upsert_price_group", { p_id: groupId, p_name: "Renamed", p_position: 1, p_cost_ceiling_cents: 1 }],
      ["delete_price_group", { p_id: groupId }],
      ["set_channel_price", { ...cell(), p_unit_price_cents: 1 }],
      ["clear_channel_price", cell()],
      ["set_price_group_barcode", { p_price_group: groupId, p_format: formatId, p_upc: "850051366040" }],
      ["set_price_group_barcode", { p_price_group: groupId, p_format: formatId, p_upc: null }],
    ] as const;
    for (const [command, args] of attempts) {
      const result = await pricingRpc(ctx, command, args);
      expect(result.error, command).toMatchObject({ code: "42501" });
    }
  });

  const allowedRoles: StaffRole[][] = [["admin"], ["pricing_manager"], ["sales", "pricing_manager"], ["warehouse", "pricing_manager"]];
  it.each(allowedRoles.map(roles => ({ roles })))("allows the complete pricing lifecycle for $roles", async ({ roles }) => {
    const ctx = await makeStaffCtx(breweryId, roles);
    const created = await pricingRpc(ctx, "upsert_price_group", {
      p_id: null, p_name: crypto.randomUUID(), p_position: 10, p_cost_ceiling_cents: 500,
    });
    expect(created.error).toBeNull();
    const { id } = z.object({ id: z.string().uuid() }).parse(created.data);
    const renamed = await pricingRpc(ctx, "upsert_price_group", {
      p_id: id, p_name: crypto.randomUUID(), p_position: 10, p_cost_ceiling_cents: 700,
    });
    expect(renamed.error).toBeNull();
    expect(renamed.data).toMatchObject({ id, cost_ceiling_cents: 700 });
    const key = { p_sale_channel: saleChannelId, p_price_group: id, p_format: formatId };
    const set = await pricingRpc(ctx, "set_channel_price", { ...key, p_unit_price_cents: 1200 });
    expect(set.error).toBeNull();
    expect(set.data).toMatchObject({ unit_price_cents: 1200 });
    const replace = await pricingRpc(ctx, "set_channel_price", { ...key, p_unit_price_cents: 1300 });
    expect(replace.error).toBeNull();
    expect(replace.data).toMatchObject({ unit_price_cents: 1300 });
    const barcode = await pricingRpc(ctx, "set_price_group_barcode", { p_price_group: id, p_format: formatId, p_upc: "00810123450127" });
    expect(barcode.error).toBeNull();
    expect(barcode.data).toMatchObject({ upc: "00810123450127" });
    const clearedBarcode = await pricingRpc(ctx, "set_price_group_barcode", { p_price_group: id, p_format: formatId, p_upc: null });
    expect(clearedBarcode.error).toBeNull();
    expect(clearedBarcode.data).toEqual({ cleared: true });
    const cleared = await pricingRpc(ctx, "clear_channel_price", key);
    expect(cleared.error).toBeNull();
    expect(cleared.data).toEqual({ cleared: true });
    // Group deletion is also a barcode write through its ON DELETE CASCADE.
    expect((await pricingRpc(ctx, "set_price_group_barcode", { p_price_group: id, p_format: formatId, p_upc: "850051366040" })).error).toBeNull();
    expect((await pricingRpc(ctx, "delete_price_group", { p_id: id })).error).toBeNull();
    const remaining = await admin.from("price_group_barcodes").select("upc").eq("price_group_id", id);
    expect(remaining.error).toBeNull();
    expect(remaining.data).toEqual([]);
  });

  it("keeps pricing-manager writes tenant-bound and CSV imports admin-only", async () => {
    const foreign = await makeStaffCtx((await makeBrewery()).id, "pricing_manager");
    expect((await pricingRpc(foreign, "set_channel_price", { ...cell(), p_unit_price_cents: 100 })).error).toMatchObject({ code: "42501" });
    const imported = await pricingRpc(pricing, "begin_csv_import", { p_kind: "channel_prices", p_rows: [] });
    expect(imported.error).toMatchObject({ code: "42501" });
    for (const table of ["channel_prices", "price_groups", "price_group_barcodes"]) {
      const deleted = await rawDatabase(pricing.db).from(table).delete().eq("brewery_id", breweryId);
      expect(deleted.error).toMatchObject({ code: "42501" });
    }
  });

  it("does not let Sales erase prices by deleting a priced pour or its group", async () => {
    const pour = await runCommand("upsert_format", { name: "Glass", basis: "poured", priceGroupId: groupId, ounces: 16 }, owner) as { id: string };
    expect((await pricingRpc(pricing, "set_channel_price", { ...cell(), p_format: pour.id, p_unit_price_cents: 650 })).error).toBeNull();
    const deleted = await pricingRpc(sales, "delete_format", { p_id: pour.id });
    expect(deleted.error).not.toBeNull();
    const stored = await admin.from("channel_prices").select("unit_price_cents").eq("format_id", pour.id).single();
    expect(stored.error).toBeNull();
    expect(stored.data).toEqual({ unit_price_cents: 650 });
  });
});

// A save that says what it read (`expected`) keeps the same authority: the values match, the role still may not price.
it("refuses Sales a new customer, a changed sale channel and a changed price group when expected is sent", async () => {
  const { customerId } = await seedCustomer(breweryId, { name: "Priced by others" });
  const { brandId } = await seedCatalog(breweryId, { product: "Priced by others", priceGroupId: groupId });
  const channel = await ins("sale_channels", { brewery_id: breweryId, name: "Cheaper channel" });
  const group = await seedPriceGroup(breweryId, "Cheaper group", 50);
  const customer = async () => savedColumns((await admin.from("customers").select("*").eq("id", customerId).single().throwOnError()).data!, CUSTOMER_COLUMNS);
  const brand = async () => savedColumns((await admin.from("brands").select("*").eq("id", brandId).single().throwOnError()).data!, BRAND_COLUMNS);
  const [customerBefore, brandBefore] = [await customer(), await brand()];
  const saveCustomer = (args: object) => pricingRpc(sales, "upsert_customer", { p_id: customerId, p_name: customerBefore.name, p_type: customerBefore.type, p_state: customerBefore.state,
    p_sale_channel: customerBefore.sale_channel_id, p_license_no: "LQ-7", p_payment_terms: "net30", p_tax_treatment: null, p_expected: customerBefore, ...args });
  const saveBrand = (args: object) => pricingRpc(sales, "upsert_brand", { p_id: brandId, p_name: brandBefore.name, p_style: null, p_abv: null, p_description: "Crisp", p_category: null,
    p_price_group: null, p_hops: null, p_keep_price_group: true, p_expected: brandBefore, ...args });

  const refusals = {
    newCustomer: (await saveCustomer({ p_id: null, p_name: "Created by Sales" })).error?.code,
    saleChannel: (await saveCustomer({ p_sale_channel: channel.id })).error?.code,
    priceGroup: (await saveBrand({ p_price_group: group, p_keep_price_group: false })).error?.code,
    clearedPriceGroup: (await saveBrand({ p_keep_price_group: false })).error?.code,
  };
  expect(refusals).toEqual({ newCustomer: "42501", saleChannel: "42501", priceGroup: "42501", clearedPriceGroup: "42501" });
  expect([await customer(), await brand()]).toEqual([customerBefore, brandBefore]);
  expect((await admin.from("customers").select("id").eq("brewery_id", breweryId).eq("name", "Created by Sales").throwOnError()).data).toEqual([]);

  // The account and catalog fields Sales does own still save, with the pricing left as it was.
  expect((await saveCustomer({})).error).toBeNull();
  expect((await saveBrand({})).error).toBeNull();
  expect(await customer()).toEqual({ ...customerBefore, license_no: "LQ-7" });
  expect(await brand()).toEqual({ ...brandBefore, description: "Crisp" });
});

it("Sales still creates, submits and confirms its own order, and adjusts a portal-submitted order without pricing writes", async () => {
  const catalog = await seedCatalog(breweryId, { product: "Sales regression", priceGroupId: groupId });
  const customer = await seedCustomer(breweryId, { name: "Sales regression buyer" });
  const warehouse = await seedLocation(breweryId);
  expect((await pricingRpc(pricing, "set_channel_price", { ...cell(), p_format: catalog.formatId, p_unit_price_cents: 2400 })).error).toBeNull();
  await ins("inventory_movements", { brewery_id: breweryId, sku_id: catalog.skuId, location_id: warehouse.id, bin_id: warehouse.binId, qty: 100, type: "opening_balance", created_by: owner.userId });
  const created = await runCommand("create_order", {
    kind: "wholesale", customerId: customer.customerId, shipToId: customer.shipToId, fromLocationId: warehouse.id,
    lines: [{ skuId: catalog.skuId, qty: 2 }],
  }, sales) as { order_id: string };
  await runCommand("submit_order", { orderId: created.order_id }, sales);
  await runCommand("confirm_order", { orderId: created.order_id }, sales);
  const own = await admin.from("orders").select("status, created_by").eq("id", created.order_id).single();
  expect(own.error).toBeNull();
  expect(own.data).toEqual({ status: "confirmed", created_by: sales.userId });

  await runCommand("set_portal_fulfillment_source", { locationId: warehouse.id }, owner);
  const user = await makeCustomerUser(customer.customerId);
  const buyer: Ctx = { db: await asUser(user.email), userId: user.id, breweryId, roles: ["customer"], customerId: customer.customerId };
  const quote = await runCommand("portal_quote_order", { shipToId: customer.shipToId, lines: [{ skuId: catalog.skuId, qty: 3 }] }, buyer) as { quoteId: string };
  const submitted = await runCommand("portal_submit_quote", { quoteId: quote.quoteId }, buyer) as { order_id: string };
  const portalOrder = await admin.from("orders").select("status, created_by").eq("id", submitted.order_id).single();
  expect(portalOrder.error).toBeNull();
  expect(portalOrder.data).toEqual({ status: "submitted", created_by: buyer.userId });
  await runCommand("adjust_order_lines", {
    orderId: submitted.order_id, expectedLines: orderLineBaseline(submitted.order_id), reason: "Buyer reduced quantity",
    lines: [{ skuId: catalog.skuId, qty: 1 }],
  }, sales);
  const adjusted = await admin.from("order_lines").select("qty_ordered, unit_price_cents").eq("order_id", submitted.order_id).single();
  expect(adjusted.error).toBeNull();
  expect(Number(adjusted.data!.qty_ordered)).toBe(1);
  expect(adjusted.data!.unit_price_cents).toBe(2400);
  expect((await pricingRpc(sales, "set_channel_price", { ...cell(), p_format: catalog.formatId, p_unit_price_cents: 1 })).error).toMatchObject({ code: "42501" });
  const unchanged = await admin.from("channel_prices").select("unit_price_cents").eq("price_group_id", groupId).eq("format_id", catalog.formatId).eq("sale_channel_id", saleChannelId).single();
  expect(unchanged.error).toBeNull();
  expect(unchanged.data).toEqual({ unit_price_cents: 2400 });
});
