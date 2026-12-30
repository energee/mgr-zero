import "@/lib/commands/all";
import { runCommand, unwrap, type Ctx, type StaffRole } from "@/lib/commands/registry";
import { seedRequestId } from "@/scripts/seed-dev-user";

type Id = { id: string };
const brewedOn = "2026-12-01";
const packagedOn = "2026-12-02";

/** The real command ledger owns replay; every step keeps its actor, input and request identity. */
export async function seedDemoWorkflows(contexts: Record<StaffRole, Ctx>, priorSales: ReadonlyMap<string, unknown>) {
  const { admin, sales, warehouse, brewer } = contexts;
  async function command<T = Id>(step: string, name: string, input: unknown, ctx = admin): Promise<T> {
    console.log(`  ${step}`);
    const requestId = seedRequestId(step);
    if (priorSales.has(requestId)) return priorSales.get(requestId) as T;
    return await runCommand(name, input, ctx, { requestId, correlationId: requestId, origin: "ui" }) as T;
  }
  const main = await command("warehouse", "create_location", { name: "Demo Warehouse", uses: ["warehouse", "storage"] });
  const taproom = await command("taproom", "create_location", { name: "Demo Taproom", uses: ["taproom"] });
  const bins = (await unwrap(admin.db.from("bins").select("id,name").eq("location_id", main.id).order("name")))!;
  const binId = bins.find(bin => bin.name === "Cold")!.id;
  const dryBinId = bins.find(bin => bin.name === "Dry")!.id;
  const taproomBin = (await unwrap(admin.db.from("bins").select("id").eq("location_id", taproom.id).eq("name", "Cold").single()))!;
  await command("portal-source", "set_portal_fulfillment_source", { locationId: main.id });

  const vendor = await command("vendor", "upsert_vendor", { name: "Demo Meadow Supply", email: "orders@meadow.example", paymentTerms: "net30", leadTimeDays: 7 });
  const malt = await command("malt", "upsert_material", { name: "Demo Pale Malt", category: "malt", baseUom: "lb", purchaseUom: "lb", extractPotential: 1.037, defaultVendorId: vendor.id, purchaseUnitCostCents: 95, reorderPoint: 500 });
  const hops = await command("hops", "upsert_material", { name: "Demo Cascade Hops", category: "hop", baseUom: "lb", purchaseUom: "lb", alphaAcid: 6, lotTracked: true, defaultVendorId: vendor.id, purchaseUnitCostCents: 1200, reorderPoint: 50 });
  const trays = await command("trays", "upsert_material", { name: "Demo Case Tray", category: "packaging", baseUom: "each", purchaseUom: "each", defaultVendorId: vendor.id, purchaseUnitCostCents: 75 });
  const contract = await command("hop-contract", "upsert_material_contract", { vendorId: vendor.id, materialId: hops.id, qtyCommitted: 500, unitCostCents: 1200, contractNo: "DEMO-CASCADE-2026" });
  const openingPo = await command("opening-po", "create_purchase_order", { vendorId: vendor.id, note: "Fictional demo stock receipt; no provider delivery", lines: [
    { materialId: malt.id, qtyOrdered: 2000, unitCostCents: 95 },
    { materialId: hops.id, qtyOrdered: 200, unitCostCents: 1200, contractId: contract.id },
    { materialId: trays.id, qtyOrdered: 1000, unitCostCents: 75 },
  ] });
  await command("opening-po-sent", "send_purchase_order", { poId: openingPo.id, sentVia: "external" });
  const openingLines = (await unwrap(admin.db.from("purchase_order_lines").select("id,material_id,qty_ordered,unit_cost_cents").eq("po_id", openingPo.id).order("id")))!;
  await command("opening-po-received", "receive_purchase_order", { poId: openingPo.id, locationId: main.id, binId: dryBinId, receivedOn: brewedOn, lines: openingLines.map(line => ({ poLineId: line.id, qtyCounted: line.qty_ordered, unitCostCents: line.unit_cost_cents, ...(line.material_id === hops.id ? { lotCode: "DEMO-CASCADE-001", bestBy: "2027-12-01", cropYear: 2026 } : {}) })) }, warehouse);
  const hopLot = (await unwrap(admin.db.from("material_lots").select("id").eq("brewery_id", admin.breweryId).eq("lot_code", "DEMO-CASCADE-001").single()))!;

  const draftPo = await command("draft-po", "create_purchase_order", { vendorId: vendor.id, note: "Demo draft — ready to edit", lines: [{ materialId: malt.id, qtyOrdered: 300, unitCostCents: 95 }] });
  const sentPo = await command("sent-po", "create_purchase_order", { vendorId: vendor.id, expectedOn: "2026-12-20", lines: [{ materialId: hops.id, qtyOrdered: 44, unitCostCents: 1200, contractId: contract.id }] });
  await command("sent-po-sent", "send_purchase_order", { poId: sentPo.id, sentVia: "external" });
  const partialPo = await command("partial-po", "create_purchase_order", { vendorId: vendor.id, lines: [{ materialId: hops.id, qtyOrdered: 80, unitCostCents: 1200, contractId: contract.id }] });
  await command("partial-po-sent", "send_purchase_order", { poId: partialPo.id, sentVia: "external" });
  const partialLine = (await unwrap(admin.db.from("purchase_order_lines").select("id").eq("po_id", partialPo.id).single()))!;
  await command("partial-po-received", "receive_purchase_order", { poId: partialPo.id, locationId: main.id, binId: dryBinId, receivedOn: packagedOn, lines: [{ poLineId: partialLine.id, qtyCounted: 20, unitCostCents: 1200, lotCode: "DEMO-CASCADE-002", cropYear: 2026 }] }, warehouse);

  const group = await command("price-group", "upsert_price_group", { name: "Demo Core", position: 1 });
  const brand = await command("brand", "upsert_brand", { name: "Demo Lantern Pale Ale", style: "American Pale Ale", abv: 5.4, priceGroupId: group.id, hops: "Cascade", description: "Fictional local demonstration beer" });
  const format = await command("case-format", "upsert_format", { name: "16 oz case", basis: "packaged", packageType: "can", unitsPerCase: 24, bblPerUnit: 3 / 31, palletFit: 80 });
  const sku = await command("case-sku", "create_sku", { brandId: brand.id, formatId: format.id, name: "Demo Lantern Pale Ale · 16 oz case" }, sales);
  await command("case-bom", "replace_format_bom", { formatId: format.id, lines: [{ materialId: trays.id, qtyPerUnit: 1, onBreak: "consumed" }] });
  const kegPool = await command("keg-pool", "create_keg_pool", { name: "Demo Owned Kegs", kind: "owned", depositCents: 3000 });
  const kegFormat = await command("keg-format", "upsert_format", { name: "Demo half bbl", basis: "packaged", packageType: "keg", kegSize: "half_bbl", bblPerUnit: 0.5 });
  const kegSku = await command("keg-sku", "create_sku", { brandId: brand.id, formatId: kegFormat.id, kegPoolId: kegPool.id }, sales);
  await command("empty-kegs", "record_keg_event", { poolId: kegPool.id, kegSize: "half_bbl", qty: 20, reason: "acquired", locationId: main.id, binId, note: "Fictional local opening shells" }, warehouse);
  const wholesale = (await unwrap(admin.db.from("sale_channels").select("id").eq("brewery_id", admin.breweryId).eq("name", "Wholesale").single()))!;
  await command("case-price", "set_channel_price", { saleChannelId: wholesale.id, priceGroupId: group.id, formatId: format.id, unitPriceCents: 4800 });
  await command("keg-price", "set_channel_price", { saleChannelId: wholesale.id, priceGroupId: group.id, formatId: kegFormat.id, unitPriceCents: 18000 });

  const recipe = await command("recipe", "create_recipe", { name: "Demo Lantern Pale Ale", note: "Fictional demonstration recipe" }, brewer);
  const version = await command("recipe-version", "create_recipe_version", { recipeId: recipe.id, mashSchedule: [{ name: "Saccharification", kind: "infusion", tempF: 152, minutes: 60 }], fermentationSchedule: [{ name: "Primary", kind: "primary", tempF: 68, days: 7 }], brewhouseEfficiency: 0.75, yeastAttenuation: 0.78, boilMinutes: 60, ingredients: [{ materialId: malt.id, perBblQty: 50, stage: "mash" }, { materialId: hops.id, perBblQty: 0.5, stage: "boil", timingMinutes: 60 }] }, brewer);
  const vessel = await command("fermenter", "upsert_vessel", { name: "Demo FV1", kind: "fermenter", capacityBbl: 15 });
  await command("brite", "upsert_vessel", { name: "Demo BBT1", kind: "brite", capacityBbl: 15 });
  const batch = await command("active-batch", "schedule_batch", { intendedBrandId: brand.id, recipeVersionId: version.id, plannedOn: brewedOn, plannedBbl: 10, note: "Fictional active demo batch" }, brewer);
  const day = await command<{ occupancy: Id }>("brew-day", "record_brew_day", { batchId: batch.id, vesselId: vessel.id, initialBbl: 10, brewedOn, actuals: [
    { materialId: malt.id, stage: "mash", locationId: main.id, binId: dryBinId, qty: 500 },
    { materialId: hops.id, stage: "boil", locationId: main.id, binId: dryBinId, lotId: hopLot.id, qty: 5 },
  ] }, brewer);
  await command("fermentation-reading", "record_fermentation_reading", { occupancyId: day.occupancy.id, batchId: batch.id, at: "2026-12-02T12:00:00.000Z", tempF: 68, gravityPlato: 3.2, ph: 4.3 }, brewer);
  const plannedBatch = await command("planned-batch", "schedule_batch", { intendedBrandId: brand.id, recipeVersionId: version.id, plannedOn: "2026-12-20", plannedBbl: 10 }, brewer);

  async function packaging(step: string, qty: number, close: boolean) {
    const run = await command(`${step}-plan`, "schedule_packaging_run", { brandId: brand.id, plannedOn: packagedOn, occupancyId: day.occupancy.id, outputs: [{ skuId: sku.id, qtyPlanned: qty }] }, brewer);
    await command(`${step}-start`, "update_packaging_run", { runId: run.id, startedAt: "2026-12-02T13:00:00.000Z" }, brewer);
    const current = (await unwrap(brewer.db.from("packaging_runs").select("closed_at").eq("id", run.id).single()))!;
    // Closed runs keep their original reviewed BOM; a later revision is not this request's payload.
    if (close && !current.closed_at) {
      const plan = await runCommand("get_packaging_close_plan", { runId: run.id }, brewer) as { revision: string };
      await command(`${step}-close`, "close_packaging_run", { runId: run.id, bblDrawn: qty * 0.1, outputs: [{ skuId: sku.id, qtyActual: qty }], lotCode: `DEMO-${step.toUpperCase()}`, packagedOn, locationId: main.id, binId, planRevision: plan.revision, actuals: [{ materialId: trays.id, locationId: main.id, binId: dryBinId, lotId: null, used: qty, loss: 0, unused: 0 }] }, brewer);
    }
    return run;
  }
  const stockRun = await packaging("stock", 60, true);
  const correctionRun = await packaging("correction", 12, true);
  const startedRun = await packaging("started", 20, false);
  const lot = (await unwrap(admin.db.from("lots").select("id").eq("brewery_id", admin.breweryId).eq("code", "DEMO-STOCK").single()))!;
  await command("taproom-opening", "record_movement", { skuId: sku.id, locationId: taproom.id, binId: taproomBin.id, qty: 4, type: "opening_balance", note: "Fictional opening stock in demo taproom" }, warehouse);
  await command("keg-opening", "record_movement", { skuId: kegSku.id, locationId: main.id, binId, qty: 4, type: "opening_balance", note: "Fictional opening packaged kegs" }, warehouse);

  const customer = await command("customer", "upsert_customer", { name: "Demo Juniper Bottle Shop", type: "retailer", state: "PA", saleChannelId: wholesale.id, paymentTerms: "net30" });
  const shipTo = await command("ship-to", "upsert_ship_to", { customerId: customer.id, label: "Demo Receiving", address1: "100 Example Lane", city: "Pittsburgh", state: "PA", zip: "15201", isDefault: true }, sales);
  const otherCustomer = await command("other-customer", "upsert_customer", { name: "Demo Alder Tavern", type: "retailer", state: "PA", saleChannelId: wholesale.id });
  await command("other-ship-to", "upsert_ship_to", { customerId: otherCustomer.id, label: "Demo Dock", state: "PA", isDefault: true }, sales);
  async function order(step: string, state: "draft" | "confirmed" | "shipped", qty: number) {
    const result = await command<{ order_id: string }>(`${step}-create`, "create_order", { kind: "wholesale", customerId: customer.id, shipToId: shipTo.id, fromLocationId: main.id, poNumber: `DEMO-${step.toUpperCase()}`, lines: [{ skuId: sku.id, qty }] }, sales);
    if (state !== "draft") {
      await command(`${step}-submit`, "submit_order", { orderId: result.order_id }, sales);
      await command(`${step}-confirm`, "confirm_order", { orderId: result.order_id }, sales);
    }
    if (state === "shipped") {
      const line = (await unwrap(admin.db.from("order_lines").select("id").eq("order_id", result.order_id).single()))!;
      await command(`${step}-pick`, "record_pick", { orderId: result.order_id, picks: [{ lineId: line.id, qty }] }, warehouse);
      await command(`${step}-ship`, "ship_order", { orderId: result.order_id, ship: [{ lineId: line.id, qty, sources: [{ binId, lotId: lot.id, qty }] }], invoiceTiming: "now" }, warehouse);
    }
    return result.order_id;
  }
  const draftOrderId = await order("draft-order", "draft", 3);
  const confirmedOrderId = await order("confirmed-order", "confirmed", 4);
  const shippedOrderId = await order("shipped-order", "shipped", 6);
  const shipment = (await unwrap(admin.db.from("shipments").select("id").eq("order_id", shippedOrderId).single()))!;
  const route = await command<{ routeId: string }>("delivery-route", "save_route", { name: "Demo Local Delivery", deliveryDate: "2026-12-12", driverUserId: warehouse.userId, vehicle: "Demo Van", stops: [{ shipmentId: shipment.id, stopNo: 1 }] }, warehouse);
  await command("state-license", "upsert_brewery_state_license", { state: "PA", kind: "manufacturer", licenseNo: "DEMO-NOT-A-REAL-LICENSE", note: "Fictional local data only" });
  await command("state-registration", "upsert_state_registration", { brandId: brand.id, state: "PA", registrationNo: "DEMO-NOT-A-REAL-REGISTRATION" });
  await command("compliance-report", "generate_compliance_report", { jurisdiction: "US", periodStart: "2026-12-01", periodEnd: "2026-12-31" });

  return {
    customerId: customer.id, otherCustomerId: otherCustomer.id,
    recipeId: recipe.id, materialId: malt.id, skuId: sku.id,
    warehouseId: main.id, binId, batchId: batch.id, plannedBatchId: plannedBatch.id,
    occupancyId: day.occupancy.id, stockRunId: stockRun.id,
    correctionRunId: correctionRun.id, startedRunId: startedRun.id,
    draftPoId: draftPo.id, sentPoId: sentPo.id, partialPoId: partialPo.id,
    draftOrderId, confirmedOrderId, shippedOrderId, routeId: route.routeId,
    compliancePeriod: "2026-12",
  };
}
