// #414: a credit memo refunds returned kegs' deposits. Crediting a keg_deposit
// invoice line writes a keg_deposit_refund line (negative whole kegs, the
// deposit's pool and size, the deposit's frozen price), which reduces
// keg_deposit_balances. Beer lines keep their return_in path.
import { beforeEach, describe, expect, it } from "vitest";
import { runCommand } from "@/lib/commands/registry";
import type { ReturnSource } from "@/lib/commands/orders";
import type { Json } from "@/lib/supabase/database.generated";
import "@/lib/commands/all";
import { docNo } from "@/lib/mgr/doc-no";
import { admin, allowFractionalOrders, asUser, ins, makeBrewery, makeCustomerUser, makeStaffCtx, priceSku, seedCatalog, seedCustomer, seedLocation } from "./helpers";

describe("remaining invoice return sources (#2811)", () => {
  it("omits a fully returned lot and keeps the other lot's original shipped quantity", async () => {
    const f = await shipReturnLots();
    const sales = await makeStaffCtx(f.ctx.breweryId, "sales");
    const initial = await runCommand("get_invoice_return_sources", { invoiceId: f.invoiceId }, sales) as ReturnSource[];
    expect(initial).toEqual(expect.arrayContaining(f.sources.map(source => expect.objectContaining({ id: source.id, qty: -2, qty_returnable: 2 }))));
    await runCommand("return_shipment", {
      invoiceId: f.invoiceId, locationId: f.location.id, reason: "unsold",
      lines: [{ invoiceLineId: f.invoiceLineId, qty: 2, sources: [{ movementId: f.sources[0].id, binId: f.location.binId, qty: 2 }] }],
    }, sales);
    expect(await runCommand("get_invoice_return_sources", { invoiceId: f.invoiceId }, sales)).toEqual([
      expect.objectContaining({ id: f.sources[1].id, qty: -2, qty_returnable: 2 }),
    ]);
  });

  it.each(["unsold", "damaged"] as const)("subtracts repeated hundredths returns once, including %s beer", async reason => {
    const f = await shipReturnLots();
    for (const qty of [0.1, 0.2]) {
      await runCommand("return_shipment", {
        invoiceId: f.invoiceId, locationId: f.location.id, reason,
        lines: [{ invoiceLineId: f.invoiceLineId, qty, sources: [{ movementId: f.sources[0].id, binId: f.location.binId, qty }] }],
      }, f.ctx);
    }
    expect(await runCommand("get_invoice_return_sources", { invoiceId: f.invoiceId }, f.ctx)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: f.sources[0].id, qty: -2, qty_returnable: 1.7 }),
      expect.objectContaining({ id: f.sources[1].id, qty: -2, qty_returnable: 2 }),
    ]));
  });

  it("uses stock-only refused check-ins when reading a delivery's remaining sources", async () => {
    const f = await shipReturnLots("on_delivery");
    const warehouse = await makeStaffCtx(f.ctx.breweryId, "warehouse");
    const { routeId } = await runCommand("save_route", {
      deliveryDate: "2026-12-30", stops: [{ shipmentId: f.shipmentId, stopNo: 1 }],
    }, f.ctx) as { routeId: string };
    await runCommand("depart_route", { routeId }, f.ctx);
    const delivery = (await admin.from("deliveries").select("id").eq("route_id", routeId).single().throwOnError()).data!;
    await runCommand("confirm_delivery", {
      deliveryId: delivery.id, refused: [{ orderLineId: f.orderLineId, qty: 4 }], reason: "customer_refused",
    }, f.ctx);
    await runCommand("check_in_refused_return", {
      deliveryId: delivery.id, locationId: f.location.id,
      lines: [{ orderLineId: f.orderLineId, sources: [{ movementId: f.sources[0].id, binId: f.location.binId, qty: 2, damaged: true }] }],
    }, warehouse);
    expect(await runCommand("get_invoice_return_sources", { deliveryId: delivery.id }, warehouse)).toEqual([
      expect.objectContaining({ id: f.sources[1].id, qty: -2, qty_returnable: 2 }),
    ]);
    await runCommand("check_in_refused_return", {
      deliveryId: delivery.id, locationId: f.location.id,
      lines: [{ orderLineId: f.orderLineId, sources: [{ movementId: f.sources[1].id, binId: f.location.binId, qty: 0.3, damaged: false }] }],
    }, warehouse);
    expect(await runCommand("get_invoice_return_sources", { deliveryId: delivery.id }, warehouse)).toEqual([
      expect.objectContaining({ id: f.sources[1].id, qty: -2, qty_returnable: 1.7 }),
    ]);
  });
});

async function shipReturnLots(invoiceTiming: "now" | "on_delivery" = "now") {
  const brewery = await makeBrewery();
  allowFractionalOrders(brewery.id);
  const ctx = await makeStaffCtx(brewery.id);
  const location = await seedLocation(brewery.id);
  const catalog = await seedCatalog(brewery.id);
  const customer = await seedCustomer(brewery.id);
  await priceSku(brewery.id, { saleChannelId: customer.saleChannelId, brandId: catalog.brandId, formatId: catalog.formatId, cents: 6000 });
  const lots = [];
  for (const code of ["RETURN-A", "RETURN-B"]) {
    const run = await ins("packaging_runs", { brewery_id: brewery.id, brand_id: catalog.brandId, planned_on: "2026-12-29", created_by: ctx.userId });
    const lot = await ins("lots", { brewery_id: brewery.id, packaging_run_id: run.id, brand_id: catalog.brandId, code, packaged_on: "2026-12-29" });
    await ins("inventory_movements", { brewery_id: brewery.id, sku_id: catalog.skuId, location_id: location.id, bin_id: location.binId, lot_id: lot.id, qty: 2, type: "opening_balance", created_by: ctx.userId });
    lots.push(lot.id);
  }
  const { order_id: orderId } = await runCommand("create_order", {
    kind: "wholesale", customerId: customer.customerId, shipToId: customer.shipToId, fromLocationId: location.id,
    lines: [{ skuId: catalog.skuId, qty: 4 }],
  }, ctx) as { order_id: string };
  await runCommand("submit_order", { orderId }, ctx);
  await runCommand("confirm_order", { orderId }, ctx);
  const orderLine = (await admin.from("order_lines").select("id").eq("order_id", orderId).single().throwOnError()).data!;
  await runCommand("record_pick", { orderId, picks: [{ lineId: orderLine.id, qty: 4 }] }, ctx);
  const shipped = await runCommand("ship_order", {
    orderId, invoiceTiming, ship: [{ lineId: orderLine.id, qty: 4, sources: lots.map(lotId => ({ binId: location.binId, lotId, qty: 2 })) }],
  }, ctx) as { invoice_id: string | null };
  const shipment = (await admin.from("shipments").select("id").eq("order_id", orderId).single().throwOnError()).data!;
  const sources = (await admin.from("inventory_movements").select("id,lot_id").eq("ref", orderId).eq("type", "sale_removal").throwOnError()).data!;
  const invoiceLine = shipped.invoice_id
    ? (await admin.from("invoice_lines").select("id").eq("invoice_id", shipped.invoice_id).single().throwOnError()).data
    : null;
  return { ctx, location, invoiceId: shipped.invoice_id, invoiceLineId: invoiceLine?.id, shipmentId: shipment.id, orderLineId: orderLine.id,
    sources: lots.map(lot => sources.find(source => source.lot_id === lot)!) };
}

describe("keg deposit refund credit memo", () => {
  let f: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => { f = await setup(); });

  it.each([true, false])("#2813 rejects a fractional keg with pool=%s without credit or stock", async pooled => {
    if (!pooled) expect((await admin.from("skus").update({ keg_pool_id: null, container_source: "one_way_material" }).eq("id", f.keg.skuId)).error).toBeNull();
    const invoiceId = await shipTwoKegs(f);
    const line = (await admin.from("invoice_lines").select("id").eq("invoice_id", invoiceId).eq("kind", "sku").single().throwOnError()).data!;
    await expect(runCommand("return_shipment", {
      invoiceId, locationId: f.source.id, reason: "unsold", lines: [{ invoiceLineId: line.id, qty: 0.5 }],
    }, f.adminCtx)).rejects.toThrow("return kegs in whole kegs");
    expect((await admin.from("invoice_lines").select("id").eq("credited_invoice_line_id", line.id).throwOnError()).data).toEqual([]);
    expect((await f.adminCtx.db.from("on_hand").select("qty").eq("sku_id", f.keg.skuId).throwOnError()).data?.map(row => Number(row.qty))).toEqual([18]);
  });

  it.each([
    { packageType: "keg", shipped: 1.5, returned: 1.5, earlier: 0 },
    { packageType: "keg", shipped: 2, returned: 0.5, earlier: 0.5 },
    { packageType: "can", shipped: 2, returned: 0.5, earlier: 0 },
  ] as const)("#2813 returns $returned of a legacy $shipped $packageType shipment after $earlier returned", async ({ packageType, shipped, returned, earlier }) => {
    // Synthetic pre-whole-keg ledger: no shell snapshot was recorded historically.
    const catalog = await seedCatalog(f.brewery.id, { sku: "Legacy return", packageType, format: packageType === "can" ? "Case of cans" : "Legacy keg" });
    const order = await ins("orders", { brewery_id: f.brewery.id, customer_id: f.customer.customerId, ship_to_id: f.customer.shipToId, sale_channel_id: f.customer.saleChannelId, from_location_id: f.source.id, status: "shipped", created_by: f.adminCtx.userId });
    const shipment = await ins("shipments", { brewery_id: f.brewery.id, order_id: order.id, created_by: f.adminCtx.userId });
    const invoice = await ins("invoices", { brewery_id: f.brewery.id, customer_id: f.customer.customerId, shipment_id: shipment.id, kind: "invoice", qbo_sync_status: "pending" });
    const line = await ins("invoice_lines", { brewery_id: f.brewery.id, invoice_id: invoice.id, kind: "sku", sku_id: catalog.skuId, qty: shipped, unit_price_cents: 3600, description: "Legacy return" });
    const original = await ins("inventory_movements", { brewery_id: f.brewery.id, sku_id: catalog.skuId, location_id: f.source.id, bin_id: f.source.binId, qty: -shipped, type: "sale_removal", ref: order.id, sale_channel_id: f.customer.saleChannelId, tax_treatment: "taxable", dest_state: "PA", created_by: f.adminCtx.userId });
    if (earlier) await ins("inventory_movements", { brewery_id: f.brewery.id, sku_id: catalog.skuId, location_id: f.source.id, bin_id: f.source.binId, qty: earlier, type: "return_in", source_movement_id: original.id, created_by: f.adminCtx.userId });
    const memo = await runCommand("return_shipment", {
      invoiceId: invoice.id, locationId: f.source.id, reason: "unsold",
      lines: [{ invoiceLineId: line.id, qty: returned, sources: [{ movementId: original.id, binId: f.source.binId, qty: returned }] }],
    }, f.adminCtx) as { credit_memo_id: string };
    expect((await admin.from("inventory_movements").select("qty,source_movement_id").eq("ref", memo.credit_memo_id).eq("type", "return_in").throwOnError()).data)
      .toEqual([{ qty: returned, source_movement_id: original.id }]);
    expect((await admin.from("invoice_lines").select("qty,unit_price_cents").eq("invoice_id", memo.credit_memo_id).throwOnError()).data)
      .toEqual([{ qty: -returned, unit_price_cents: 3600 }]);
    if (earlier) {
      // Once the two half returns leave one keg, later returns must be whole again.
      await expect(runCommand("return_shipment", {
        invoiceId: invoice.id, locationId: f.source.id, reason: "unsold",
        lines: [{ invoiceLineId: line.id, qty: 0.5, sources: [{ movementId: original.id, binId: f.source.binId, qty: 0.5 }] }],
      }, f.adminCtx)).rejects.toThrow("return kegs in whole kegs");
    }
  });

  it.each(["return_shipment", "create_credit_memo"] as const)("#2968 validates shipmentless keg beer through %s", async command => {
    const invoice = await ins("invoices", { brewery_id: f.brewery.id, customer_id: f.customer.customerId, kind: "invoice", qbo_sync_status: "pending" });
    const line = await ins("invoice_lines", { brewery_id: f.brewery.id, invoice_id: invoice.id, kind: "sku", sku_id: f.keg.skuId, qty: 2, unit_price_cents: 3600, description: "Older keg invoice" });
    const input = { invoiceId: invoice.id, locationId: f.source.id, reason: "unsold", lines: [{ invoiceLineId: line.id, qty: 0.5 }] };
    await expect(runCommand(command, input, f.adminCtx)).rejects.toThrow("return kegs in whole kegs");
    expect((await admin.from("invoice_lines").select("id").eq("credited_invoice_line_id", line.id).throwOnError()).data).toEqual([]);
    await runCommand(command, { ...input, lines: [{ invoiceLineId: line.id, qty: 1 }] }, f.adminCtx);
    expect((await admin.from("invoice_lines").select("qty").eq("credited_invoice_line_id", line.id).throwOnError()).data).toEqual([{ qty: -1 }]);
  });

  it.each([
    { packageType: "keg", qty: 1.5, returning: 1.5 },
    { packageType: "keg", qty: 1.5, returning: 0.5 },
    { packageType: "can", qty: 2, returning: 0.5 },
  ] as const)("#2968 preserves shipmentless $packageType fractions: $returning of $qty", async ({ packageType, qty, returning }) => {
    const catalog = await seedCatalog(f.brewery.id, { product: "Older invoice beer", packageType });
    const invoice = await ins("invoices", { brewery_id: f.brewery.id, customer_id: f.customer.customerId, kind: "invoice", qbo_sync_status: "pending" });
    const line = await ins("invoice_lines", { brewery_id: f.brewery.id, invoice_id: invoice.id, kind: "sku", sku_id: catalog.skuId, qty, unit_price_cents: 3600, description: "Older invoice" });
    await runCommand("return_shipment", { invoiceId: invoice.id, locationId: f.source.id, reason: "unsold", lines: [{ invoiceLineId: line.id, qty: returning }] }, f.adminCtx);
    expect((await admin.from("invoice_lines").select("qty").eq("credited_invoice_line_id", line.id).throwOnError()).data).toEqual([{ qty: -returning }]);
    if (returning === 0.5 && packageType === "keg") {
      await expect(runCommand("return_shipment", { invoiceId: invoice.id, locationId: f.source.id, reason: "unsold", lines: [{ invoiceLineId: line.id, qty: 0.5 }] }, f.adminCtx)).rejects.toThrow("return kegs in whole kegs");
    }
  });

  it("#2968 reports each source remainder and refuses two fractional returns from whole keg sources", async () => {
    const catalog = await seedCatalog(f.brewery.id, { product: "Split return beer", packageType: "keg" });
    const order = await ins("orders", { brewery_id: f.brewery.id, customer_id: f.customer.customerId, ship_to_id: f.customer.shipToId, sale_channel_id: f.customer.saleChannelId, from_location_id: f.source.id, status: "shipped", created_by: f.adminCtx.userId });
    const shipment = await ins("shipments", { brewery_id: f.brewery.id, order_id: order.id, created_by: f.adminCtx.userId });
    const invoice = await ins("invoices", { brewery_id: f.brewery.id, customer_id: f.customer.customerId, shipment_id: shipment.id, kind: "invoice", qbo_sync_status: "pending" });
    const line = await ins("invoice_lines", { brewery_id: f.brewery.id, invoice_id: invoice.id, kind: "sku", sku_id: catalog.skuId, qty: 2, unit_price_cents: 3600, description: "Split keg" });
    const originals: { id: string }[] = [];
    for (let index = 0; index < 2; index++) originals.push(await ins("inventory_movements", { brewery_id: f.brewery.id, sku_id: catalog.skuId, location_id: f.source.id, bin_id: f.source.binId, qty: -1, type: "sale_removal", ref: order.id, sale_channel_id: f.customer.saleChannelId, tax_treatment: "taxable", dest_state: "PA", created_by: f.adminCtx.userId }));
    const input = { invoiceId: invoice.id, locationId: f.source.id, reason: "unsold", lines: [{ invoiceLineId: line.id, qty: 1, sources: originals.map(source => ({ movementId: source.id, binId: f.source.binId, qty: 0.5 })) }] };
    await expect(runCommand("return_shipment", input, f.adminCtx)).rejects.toThrow("return kegs in whole kegs");
    // A historical half return changes only this source's precision, not its neighbour's.
    await ins("inventory_movements", { brewery_id: f.brewery.id, sku_id: catalog.skuId, location_id: f.source.id, bin_id: f.source.binId, qty: 0.5, type: "return_in", source_movement_id: originals[0].id, created_by: f.adminCtx.userId });
    const sources = await runCommand("get_invoice_return_sources", { invoiceId: invoice.id }, f.adminCtx) as { id: string; qty_returnable: number }[];
    expect(sources.find(source => source.id === originals[0].id)?.qty_returnable).toBe(0.5);
    expect(sources.find(source => source.id === originals[1].id)?.qty_returnable).toBe(1);
    await runCommand("return_shipment", { ...input, lines: [{ invoiceLineId: line.id, qty: 0.5, sources: [{ movementId: originals[0].id, binId: f.source.binId, qty: 0.5 }] }] }, f.adminCtx);
    const after = await runCommand("get_invoice_return_sources", { invoiceId: invoice.id }, f.adminCtx) as { id: string; qty_returnable: number }[];
    expect(after).toEqual([expect.objectContaining({ id: originals[1].id, qty_returnable: 1 })]);
  });

  it("#815 records shipped shells even when the source has no recorded shell balance", async () => {
    const invoiceId = await shipTwoKegs(f);
    const invoice = await admin.from("invoices").select("shipment_id").eq("id", invoiceId).single();
    expect(invoice.error).toBeNull();
    const sku = await admin.from("skus").select("keg_pool_id").eq("id", f.keg.skuId).single();
    expect(sku.error).toBeNull();
    const events = await admin.from("keg_events").select("reason,qty,pool_id,keg_size,customer_id,shipment_id,location_id,bin_id")
      .eq("shipment_id", invoice.data!.shipment_id!);
    expect(events.error).toBeNull();
    expect(events.data).toEqual([{
      reason: "shipped", qty: 2, pool_id: sku.data!.keg_pool_id, keg_size: "half_bbl",
      customer_id: f.customer.customerId, shipment_id: invoice.data!.shipment_id,
      location_id: f.source.id, bin_id: f.source.binId,
    }]);
    const customerBalance = await admin.from("keg_customer_balances").select("qty").eq("customer_id", f.customer.customerId);
    expect(customerBalance.error).toBeNull();
    expect(customerBalance.data?.map(row => Number(row.qty))).toEqual([2]);
    const binBalance = await f.adminCtx.db.from("keg_bin_on_hand").select("qty").eq("bin_id", f.source.binId).eq("pool_id", sku.data!.keg_pool_id!);
    expect(binBalance.error).toBeNull();
    expect(binBalance.data?.map(row => Number(row.qty))).toEqual([-2]);
    const shipment = await admin.from("shipments").select("order_id").eq("id", invoice.data!.shipment_id!).single();
    expect(shipment.error).toBeNull();
    const event = await admin.from("order_events").select("payload").eq("order_id", shipment.data!.order_id!).eq("event", "shipped").single();
    expect(event.error).toBeNull();
    expect(event.data!.payload).toMatchObject({ warnings: [{ pool: "Returnable fleet", keg_size: "half_bbl", location: "Deposit warehouse", short: 2 }] });
  });

  it("#815 records the shell returned with a full keg of beer, not a deposit-only refund", async () => {
    const invoiceId = await shipTwoKegs(f);
    const line = await admin.from("invoice_lines").select("id").eq("invoice_id", invoiceId).eq("kind", "sku").single();
    expect(line.error).toBeNull();
    await runCommand("return_shipment", { invoiceId, locationId: f.source.id, reason: "unsold", lines: [{ invoiceLineId: line.data!.id, qty: 1 }] }, f.adminCtx);
    const invoice = await admin.from("invoices").select("shipment_id").eq("id", invoiceId).single();
    expect(invoice.error).toBeNull();
    const events = await admin.from("keg_events").select("reason,qty,bin_id").eq("shipment_id", invoice.data!.shipment_id!).order("reason");
    expect(events.error).toBeNull();
    expect(events.data).toHaveLength(2);
    expect(events.data).toEqual(expect.arrayContaining([{ reason: "returned", qty: 1, bin_id: f.source.binId }, { reason: "shipped", qty: 2, bin_id: f.source.binId }]));
  });

  it.each(["returned", "lost"] as const)("#2749 caps a full-beer shell return after one keg was already %s", async reason => {
    await recordShells(f, 2, "acquired");
    const invoiceId = await shipTwoKegs(f);
    await recordShells(f, 1, reason);
    const line = (await admin.from("invoice_lines").select("id").eq("invoice_id", invoiceId).eq("kind", "sku").single().throwOnError()).data!;
    const sales = await makeStaffCtx(f.brewery.id, "sales");

    const result = await runCommand("return_shipment", {
      invoiceId, locationId: f.source.id, reason: "unsold", lines: [{ invoiceLineId: line.id, qty: 2 }],
    }, sales) as { credit_memo_id: string };

    await expectShellHoldings(f, 0, reason === "returned" ? 2 : 1);
    expect((await admin.from("invoice_lines").select("kind,qty,unit_price_cents,amount_cents")
      .eq("invoice_id", result.credit_memo_id).throwOnError()).data)
      .toEqual([{ kind: "sku", qty: -2, unit_price_cents: 3600, amount_cents: -7200 }]);
    expect((await admin.from("inventory_movements").select("qty,type").eq("ref", result.credit_memo_id).throwOnError()).data)
      .toEqual([{ qty: 2, type: "return_in" }]);
    expect(await balance(f)).toEqual({ kegs: 2, cents: 5000 });

    if (reason === "lost") {
      const deposit = (await admin.from("invoice_lines").select("id").eq("invoice_id", invoiceId).eq("kind", "keg_deposit").single().throwOnError()).data!;
      await runCommand("return_shipment", { invoiceId, lines: [{ invoiceLineId: deposit.id, qty: 2 }] }, sales);
      const warehouse = await makeStaffCtx(f.brewery.id, "warehouse");
      await expect(runCommand("record_keg_event", {
        poolId: f.poolId, kegSize: "half_bbl", qty: 1, reason: "returned",
        locationId: f.source.id, binId: f.source.binId, customerId: f.customer.customerId,
      }, warehouse)).rejects.toThrow(/customer holds 0/);
      await runCommand("record_keg_event", {
        poolId: f.poolId, kegSize: "half_bbl", qty: 1, reason: "found",
        locationId: f.source.id, binId: f.source.binId, note: "Recovered shell previously recorded Lost",
      }, warehouse);

      await expectShellHoldings(f, 0, 2);
      expect((await admin.from("keg_events").select("qty").eq("customer_id", f.customer.customerId).eq("reason", "lost").throwOnError()).data)
        .toEqual([{ qty: 1 }]);
      expect(await balance(f)).toEqual({ kegs: 0, cents: 0 });
      expect(await runCommand("get_customer_keg_balance", { customerId: f.customer.customerId }, warehouse))
        .toMatchObject({ rows: [{ kegs_out: 0, kegs_on_deposit: 0, mismatch: true }] });
      expect((await admin.from("inventory_movements").select("qty,type").eq("ref", result.credit_memo_id).throwOnError()).data)
        .toEqual([{ qty: 2, type: "return_in" }]);
    }
  });

  it("#2749 still credits beer and refunds deposits when both shells were already returned", async () => {
    await recordShells(f, 2, "acquired");
    const invoiceId = await shipTwoKegs(f);
    await recordShells(f, 2, "returned");
    const lines = (await admin.from("invoice_lines").select("id").eq("invoice_id", invoiceId).throwOnError()).data!;
    const eventsBefore = (await admin.from("keg_events").select("id").eq("brewery_id", f.brewery.id).order("id").throwOnError()).data;
    const sales = await makeStaffCtx(f.brewery.id, "sales");

    const result = await runCommand("return_shipment", {
      invoiceId, locationId: f.source.id, reason: "unsold", lines: lines.map(line => ({ invoiceLineId: line.id, qty: 2 })),
    }, sales) as { credit_memo_id: string };

    expect((await admin.from("keg_events").select("id").eq("brewery_id", f.brewery.id).order("id").throwOnError()).data).toEqual(eventsBefore);
    await expectShellHoldings(f, 0, 2);
    expect((await admin.from("invoice_lines").select("kind,qty,unit_price_cents,amount_cents")
      .eq("invoice_id", result.credit_memo_id).order("amount_cents").throwOnError()).data).toEqual([
      { kind: "sku", qty: -2, unit_price_cents: 3600, amount_cents: -7200 },
      { kind: "keg_deposit_refund", qty: -2, unit_price_cents: 2500, amount_cents: -5000 },
    ]);
    expect((await admin.from("inventory_movements").select("qty,type").eq("ref", result.credit_memo_id).throwOnError()).data)
      .toEqual([{ qty: 2, type: "return_in" }]);
    expect(await balance(f)).toEqual({ kegs: 0, cents: 0 });
  });

  it("#2749 shares the remaining customer shells across two shipped lots", async () => {
    await recordShells(f, 2, "acquired");
    const lots = [];
    for (const code of ["SHELL-A", "SHELL-B"]) {
      const packaging = await ins("packaging_runs", { brewery_id: f.brewery.id, brand_id: f.keg.brandId, planned_on: "2026-12-30", created_by: f.adminCtx.userId });
      const lot = await ins("lots", { brewery_id: f.brewery.id, packaging_run_id: packaging.id, brand_id: f.keg.brandId, code, packaged_on: "2026-12-30" });
      lots.push(lot);
      await ins("inventory_movements", { brewery_id: f.brewery.id, sku_id: f.keg.skuId, location_id: f.source.id, bin_id: f.source.binId, lot_id: lot.id, qty: 1, type: "opening_balance", created_by: f.adminCtx.userId });
    }
    const invoiceId = await shipTwoKegs(f, undefined, lots.map(lot => ({ binId: f.source.binId, lotId: lot.id, qty: 1 })));
    await recordShells(f, 1, "returned");
    const invoice = (await admin.from("invoices").select("shipment_id").eq("id", invoiceId).single().throwOnError()).data!;
    const line = (await admin.from("invoice_lines").select("id").eq("invoice_id", invoiceId).eq("kind", "sku").single().throwOnError()).data!;
    const sources = await runCommand("get_invoice_return_sources", { invoiceId }, f.adminCtx) as { id: string }[];

    const result = await runCommand("return_shipment", {
      invoiceId, locationId: f.source.id, reason: "unsold",
      lines: [{ invoiceLineId: line.id, qty: 2, sources: sources.map(source => ({ movementId: source.id, binId: f.source.binId, qty: 1 })) }],
    }, f.adminCtx) as { credit_memo_id: string };

    await expectShellHoldings(f, 0, 2);
    expect((await admin.from("keg_events").select("qty").eq("shipment_id", invoice.shipment_id!).eq("reason", "returned").throwOnError()).data).toEqual([{ qty: 1 }]);
    expect((await admin.from("inventory_movements").select("lot_id,qty").eq("ref", result.credit_memo_id).eq("type", "return_in").order("lot_id").throwOnError()).data)
      .toEqual(lots.map(lot => ({ lot_id: lot.id, qty: 1 })).sort((a, b) => a.lot_id.localeCompare(b.lot_id)));
    expect((await admin.from("invoice_lines").select("qty,amount_cents").eq("invoice_id", result.credit_memo_id).throwOnError()).data)
      .toEqual([{ qty: -2, amount_cents: -7200 }]);
    expect(await balance(f)).toEqual({ kegs: 2, cents: 5000 });
  });

  it.each([1, 2])("#2749 checks in refused beer after %s shells were already returned without duplicating them", async returned => {
    await recordShells(f, 2, "acquired");
    const invoiceId = await shipTwoKegs(f);
    const invoice = (await admin.from("invoices").select("shipment_id").eq("id", invoiceId).single().throwOnError()).data!;
    const { routeId } = await runCommand("save_route", {
      deliveryDate: "2026-12-31", stops: [{ shipmentId: invoice.shipment_id!, stopNo: 1 }],
    }, f.adminCtx) as { routeId: string };
    await runCommand("depart_route", { routeId }, f.adminCtx);
    const delivery = (await admin.from("deliveries").select("id").eq("route_id", routeId).single().throwOnError()).data!;
    const detail = await runCommand("get_delivery_stop", { deliveryId: delivery.id }, f.adminCtx) as { lines: { id: string }[] };
    await runCommand("confirm_delivery", {
      deliveryId: delivery.id, signedBy: "Synthetic receiver", reason: "customer_refused",
      refused: [{ orderLineId: detail.lines[0].id, qty: 2 }],
    }, f.adminCtx);
    await runCommand("write_off_invoice", { invoiceId, reason: "Synthetic refused delivery" }, f.adminCtx);
    const sources = await runCommand("get_invoice_return_sources", { deliveryId: delivery.id }, f.adminCtx) as { id: string }[];
    const warehouse = await makeStaffCtx(f.brewery.id, "warehouse");
    await recordShells(f, returned, "returned");
    const requestId = crypto.randomUUID();
    const input = {
      deliveryId: delivery.id, locationId: f.source.id,
      lines: [{ orderLineId: detail.lines[0].id, sources: [{ movementId: sources[0].id, binId: f.source.binId, qty: 2, damaged: false }] }],
    };

    const checked = await runCommand("check_in_refused_return", input, warehouse, { requestId, correlationId: requestId });
    expect(await runCommand("check_in_refused_return", input, warehouse, { requestId, correlationId: requestId })).toEqual(checked);

    await expectShellHoldings(f, 0, 2);
    expect((await admin.from("keg_events").select("qty").eq("shipment_id", invoice.shipment_id!).eq("reason", "returned").throwOnError()).data)
      .toEqual(returned === 1 ? [{ qty: 1 }] : []);
    expect((await admin.from("inventory_movements").select("qty,type").eq("ref", delivery.id).throwOnError()).data)
      .toEqual([{ qty: 2, type: "return_in" }]);
    expect((await admin.from("invoices").select("id").eq("brewery_id", f.brewery.id).eq("kind", "credit_memo").throwOnError()).data).toEqual([]);
    expect(await runCommand("list_refused_returns", { deliveryId: delivery.id }, warehouse)).toEqual([]);
  });

  it("#815 returns zero-deposit shells after the SKU pool is cleared", async () => {
    const sku = await admin.from("skus").select("keg_pool_id").eq("id", f.keg.skuId).single();
    expect(sku.error).toBeNull();
    const poolId = sku.data!.keg_pool_id!;
    expect((await admin.from("keg_pools").update({ deposit_cents: 0 }).eq("id", poolId)).error).toBeNull();
    const invoiceId = await shipTwoKegs(f);
    expect((await admin.from("invoice_lines").select("id").eq("invoice_id", invoiceId).eq("kind", "keg_deposit")).data).toEqual([]);
    expect((await admin.from("skus").update({ keg_pool_id: null, container_source: null }).eq("id", f.keg.skuId)).error).toBeNull();
    const line = await admin.from("invoice_lines").select("id").eq("invoice_id", invoiceId).eq("kind", "sku").single();
    expect(line.error).toBeNull();
    await runCommand("return_shipment", { invoiceId, locationId: f.source.id, reason: "unsold", lines: [{ invoiceLineId: line.data!.id, qty: 1 }] }, f.adminCtx);
    const invoice = await admin.from("invoices").select("shipment_id").eq("id", invoiceId).single();
    expect(invoice.error).toBeNull();
    const returned = await admin.from("keg_events").select("pool_id,keg_size,qty").eq("shipment_id", invoice.data!.shipment_id!).eq("reason", "returned");
    expect(returned.error).toBeNull();
    expect(returned.data).toEqual([{ pool_id: poolId, keg_size: "half_bbl", qty: 1 }]);
  });

  it("#815 returns the physically shipped pool when relinking happened after the deposit was frozen", async () => {
    const replacement = await ins("keg_pools", { brewery_id: f.brewery.id, name: "Filled replacement fleet", kind: "owned", deposit_cents: 3000 });
    const invoiceId = await shipTwoKegs(f, async () => {
      expect((await admin.from("skus").update({ keg_pool_id: replacement.id, container_source: "owned_fleet" }).eq("id", f.keg.skuId)).error).toBeNull();
    });
    const deposit = await admin.from("invoice_lines").select("keg_pool_id").eq("invoice_id", invoiceId).eq("kind", "keg_deposit").single();
    expect(deposit.error).toBeNull();
    expect(deposit.data!.keg_pool_id).not.toBe(replacement.id);
    const sales = await makeStaffCtx(f.brewery.id, "sales");
    expect(await runCommand("get_invoice_return_sources", { invoiceId }, sales)).toEqual([
      expect.objectContaining({ sku_id: f.keg.skuId, shell: expect.objectContaining({ pool_id: replacement.id, keg_size: "half_bbl" }) }),
    ]);
    const line = await admin.from("invoice_lines").select("id").eq("invoice_id", invoiceId).eq("kind", "sku").single();
    expect(line.error).toBeNull();
    await runCommand("return_shipment", { invoiceId, locationId: f.source.id, reason: "unsold", lines: [{ invoiceLineId: line.data!.id, qty: 1 }] }, f.adminCtx);
    const invoice = await admin.from("invoices").select("shipment_id").eq("id", invoiceId).single();
    expect(invoice.error).toBeNull();
    const events = await admin.from("keg_events").select("reason,pool_id,keg_size,qty").eq("shipment_id", invoice.data!.shipment_id!);
    expect(events.error).toBeNull();
    expect(events.data).toHaveLength(2);
    expect(events.data).toEqual(expect.arrayContaining([
      { reason: "shipped", pool_id: replacement.id, keg_size: "half_bbl", qty: 2 },
      { reason: "returned", pool_id: replacement.id, keg_size: "half_bbl", qty: 1 },
    ]));
  });

  it.each(["clear", "relink"])("#815 returns the shipped pool after the SKU pool is changed (%s)", async change => {
    const invoiceId = await shipTwoKegs(f);
    const original = await admin.from("invoice_lines").select("keg_pool_id").eq("invoice_id", invoiceId).eq("kind", "keg_deposit").single();
    expect(original.error).toBeNull();
    const replacement = change === "relink" ? await ins("keg_pools", { brewery_id: f.brewery.id, name: "Replacement fleet", kind: "owned" }) : null;
    expect((await admin.from("skus").update({ keg_pool_id: replacement?.id ?? null, container_source: replacement ? "owned_fleet" : null }).eq("id", f.keg.skuId)).error).toBeNull();
    const line = await admin.from("invoice_lines").select("id").eq("invoice_id", invoiceId).eq("kind", "sku").single();
    expect(line.error).toBeNull();
    await runCommand("return_shipment", { invoiceId, locationId: f.source.id, reason: "unsold", lines: [{ invoiceLineId: line.data!.id, qty: 1 }] }, f.adminCtx);
    const invoice = await admin.from("invoices").select("shipment_id").eq("id", invoiceId).single();
    expect(invoice.error).toBeNull();
    const returned = await admin.from("keg_events").select("pool_id,keg_size,qty").eq("shipment_id", invoice.data!.shipment_id!).eq("reason", "returned");
    expect(returned.error).toBeNull();
    expect(returned.data).toEqual([{ pool_id: original.data!.keg_pool_id, keg_size: "half_bbl", qty: 1 }]);
  });

  it("#815 warns when the location is negative even if another bin can supply this shipment", async () => {
    const sku = await admin.from("skus").select("keg_pool_id").eq("id", f.keg.skuId).single();
    expect(sku.error).toBeNull();
    const shellBin = await ins("bins", { brewery_id: f.brewery.id, location_id: f.source.id, name: "A shells" });
    await runCommand("record_keg_event", { poolId: sku.data!.keg_pool_id, kegSize: "half_bbl", qty: 2, reason: "acquired", locationId: f.source.id, binId: shellBin.id }, f.adminCtx);
    await ins("keg_events", { brewery_id: f.brewery.id, pool_id: sku.data!.keg_pool_id!, keg_size: "half_bbl", qty: 4, reason: "shipped", location_id: f.source.id, bin_id: f.source.binId, customer_id: f.customer.customerId, created_by: f.adminCtx.userId });
    const invoiceId = await shipTwoKegs(f);
    const invoice = await admin.from("invoices").select("shipment_id").eq("id", invoiceId).single();
    expect(invoice.error).toBeNull();
    const shipment = await admin.from("shipments").select("order_id").eq("id", invoice.data!.shipment_id!).single();
    expect(shipment.error).toBeNull();
    const event = await admin.from("order_events").select("payload").eq("order_id", shipment.data!.order_id!).eq("event", "shipped").single();
    expect(event.error).toBeNull();
    expect(event.data!.payload).toMatchObject({ warnings: [{ pool: "Returnable fleet", keg_size: "half_bbl", location: "Deposit warehouse", short: 4 }] });
    // Keg fleet reads the same location net, not the drained bin alone.
    const fleet = await runCommand("get_keg_fleet", {}, f.adminCtx) as { shortages: unknown[] };
    expect(fleet.shortages).toEqual([{ pool: "Returnable fleet", keg_size: "half_bbl", location: "Deposit warehouse", short: 4 }]);
    expect(await runCommand("get_keg_report", {}, f.adminCtx)).toMatchObject({ shortages: fleet.shortages });
  });

  it("#815 drains shell bins by name, posts only the remainder below zero, and ignores later pool retirement", async () => {
    const sku = await admin.from("skus").select("keg_pool_id").eq("id", f.keg.skuId).single();
    expect(sku.error).toBeNull();
    const shellBin = await ins("bins", { brewery_id: f.brewery.id, location_id: f.source.id, name: "A shells" });
    await runCommand("record_keg_event", { poolId: sku.data!.keg_pool_id, kegSize: "half_bbl", qty: 1, reason: "acquired", locationId: f.source.id, binId: shellBin.id }, f.adminCtx);
    expect((await admin.from("keg_pools").update({ active: false }).eq("id", sku.data!.keg_pool_id!)).error).toBeNull();
    const invoiceId = await shipTwoKegs(f);
    const invoice = await admin.from("invoices").select("shipment_id").eq("id", invoiceId).single();
    expect(invoice.error).toBeNull();
    const events = await admin.from("keg_events").select("qty,bin_id").eq("shipment_id", invoice.data!.shipment_id!);
    expect(events.error).toBeNull();
    expect(events.data).toEqual([{ qty: 1, bin_id: shellBin.id }, { qty: 1, bin_id: shellBin.id }]);
    await expect(runCommand("record_keg_event", { poolId: sku.data!.keg_pool_id, kegSize: "half_bbl", qty: 1, reason: "shipped", locationId: f.source.id, binId: shellBin.id, customerId: f.customer.customerId }, f.adminCtx)).rejects.toThrow(/out of service/);
  });

  it("#815 does not post Returned shells for a historical shipment without automatic Shipped events", async () => {
    const invoiceId = await shipTwoKegs(f);
    const invoice = await admin.from("invoices").select("shipment_id").eq("id", invoiceId).single();
    expect(invoice.error).toBeNull();
    // A pre-migration shipment has neither automatic Shipped events nor a keg_shells snapshot.
    expect((await admin.from("keg_events").delete().eq("shipment_id", invoice.data!.shipment_id!)).error).toBeNull();
    const shipment = await admin.from("shipments").select("order_id").eq("id", invoice.data!.shipment_id!).single();
    expect(shipment.error).toBeNull();
    const shipped = await admin.from("order_events").select("id,payload").eq("order_id", shipment.data!.order_id!).eq("event", "shipped").single();
    expect(shipped.error).toBeNull();
    const legacy = { ...(shipped.data!.payload as { [key: string]: Json | undefined }) };
    delete legacy.keg_shells;
    expect((await admin.from("order_events").update({ payload: legacy }).eq("id", shipped.data!.id)).error).toBeNull();
    const line = await admin.from("invoice_lines").select("id").eq("invoice_id", invoiceId).eq("kind", "sku").single();
    expect(line.error).toBeNull();
    const requestId = crypto.randomUUID();
    const input = { invoiceId, locationId: f.source.id, reason: "unsold", lines: [{ invoiceLineId: line.data!.id, qty: 1 }] };
    const returned = await runCommand("return_shipment", input, f.adminCtx, { requestId, correlationId: requestId });
    expect(await runCommand("return_shipment", input, f.adminCtx, { requestId, correlationId: requestId })).toEqual(returned);
    const events = await admin.from("keg_events").select("id").eq("shipment_id", invoice.data!.shipment_id!);
    expect(events.error).toBeNull();
    expect(events.data).toEqual([]);
  });

  it("checks empty kegs in with the deposit refund atomically and replays once", async () => {
    const invoiceId = await shipTwoKegs(f);
    const deposit = await admin.from("invoice_lines").select("id").eq("invoice_id", invoiceId).eq("kind", "keg_deposit").single().throwOnError();
    const requestId = crypto.randomUUID();
    const input = { invoiceId, locationId: f.source.id, binId: f.source.binId, returnEmptyKegs: true, lines: [{ invoiceLineId: deposit.data!.id, qty: 1 }] };
    const result = await runCommand("return_shipment", input, f.adminCtx, { requestId, correlationId: requestId });
    expect(await runCommand("return_shipment", input, f.adminCtx, { requestId, correlationId: requestId })).toEqual(result);
    expect((await admin.from("keg_customer_balances").select("qty").eq("customer_id", f.customer.customerId)).data).toEqual([{ qty: 1 }]);
    // The history names the credit memo by its number, not its database id (#2814).
    const memo = (await admin.from("invoices").select("invoice_no").eq("id", (result as { credit_memo_id: string }).credit_memo_id).single().throwOnError()).data!;
    expect((await admin.from("keg_events").select("qty,bin_id,note").eq("customer_id", f.customer.customerId).eq("reason", "returned")).data)
      .toEqual([{ qty: 1, bin_id: f.source.binId, note: `deposit refund ${docNo("CM", memo.invoice_no, "")}` }]);
    expect(await balance(f)).toEqual({ kegs: 1, cents: 2500 });
  });

  it("refunds a deposit without asking for unused return facts or posting a shell return", async () => {
    const invoiceId = await shipTwoKegs(f);
    const deposit = await admin.from("invoice_lines").select("id").eq("invoice_id", invoiceId).eq("kind", "keg_deposit").single().throwOnError();
    await runCommand("return_shipment", { invoiceId, lines: [{ invoiceLineId: deposit.data!.id, qty: 1 }] }, f.adminCtx);
    expect((await admin.from("keg_events").select("id").eq("customer_id", f.customer.customerId).eq("reason", "returned")).data).toEqual([]);
    expect(await balance(f)).toEqual({ kegs: 1, cents: 2500 });
  });

  it("rolls the refund back if the same empty kegs were already checked in", async () => {
    const invoiceId = await shipTwoKegs(f);
    const deposit = await admin.from("invoice_lines").select("id,keg_pool_id").eq("invoice_id", invoiceId).eq("kind", "keg_deposit").single().throwOnError();
    await runCommand("record_keg_event", { poolId: deposit.data!.keg_pool_id, kegSize: "half_bbl", qty: 2, reason: "returned",
      customerId: f.customer.customerId, locationId: f.source.id, binId: f.source.binId }, f.adminCtx);
    await expect(runCommand("return_shipment", { invoiceId, returnEmptyKegs: true, locationId: f.source.id, binId: f.source.binId,
      lines: [{ invoiceLineId: deposit.data!.id, qty: 1 }] }, f.adminCtx)).rejects.toThrow(/customer balance|already returned/i);
    expect(await balance(f)).toEqual({ kegs: 2, cents: 5000 });
    expect((await admin.from("invoice_lines").select("id").eq("credited_invoice_line_id", deposit.data!.id)).data).toEqual([]);
  });

  it("refunds deposits one at a time without reserving a refused keg, then rejects an exhausted refund", async () => {
    const invoiceId = await shipTwoKegs(f);
    const deposit = (await admin.from("invoice_lines").select("id,order_line_id,keg_pool_id,keg_size,unit_price_cents").eq("invoice_id", invoiceId).eq("kind", "keg_deposit").single().throwOnError()).data!;
    const readInvoice = async () => await runCommand("get_invoice", { invoiceId }, f.adminCtx) as {
      invoice: { shipment_id: string };
      lines: { id: string; kind: string; qty_returnable: number; qty_creditable: number }[];
    };
    const invoiced = await readInvoice();
    expect(invoiced.lines.find(line => line.id === deposit.id)).toMatchObject({ qty_returnable: 2, qty_creditable: 2 });
    const { routeId } = await runCommand("save_route", {
      deliveryDate: "2026-10-20", stops: [{ shipmentId: invoiced.invoice.shipment_id, stopNo: 1 }],
    }, f.adminCtx) as { routeId: string };
    await runCommand("depart_route", { routeId }, f.adminCtx);
    const stop = (await admin.from("deliveries").select("id").eq("route_id", routeId).single().throwOnError()).data!;
    await runCommand("confirm_delivery", {
      deliveryId: stop.id, signedBy: "Pat", reason: "customer_refused",
      refused: [{ orderLineId: deposit.order_line_id, qty: 1 }],
    }, f.adminCtx);
    const refused = await readInvoice();
    expect(refused.lines.find(line => line.kind === "sku")).toMatchObject({ qty_returnable: 1, qty_creditable: 2 });
    expect(refused.lines.find(line => line.id === deposit.id)).toMatchObject({ qty_returnable: 2, qty_creditable: 2 });
    expect(await balance(f)).toEqual({ kegs: 2, cents: 5000 });

    const result = await runCommand("return_shipment", {
      invoiceId, locationId: f.source.id, reason: "unsold", lines: [{ invoiceLineId: deposit.id, qty: 1 }],
    }, f.adminCtx) as { credit_memo_id: string };
    const refund = await admin.from("invoice_lines").select("kind,keg_pool_id,keg_size,qty,unit_price_cents,amount_cents,credited_invoice_line_id,sku_id").eq("invoice_id", result.credit_memo_id);
    expect(refund.error).toBeNull();
    expect(refund.data).toEqual([{
      kind: "keg_deposit_refund", keg_pool_id: deposit.keg_pool_id, keg_size: deposit.keg_size, qty: -1,
      unit_price_cents: deposit.unit_price_cents, amount_cents: -2500, credited_invoice_line_id: deposit.id, sku_id: null,
    }]);
    const moved = await admin.from("inventory_movements").select("id").eq("ref", result.credit_memo_id);
    expect(moved.data).toEqual([]);
    expect(await balance(f)).toEqual({ kegs: 1, cents: 2500 });
    expect((await readInvoice()).lines.find(line => line.id === deposit.id)).toMatchObject({ qty_returnable: 1, qty_creditable: 1 });

    await expect(runCommand("return_shipment", {
      invoiceId, locationId: f.source.id, reason: "unsold", lines: [{ invoiceLineId: deposit.id, qty: 2 }],
    }, f.adminCtx)).rejects.toThrow(/exceeds remaining/);
    await expect(runCommand("return_shipment", {
      invoiceId, locationId: f.source.id, reason: "unsold", lines: [{ invoiceLineId: deposit.id, qty: 0.5 }],
    }, f.adminCtx)).rejects.toThrow(/whole kegs/);
    expect(await balance(f)).toEqual({ kegs: 1, cents: 2500 });

    await runCommand("return_shipment", { invoiceId, lines: [{ invoiceLineId: deposit.id, qty: 1 }] }, f.adminCtx);
    expect(await balance(f)).toEqual({ kegs: 0, cents: 0 });
    expect((await readInvoice()).lines.find(line => line.id === deposit.id)).toMatchObject({ qty_returnable: 0, qty_creditable: 0 });
    await expect(runCommand("return_shipment", { invoiceId, lines: [{ invoiceLineId: deposit.id, qty: 1 }] }, f.adminCtx))
      .rejects.toThrow(/exceeds remaining/);
    expect(await runCommand("list_refused_returns", { deliveryId: stop.id }, f.adminCtx)).toMatchObject([{ outstanding_qty: 1 }]);
  });

  // #577: the refund and the Returned keg event stay separate, so the balance
  // and the report flag a customer whose kegs on deposit disagree with kegs out.
  it("flags a refunded deposit whose kegs on deposit disagree with kegs out plus kegs lost", async () => {
    const invoiceId = await shipTwoKegs(f);
    const deposit = (await admin.from("invoice_lines").select("id,keg_pool_id,keg_size").eq("invoice_id", invoiceId).eq("kind", "keg_deposit").single()).data!;
    const pool = deposit.keg_pool_id!, size = deposit.keg_size!;
    const wh = await makeStaffCtx(f.brewery.id, "warehouse");
    const keg = (qty: number, reason: string) => runCommand("record_keg_event", {
      poolId: pool, kegSize: size, qty, reason, locationId: f.source.id, binId: f.source.binId,
      ...(reason === "acquired" ? {} : { customerId: f.customer.customerId }),
    }, wh);
    const flagged = async () => {
      const b = await runCommand("get_customer_keg_balance", { customerId: f.customer.customerId }, wh) as { rows: { kegs_out: number; kegs_on_deposit: number; mismatch: boolean }[] };
      const r = await runCommand("get_keg_report", {}, wh) as { mismatches: { customer_id: string; kegs_out: number; kegs_on_deposit: number }[] };
      return { balance: b.rows.map((x) => [x.kegs_out, x.kegs_on_deposit, x.mismatch]), report: r.mismatches.map((m) => [m.customer_id, m.kegs_out, m.kegs_on_deposit]) };
    };

    // Shipping posts both physical shells and deposits; refund remains separate.
    await keg(10, "acquired");
    expect(await flagged()).toEqual({ balance: [[2, 2, false]], report: [] });
    // One deposit refunded while both kegs are still out.
    await runCommand("return_shipment", { invoiceId, locationId: f.source.id, reason: "unsold", lines: [{ invoiceLineId: deposit.id, qty: 1 }] }, f.adminCtx);
    expect(await flagged()).toEqual({ balance: [[2, 1, true]], report: [[f.customer.customerId, 2, 1]] });
    await keg(1, "returned");
    expect(await flagged()).toEqual({ balance: [[1, 1, false]], report: [] });
    // The last keg is lost at the customer: its deposit is kept, so still no flag.
    await keg(1, "lost");
    expect(await flagged()).toEqual({ balance: [[0, 1, false]], report: [] });
    // Refunding that lost shell leaves both balances at zero, but the loss still needs review.
    await runCommand("return_shipment", { invoiceId, lines: [{ invoiceLineId: deposit.id, qty: 1 }] }, f.adminCtx);
    expect(await flagged()).toEqual({ balance: [[0, 0, true]], report: [[f.customer.customerId, 0, 0]] });
  });

  it("drops a fully returned and refunded pool and size from reconciliation", async () => {
    const invoiceId = await shipTwoKegs(f);
    const deposit = (await admin.from("invoice_lines").select("id").eq("invoice_id", invoiceId).eq("kind", "keg_deposit").single().throwOnError()).data!;
    await runCommand("return_shipment", {
      invoiceId, returnEmptyKegs: true, locationId: f.source.id, binId: f.source.binId,
      lines: [{ invoiceLineId: deposit.id, qty: 2 }],
    }, f.adminCtx);
    const customer = await runCommand("get_customer_keg_balance", { customerId: f.customer.customerId }, f.adminCtx) as { rows: unknown[]; kegs_out: number; deposit_cents: number };
    const report = await runCommand("get_keg_report", {}, f.adminCtx) as { mismatches: unknown[] };
    expect(customer).toEqual({ rows: [], kegs_out: 0, deposit_cents: 0 });
    expect(report.mismatches).toEqual([]);
  });
});

// #617: a voided, deleted, or written-off invoice is no longer owed, so the
// deposit it charged is not held, and a refund of that deposit is not owed back.
describe("keg deposit balance on voided and written-off invoices", () => {
  let f: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => { f = await setup(); });
  const setState = async (id: string, patch: { qbo_remote_state?: "voided" | "deleted"; written_off_at?: string; written_off_reason?: string; written_off_by?: string }) =>
    expect((await admin.from("invoices").update(patch).eq("id", id)).error).toBeNull();
  const refundOne = async (invoiceId: string) => {
    const deposit = (await admin.from("invoice_lines").select("id").eq("invoice_id", invoiceId).eq("kind", "keg_deposit").single()).data!;
    return (await runCommand("return_shipment", {
      invoiceId, locationId: f.source.id, reason: "unsold", lines: [{ invoiceLineId: deposit.id, qty: 1 }],
    }, f.adminCtx) as { credit_memo_id: string }).credit_memo_id;
  };

  it.each([
    ["voided in QuickBooks", { qbo_remote_state: "voided" as const }],
    ["deleted in QuickBooks", { qbo_remote_state: "deleted" as const }],
    ["written off", { written_off_at: new Date().toISOString(), written_off_reason: "uncollectable" }],
  ])("drops a deposit invoice %s, leaving the physical keg balance alone", async (_state, patch) => {
    const invoiceId = await shipTwoKegs(f);
    const deposit = (await admin.from("invoice_lines").select("keg_pool_id,keg_size").eq("invoice_id", invoiceId).eq("kind", "keg_deposit").single()).data!;
    await runCommand("record_keg_event", {
      poolId: deposit.keg_pool_id, kegSize: deposit.keg_size, qty: 2, reason: "acquired", locationId: f.source.id, binId: f.source.binId,
    }, f.adminCtx);
    expect(await balance(f)).toEqual({ kegs: 2, cents: 5000 });
    await setState(invoiceId, "written_off_at" in patch ? { ...patch, written_off_by: f.adminCtx.userId } : patch);
    expect(await balance(f)).toEqual({ kegs: 0, cents: 0 });
    const kegs = await admin.from("keg_customer_balances").select("qty").eq("customer_id", f.customer.customerId);
    expect(kegs.data?.map((r) => Number(r.qty))).toEqual([2]);
  });

  it("nets a partial refund, and drops the refund once its credit memo is voided", async () => {
    const invoiceId = await shipTwoKegs(f);
    const memo = await refundOne(invoiceId);
    expect(await balance(f)).toEqual({ kegs: 1, cents: 2500 });
    await setState(memo, { qbo_remote_state: "voided" });
    expect(await balance(f)).toEqual({ kegs: 2, cents: 5000 });
  });

  it("stops treating a row as refunded once the refund's credit memo is voided", async () => {
    const invoiceId = await shipTwoKegs(f);
    const deposit = (await admin.from("invoice_lines").select("keg_pool_id,keg_size").eq("invoice_id", invoiceId).eq("kind", "keg_deposit").single()).data!;
    for (const [qty, reason] of [[2, "acquired"], [1, "returned"]] as const) {
      await runCommand("record_keg_event", {
        poolId: deposit.keg_pool_id, kegSize: deposit.keg_size, qty, reason, locationId: f.source.id, binId: f.source.binId,
        ...(reason === "returned" ? { customerId: f.customer.customerId } : {}),
      }, f.adminCtx);
    }
    const reconciliation = async () => {
      const customer = await runCommand("get_customer_keg_balance", { customerId: f.customer.customerId }, f.adminCtx) as { rows: { mismatch: boolean }[] };
      const report = await runCommand("get_keg_report", {}, f.adminCtx) as { mismatches: unknown[] };
      return { flags: customer.rows.map((r) => r.mismatch), mismatches: report.mismatches };
    };
    const memo = await refundOne(invoiceId);
    expect(await reconciliation()).toEqual({ flags: [false], mismatches: [] }); // 1 out, 1 on deposit
    await setState(memo, { qbo_remote_state: "voided" });
    // 1 out, 2 on deposit again, but no live refund: not flagged, like before any refund.
    expect(await balance(f)).toEqual({ kegs: 2, cents: 5000 });
    expect(await reconciliation()).toEqual({ flags: [false], mismatches: [] });
  });

  it.each(["voided", "deleted", "written off"] as const)(
    "ignores a live refund when its source deposit invoice is %s",
    async (state) => {
      const invoiceId = await shipTwoKegs(f);
      const memo = await refundOne(invoiceId);
      const reconciliation = async () => {
        const customer = await runCommand("get_customer_keg_balance", { customerId: f.customer.customerId }, f.adminCtx) as { rows: { kegs_out: number; kegs_on_deposit: number; mismatch: boolean }[] };
        const report = await runCommand("get_keg_report", {}, f.adminCtx) as { mismatches: { customer_id: string; kegs_out: number; kegs_on_deposit: number }[] };
        return {
          balance: customer.rows.map((r) => [r.kegs_out, r.kegs_on_deposit, r.mismatch]),
          report: report.mismatches.map((r) => [r.customer_id, r.kegs_out, r.kegs_on_deposit]),
        };
      };
      expect(await balance(f)).toEqual({ kegs: 1, cents: 2500 });
      expect(await reconciliation()).toEqual({ balance: [[2, 1, true]], report: [[f.customer.customerId, 2, 1]] });

      if (state === "written off") {
        await runCommand("write_off_invoice", { invoiceId, reason: "Uncollectable keg deposit invoice" }, f.adminCtx);
      } else {
        // Provider states are synthetic fixtures; no QuickBooks calls are made.
        await setState(invoiceId, { qbo_remote_state: state });
      }

      expect((await admin.from("invoices").select("qbo_remote_state,written_off_at").eq("id", memo).single().throwOnError()).data)
        .toEqual({ qbo_remote_state: "live", written_off_at: null });
      expect(await balance(f)).toEqual({ kegs: 0, cents: 0 });
      expect(await reconciliation()).toEqual({ balance: [[2, 0, false]], report: [] });
    },
  );
});

async function setup() {
  const brewery = await makeBrewery();
  const adminCtx = await makeStaffCtx(brewery.id);
  const source = await seedLocation(brewery.id, { name: "Deposit warehouse" });
  const keg = await seedCatalog(brewery.id, { product: "Refund keg", sku: "Refund keg half", packageType: "keg", bblPerUnit: 0.5 });
  const customer = await seedCustomer(brewery.id);
  const pool = await admin.from("keg_pools").insert({ brewery_id: brewery.id, name: "Returnable fleet", kind: "owned", deposit_cents: 2500 }).select("id").single();
  expect(pool.error).toBeNull();
  expect((await admin.from("skus").update({ container_source: "owned_fleet", keg_pool_id: pool.data!.id }).eq("id", keg.skuId)).error).toBeNull();
  await priceSku(brewery.id, { saleChannelId: customer.saleChannelId, brandId: keg.brandId, formatId: keg.formatId, cents: 3600 });
  await ins("inventory_movements", { brewery_id: brewery.id, sku_id: keg.skuId, location_id: source.id, bin_id: source.binId, qty: 20, type: "opening_balance", created_by: adminCtx.userId });
  await runCommand("set_portal_fulfillment_source", { locationId: source.id }, adminCtx);
  const buyer = await makeCustomerUser(customer.customerId);
  const db = await asUser(buyer.email);
  return { brewery, adminCtx, source, keg, customer, poolId: pool.data!.id,
    portalCtx: { db, userId: buyer.id, breweryId: brewery.id, roles: ["customer" as const], customerId: customer.customerId } };
}

async function shipTwoKegs(f: Awaited<ReturnType<typeof setup>>, beforeShip?: () => Promise<void>, sources?: { binId: string; lotId: string; qty: number }[]) {
  const quote = await runCommand("portal_quote_order", { shipToId: f.customer.shipToId, lines: [{ skuId: f.keg.skuId, qty: 2 }] }, f.portalCtx) as { quoteId: string };
  const { order_id: orderId } = await runCommand("portal_submit_quote", { quoteId: quote.quoteId }, f.portalCtx) as { order_id: string };
  await runCommand("confirm_order", { orderId }, f.adminCtx);
  const lines = (await admin.from("order_lines").select("id,qty_ordered").eq("order_id", orderId)).data!;
  await runCommand("record_pick", { orderId, picks: lines.map(line => ({ lineId: line.id, qty: Number(line.qty_ordered) })) }, f.adminCtx);
  await beforeShip?.();
  const shipped = await runCommand("ship_order", { orderId, invoiceTiming: "now", ship: lines.map(line => ({ lineId: line.id, qty: Number(line.qty_ordered), sources: sources ?? [{ binId: f.source.binId, lotId: null, qty: Number(line.qty_ordered) }] })) }, f.adminCtx) as { invoice_id: string };
  return shipped.invoice_id;
}

async function recordShells(f: Awaited<ReturnType<typeof setup>>, qty: number, reason: "acquired" | "returned" | "lost") {
  await runCommand("record_keg_event", {
    poolId: f.poolId, kegSize: "half_bbl", qty, reason, locationId: f.source.id, binId: f.source.binId,
    ...(reason === "acquired" ? {} : { customerId: f.customer.customerId }),
  }, f.adminCtx);
}

async function expectShellHoldings(f: Awaited<ReturnType<typeof setup>>, customerQty: number, binQty: number) {
  const customer = await runCommand("get_customer_keg_balance", { customerId: f.customer.customerId }, f.adminCtx) as { kegs_out: number };
  expect(customer.kegs_out).toBe(customerQty);
  const bins = await f.adminCtx.db.from("keg_bin_on_hand").select("qty")
    .eq("bin_id", f.source.binId).eq("pool_id", f.poolId).eq("keg_size", "half_bbl").throwOnError();
  expect(bins.data!.reduce((total, row) => total + Number(row.qty), 0)).toBe(binQty);
}

async function balance(f: Awaited<ReturnType<typeof setup>>) {
  const rows = await admin.from("keg_deposit_balances").select("kegs_on_deposit,deposit_cents").eq("customer_id", f.customer.customerId);
  expect(rows.error).toBeNull();
  expect(rows.data!.length).toBeLessThanOrEqual(1);
  const row = rows.data![0];
  const result = { kegs: row?.kegs_on_deposit ?? 0, cents: row?.deposit_cents ?? 0 };
  // #754: the buyer reads the same deposit through portal_keg_deposits.
  const account = await runCommand("get_portal_account", {}, f.portalCtx) as { deposits: { kegsOnDeposit: number; depositCents: number }[] };
  expect(account.deposits).toEqual(result.kegs ? [expect.objectContaining({ kegsOnDeposit: result.kegs, depositCents: result.cents })] : []);
  return result;
}
