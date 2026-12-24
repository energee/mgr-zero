import { describe, expect, it } from "vitest";
import { allowFractionalOrders, channelId, insertFixture, makeBrewery, makeStaffCtx, priceSku, seedCatalog, seedCustomer, seedLocation } from "./helpers";
import { runCommand } from "@/lib/commands/registry";
import type { Report } from "@/lib/commands/compliance";
import type { OrderCogs } from "@/lib/commands/orders";
import "@/lib/commands/all";

const period = { jurisdiction: "TTB", periodStart: "2026-01-01", periodEnd: "2026-01-31" };

describe("reporting integrity", () => {
  it.each(["can", "keg"] as const)("does not turn a small %s removal negative when adjustments cross a rounding boundary", async packageType => {
    const brewery = await makeBrewery();
    const ctx = await makeStaffCtx(brewery.id);
    const { skuId } = await seedCatalog(brewery.id, { packageType, bblPerUnit: 0.002 });
    const location = await seedLocation(brewery.id);
    const base = { brewery_id: brewery.id, sku_id: skuId, location_id: location.id, bin_id: location.binId, created_by: ctx.userId };
    insertFixture("inventory_movements", [
      { ...base, type: "opening_balance", qty: 5002, occurred_on: "2025-12-01" },
      { ...base, type: "adjustment", qty: -3, occurred_on: "2026-01-02" },
      { ...base, type: "sample", qty: -1, dest_state: "PA", occurred_on: "2026-01-03" },
    ]);
    const report = await runCommand("generate_compliance_report", period, ctx) as Report;
    expect(report.figures.lines.find(line => line.class === packageType)).toMatchObject({ begin: 10, in: 0, out: 0, end: 10 });
    expect(report.figures.removals).toEqual({});
    expect(report.figures.stateTransactions).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "sample", state: "PA", volumeBbl: 0.002 }),
    ]));
    expect(report.figures.balances).toBe(true);
    const filed = await runCommand("file_compliance_report", period, ctx) as { figures: Report["figures"] };
    expect(filed.figures.removals).toEqual({});
  });

  it("keeps the frozen destination of a return whose shipment predates the books", async () => {
    const brewery = await makeBrewery();
    const ctx = await makeStaffCtx(brewery.id);
    const { skuId } = await seedCatalog(brewery.id, { bblPerUnit: 0.5 });
    const location = await seedLocation(brewery.id);
    const channel = await channelId(brewery.id, "Wholesale");
    const base = { brewery_id: brewery.id, sku_id: skuId, location_id: location.id, bin_id: location.binId, created_by: ctx.userId };
    const saleId = crypto.randomUUID();
    insertFixture("inventory_movements", [
      { ...base, type: "opening_balance", qty: 10, occurred_on: "2025-12-01" },
      { ...base, id: saleId, type: "sale_removal", qty: -4, dest_state: "NY", sale_channel_id: channel, tax_treatment: "taxable", occurred_on: "2025-12-02" },
      { ...base, type: "return_in", qty: 1, source_movement_id: saleId, occurred_on: "2026-01-03" },
    ].map(row => ({ id: crypto.randomUUID(), ...row })));
    await runCommand("set_books_opened_on", { booksOpenedOn: "2026-01-01" }, ctx);
    const report = await runCommand("generate_compliance_report", period, ctx) as Report;
    expect(report.figures.stateTransactions).toEqual([
      expect.objectContaining({ state: "NY", kind: "return_in", originalSourceId: saleId, volumeBbl: -0.5 }),
    ]);
    expect(report.warnings).toEqual([]);
    expect(report.figures.byState).toEqual({});
    expect(report.figures.lines.find(line => line.class === "can")).toMatchObject({ begin: 0, in: 0.5, out: 0, end: 0.5 });
  });

  it.each([{ qty: 0.5, cents: 1001, total: 1002 }, { qty: 1.15, cents: 50, total: 116 }])("rounds shipped revenue per SKU like the invoice ($qty × $cents cents)", async ({ qty, cents, total }) => {
    const brewery = await makeBrewery();
    allowFractionalOrders(brewery.id);
    const ctx = await makeStaffCtx(brewery.id);
    const customer = await seedCustomer(brewery.id);
    const location = await seedLocation(brewery.id);
    const lines = [];
    for (const product of ["First beer", "Second beer"]) {
      const catalog = await seedCatalog(brewery.id, { product, sku: `${product} case`, bblPerUnit: 0.5 });
      await priceSku(brewery.id, { saleChannelId: customer.saleChannelId, brandId: catalog.brandId, formatId: catalog.formatId, cents });
      insertFixture("inventory_movements", { brewery_id: brewery.id, sku_id: catalog.skuId, location_id: location.id, bin_id: location.binId, created_by: ctx.userId, type: "opening_balance", qty: 10 });
      lines.push({ skuId: catalog.skuId, qty });
    }
    const order = await runCommand("create_order", { kind: "wholesale", customerId: customer.customerId, shipToId: customer.shipToId, fromLocationId: location.id, lines }, ctx) as { order_id: string };
    await runCommand("submit_order", { orderId: order.order_id }, ctx);
    await runCommand("confirm_order", { orderId: order.order_id }, ctx);
    const saved = await ctx.db.from("order_lines").select("id").eq("order_id", order.order_id).throwOnError();
    const picks = saved.data!.map(line => ({ lineId: line.id, qty }));
    await runCommand("record_pick", { orderId: order.order_id, picks }, ctx);
    const shipment = await runCommand("ship_order", { orderId: order.order_id, ship: picks.map(line => ({ ...line, sources: [{ binId: location.binId, lotId: null, qty }] })) }, ctx) as { invoice_id: string };
    const invoice = await ctx.db.from("invoice_lines").select("amount_cents").eq("invoice_id", shipment.invoice_id).throwOnError();
    expect(invoice.data!.map(line => line.amount_cents)).toEqual([total / 2, total / 2]);
    const cogs = await runCommand("get_order_cogs", { orderId: order.order_id }, ctx) as OrderCogs;
    expect(cogs.revenue_cents).toBe(total);
  });
});
