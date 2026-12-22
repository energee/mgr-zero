// Document and delivery reads must include lines past PostgREST's max_rows (1000).
import { describe, expect, it } from "vitest";
import { runCommand } from "@/lib/commands/registry";
import { admin, ins, makeBrewery, makeStaffCtx, seedCatalog, seedCustomer, seedLocation, sql } from "./helpers";
import "@/lib/commands/all";

const LINES = 1_001;
const fixtureId = (prefix: string, index: number) =>
  `${prefix}-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;

describe("document line reads past the row cap", () => {
  it("returns every order, invoice, shipment stop and transfer stop line", async () => {
    const brewery = await makeBrewery();
    const ctx = await makeStaffCtx(brewery.id, "admin");
    const catalog = await seedCatalog(brewery.id);
    const location = await seedLocation(brewery.id);
    const customer = await seedCustomer(brewery.id);

    // order_lines is unique per (order, sku), so each line needs its own SKU.
    const brandPrefix = crypto.randomUUID().slice(0, 8);
    const skuPrefix = crypto.randomUUID().slice(0, 8);
    const brands = Array.from({ length: LINES }, (_, index) => ({ id: fixtureId(brandPrefix, index + 1), brewery_id: brewery.id, name: `Line brand ${index}` }));
    expect((await admin.from("brands").insert(brands)).error).toBeNull();
    const skus = brands.map((brand, index) => ({ id: fixtureId(skuPrefix, index + 1), brewery_id: brewery.id, brand_id: brand.id, format_id: catalog.formatId, name: `Line SKU ${index}` }));
    expect((await admin.from("skus").insert(skus)).error).toBeNull();

    const order = await admin.from("orders").insert({
      brewery_id: brewery.id, kind: "wholesale", customer_id: customer.customerId, ship_to_id: customer.shipToId,
      sale_channel_id: customer.saleChannelId, from_location_id: location.id, created_by: ctx.userId, status: "shipped",
    }).select("id").single();
    expect(order.error).toBeNull();
    expect((await admin.from("order_lines").insert(skus.map(sku => ({
      brewery_id: brewery.id, order_id: order.data!.id, sku_id: sku.id, qty_ordered: 1, qty_shipped: 1, unit_price_cents: 100,
    })))).error).toBeNull();

    const invoice = await admin.from("invoices").insert({ brewery_id: brewery.id, customer_id: customer.customerId, kind: "invoice" }).select("id").single();
    expect(invoice.error).toBeNull();
    expect((await admin.from("invoice_lines").insert(skus.map(sku => ({
      brewery_id: brewery.id, invoice_id: invoice.data!.id, sku_id: sku.id, description: "Line", qty: 1, unit_price_cents: 100,
    })))).error).toBeNull();

    // The bulk insert can outrun auto-analyze on a fresh test database.
    sql("analyze public.brands, public.skus, public.order_lines, public.invoice_lines", true);
    const [gotOrder, gotInvoice] = await Promise.all([
      runCommand("get_order", { orderId: order.data!.id }, ctx) as Promise<{ lines: unknown[] }>,
      runCommand("get_invoice", { invoiceId: invoice.data!.id }, ctx) as Promise<{ lines: unknown[] }>,
    ]);
    expect({ orderLines: gotOrder.lines.length, invoiceLines: gotInvoice.lines.length })
      .toEqual({ orderLines: LINES, invoiceLines: LINES });

    const shipment = await ins("shipments", { brewery_id: brewery.id, order_id: order.data!.id, created_by: ctx.userId, invoice_timing: "on_delivery" });
    const destination = await seedLocation(brewery.id, { name: "Storage" });
    const transfer = await ins("stock_transfers", {
      brewery_id: brewery.id, from_location_id: location.id, to_location_id: destination.id, status: "in_transit", created_by: ctx.userId,
    });
    expect((await admin.from("stock_transfer_lines").insert(skus.map(sku => ({
      brewery_id: brewery.id, transfer_id: transfer.id, sku_id: sku.id, qty: 1, qty_picked: 1,
      from_bin_id: location.binId, to_bin_id: destination.binId,
    })))).error).toBeNull();
    const route = await ins("routes", { brewery_id: brewery.id, delivery_date: "2026-12-15", departed_at: "2026-12-15T12:00:00Z" });
    const customerStop = await ins("deliveries", { brewery_id: brewery.id, route_id: route.id, shipment_id: shipment.id, stop_no: 1 });
    const transferStop = await ins("deliveries", { brewery_id: brewery.id, route_id: route.id, stock_transfer_id: transfer.id, stop_no: 2 });
    const detail = await runCommand("get_stock_transfer", { transferId: transfer.id }, ctx) as { lines: { sku_id: string }[] };
    expect(new Set(detail.lines.map(line => line.sku_id))).toEqual(new Set(skus.map(sku => sku.id)));
    for (const stop of [customerStop, transferStop]) {
      const { lines } = await runCommand("get_delivery_stop", { deliveryId: stop.id }, ctx) as { lines: { id: string }[] };
      expect.soft(new Set(lines.map(line => line.id)).size).toBe(LINES);
    }
    // The transfer's lines were inserted in SKU order, and its stop reads them back that way across the page boundary.
    const transferLines = await runCommand("get_delivery_stop", { deliveryId: transferStop.id }, ctx) as { lines: { name: string }[] };
    expect(transferLines.lines.map(line => line.name)).toEqual(skus.map(sku => sku.name));
  }, 30_000);
});
