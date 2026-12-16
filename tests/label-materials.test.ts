// Label items (docs/plans/label-orders.md, Tasks 6 and 7): a brewery names one
// label vendor and one price per 1,000 labels, and each brand gets its own
// "Label · <brand>" packaging material the first time it has a can on an open
// packaging run. That label is then something each can SKU of the brand
// consumes (public.sku_packaging_materials): planned, costed at close, and
// never drafted from Planning. Runs are scheduled through the app's command;
// the label settings go straight to the RPC because its TypeScript caller
// gains the label arguments in a later task.
import { describe, expect, it } from "vitest";
import { admin, ins, makeBrewery, makeStaffCtx, seedCatalog, seedLocation, seedMovement, sql } from "./helpers";
import { costedBatch } from "./costed-batch-fixture";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import "@/lib/commands/all";

type Fixture = Awaited<ReturnType<typeof withLabelVendor>>;

async function fixture() {
  const brewery = await makeBrewery();
  return withLabelVendor(brewery, await makeStaffCtx(brewery.id, "admin"));
}

async function withLabelVendor(brewery: { id: string }, owner: Ctx) {
  const vendor = await admin.from("vendors").insert({ brewery_id: brewery.id, name: "Harbor Print" }).select("id").single();
  if (vendor.error) throw vendor.error;
  return { brewery, owner, vendorId: vendor.data.id as string };
}

function setLabel(f: Fixture, vendor: string | null, price: number | null, setLabel = true) {
  return f.owner.db.rpc("set_brewery_operating_defaults", {
    p_brewery: f.brewery.id, p_reading_due_hours: 36, p_request_id: crypto.randomUUID(),
    p_label_vendor: vendor, p_label_price_per_1000_cents: price, p_set_label: setLabel,
  });
}

async function saveLabel(f: Fixture, vendor: string | null, price: number | null) {
  const saved = await setLabel(f, vendor, price);
  expect(saved.error).toBeNull();
}

async function labelSettings(f: Fixture) {
  const row = await admin.from("breweries").select("label_vendor_id, label_price_per_1000_cents").eq("id", f.brewery.id).single();
  expect(row.error).toBeNull();
  return row.data;
}

async function scheduleRun(f: Fixture, catalog: { brandId: string; skuId: string }) {
  const plannedOn = sql("select current_date", true)[0];
  return await runCommand("schedule_packaging_run", {
    brandId: catalog.brandId, plannedOn, outputs: [{ skuId: catalog.skuId, qtyPlanned: 10 }],
  }, f.owner) as { id: string };
}

async function labelOf(brandId: string) {
  const brand = await admin.from("brands").select("label_material_id").eq("id", brandId).single();
  expect(brand.error).toBeNull();
  return brand.data?.label_material_id ?? null;
}

async function materials(f: Fixture) {
  const rows = await admin.from("materials").select("*").eq("brewery_id", f.brewery.id);
  expect(rows.error).toBeNull();
  return rows.data ?? [];
}

describe("label items on can runs", () => {
  it("makes no label item while the brewery has no label vendor", async () => {
    const f = await fixture();
    const lantern = await seedCatalog(f.brewery.id, { product: "Lantern", sku: "Lantern case" });
    await scheduleRun(f, lantern);
    expect(await labelOf(lantern.brandId)).toBeNull();
    expect(await materials(f)).toEqual([]);
  });

  it("makes one label item per brand, priced per label from the price per 1,000", async () => {
    const f = await fixture();
    await saveLabel(f, f.vendorId, 8250);
    const lantern = await seedCatalog(f.brewery.id, { product: "Lantern", sku: "Lantern case" });
    await scheduleRun(f, lantern);
    const labelId = await labelOf(lantern.brandId);
    const made = await materials(f);
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({
      id: labelId, name: "Label · Lantern", category: "packaging", base_uom: "each", purchase_uom: "each",
      purchase_uom_factor: 1, default_vendor_id: f.vendorId, purchase_unit_cost_cents: 8.25,
    });

    await scheduleRun(f, lantern);
    expect(await labelOf(lantern.brandId)).toBe(labelId);
    expect(await materials(f)).toHaveLength(1);
  });

  it("still schedules when the label name is taken, giving the brand its own label item", async () => {
    const f = await fixture();
    await saveLabel(f, f.vendorId, 8250);
    const first = await seedCatalog(f.brewery.id, { product: "Lantern", sku: "Lantern case" });
    await scheduleRun(f, first);
    const firstLabel = await labelOf(first.brandId);
    await runCommand("upsert_brand", { id: first.brandId, name: "Lantern Old" }, f.owner);
    const second = await seedCatalog(f.brewery.id, { product: "Lantern", sku: "Lantern case 2" });

    await scheduleRun(f, second);
    const secondLabel = await labelOf(second.brandId);
    expect(secondLabel).not.toBeNull();
    expect(secondLabel).not.toBe(firstLabel);
    const label = (await materials(f)).find((m) => m.id === secondLabel);
    expect(label?.name).toBe(`Label · Lantern · ${second.brandId.slice(0, 8)}`);
  });

  it("keeps a brand's label item after the label vendor is cleared", async () => {
    const f = await fixture();
    await saveLabel(f, f.vendorId, 8250);
    const lantern = await seedCatalog(f.brewery.id, { product: "Lantern", sku: "Lantern case" });
    await scheduleRun(f, lantern);
    const labelId = await labelOf(lantern.brandId);
    await saveLabel(f, null, null);

    await scheduleRun(f, lantern);
    expect(await labelOf(lantern.brandId)).toBe(labelId);
    expect(await materials(f)).toHaveLength(1);
    // No entry point reads the return value yet; the label order (Task 7) will.
    expect(sql(`select private.ensure_brand_label('${f.brewery.id}', '${lantern.brandId}')`, true)).toEqual([labelId]);
  });

  it("makes no label item for a keg-only run", async () => {
    const f = await fixture();
    await saveLabel(f, f.vendorId, 8250);
    const harbor = await seedCatalog(f.brewery.id, { product: "Harbor IV", sku: "Harbor IV keg", packageType: "keg", bblPerUnit: 0.5 });
    await scheduleRun(f, harbor);
    expect(await labelOf(harbor.brandId)).toBeNull();
    expect(await materials(f)).toEqual([]);
  });
});

describe("label settings", () => {
  it("backfills brands on open can runs when the label vendor is first set", async () => {
    const f = await fixture();
    const lantern = await seedCatalog(f.brewery.id, { product: "Lantern", sku: "Lantern case" });
    const harbor = await seedCatalog(f.brewery.id, { product: "Harbor IV", sku: "Harbor IV keg", packageType: "keg", bblPerUnit: 0.5 });
    const cancelled = await seedCatalog(f.brewery.id, { product: "Bird #3", sku: "Bird #3 case" });
    await scheduleRun(f, lantern);
    await scheduleRun(f, harbor);
    const run = await scheduleRun(f, cancelled);
    await runCommand("cancel_packaging_run", { runId: run.id }, f.owner);

    await saveLabel(f, f.vendorId, 8250);
    const labelId = await labelOf(lantern.brandId);
    expect(labelId).not.toBeNull();
    expect(await labelOf(harbor.brandId)).toBeNull();
    expect(await labelOf(cancelled.brandId)).toBeNull();
    expect((await materials(f)).map((m) => [m.id, m.name])).toEqual([[labelId, "Label · Lantern"]]);
  });

  it("refuses a label vendor with no label price", async () => {
    const f = await fixture();
    const refused = await setLabel(f, f.vendorId, null);
    expect(refused.error?.message).toBe("type the label price per 1,000 to set a label vendor");
    expect(await labelSettings(f)).toEqual({ label_vendor_id: null, label_price_per_1000_cents: null });
  });

  it("keeps both stored label values when a call does not set them", async () => {
    const f = await fixture();
    await saveLabel(f, f.vendorId, 8250);
    const kept = await setLabel(f, null, 9000, false);
    expect(kept.error).toBeNull();
    await runCommand("set_brewery_operating_defaults", { readingDueHours: 48 }, f.owner);
    expect(await labelSettings(f)).toEqual({ label_vendor_id: f.vendorId, label_price_per_1000_cents: 8250 });
  });

  it("clears the label vendor, after which a can run makes no label item", async () => {
    const f = await fixture();
    await saveLabel(f, f.vendorId, 8250);
    await saveLabel(f, null, null);
    expect(await labelSettings(f)).toEqual({ label_vendor_id: null, label_price_per_1000_cents: null });
    const lantern = await seedCatalog(f.brewery.id, { product: "Lantern", sku: "Lantern case" });
    await scheduleRun(f, lantern);
    expect(await labelOf(lantern.brandId)).toBeNull();
    expect(await materials(f)).toEqual([]);
  });
});

/** A Four Pack of 4 cans and a Case of six Four Packs (24 cans) for the brand. */
async function cans(f: Fixture, brandId: string) {
  const fourPack = await ins("formats", { brewery_id: f.brewery.id, name: "Four Pack", basis: "packaged", package_type: "can", units_per_case: 4, bbl_per_unit: 0.016 });
  const casePack = await ins("formats", { brewery_id: f.brewery.id, name: "Case", basis: "packaged", package_type: "can", units_per_case: 24 });
  const component = await admin.from("format_components").insert({ brewery_id: f.brewery.id, parent_format_id: casePack.id, child_format_id: fourPack.id, qty: 6 });
  if (component.error) throw component.error;
  const caseSku = await ins("skus", { brewery_id: f.brewery.id, brand_id: brandId, format_id: casePack.id, name: "Lantern Case" });
  const fourPackSku = await ins("skus", { brewery_id: f.brewery.id, brand_id: brandId, format_id: fourPack.id, name: "Lantern Four Pack" });
  return { caseSkuId: caseSku.id, fourPackSkuId: fourPackSku.id };
}

/** Saves the label vendor, then schedules a run of `cases` Cases, which makes the brand's label. */
async function labelledCases(f: Fixture, brandId: string, cases: number, plannedOn = sql("select current_date", true)[0]) {
  await saveLabel(f, f.vendorId, 8250);
  const sku = await cans(f, brandId);
  const run = await runCommand("schedule_packaging_run", { brandId, plannedOn, outputs: [{ skuId: sku.caseSkuId, qtyPlanned: cases }] }, f.owner) as { id: string };
  const labelId = await labelOf(brandId);
  expect(labelId).not.toBeNull();
  return { ...sku, run, labelId: labelId as string };
}

async function plannedLabels(f: Fixture, labelId: string, skuId: string, qty: number) {
  const plan = await f.owner.db.rpc("packaging_material_plan", { p_brewery: f.brewery.id, p_outputs: [{ sku_id: skuId, qty_planned: qty }] });
  expect(plan.error).toBeNull();
  return (plan.data as { materialId: string; qty: number }[]).find((row) => row.materialId === labelId)?.qty ?? null;
}

describe("a can SKU consumes its brand's label", () => {
  it("plans 24 labels a Case and 4 a Four Pack, and none for a keg or a can format with no cans per case", async () => {
    const f = await fixture();
    const lantern = await seedCatalog(f.brewery.id, { product: "Lantern", sku: "Lantern keg", packageType: "keg", bblPerUnit: 0.5 });
    const labelled = await labelledCases(f, lantern.brandId, 136);
    const loose = await ins("formats", { brewery_id: f.brewery.id, name: "Loose can", basis: "packaged", package_type: "can", bbl_per_unit: 0.004 });
    const looseSku = await ins("skus", { brewery_id: f.brewery.id, brand_id: lantern.brandId, format_id: loose.id, name: "Lantern loose can" });

    expect(await plannedLabels(f, labelled.labelId, labelled.caseSkuId, 136)).toBe(3264);
    expect(await plannedLabels(f, labelled.labelId, labelled.fourPackSkuId, 10)).toBe(40);
    expect(await plannedLabels(f, labelled.labelId, lantern.skuId, 5)).toBeNull();
    expect(await plannedLabels(f, labelled.labelId, looseSku.id, 10)).toBeNull();
    const run = await f.owner.db.from("packaging_run_requirements").select("required").eq("run_id", labelled.run.id).eq("material_id", labelled.labelId);
    expect(run.data).toEqual([{ required: 3264 }]);
  });

  it("shows the label short in Planning with the label vendor and a business-day buy-by", async () => {
    const f = await fixture();
    const update = await admin.from("vendors").update({ lead_time_days: 5 }).eq("id", f.vendorId);
    if (update.error) throw update.error;
    const neededBy = sql("select (current_date + 21)::text", true)[0];
    const lantern = await seedCatalog(f.brewery.id, { product: "Lantern", sku: "Lantern keg", packageType: "keg", bblPerUnit: 0.5 });
    const { labelId } = await labelledCases(f, lantern.brandId, 136, neededBy);

    const rows = await f.owner.db.from("material_requirements").select("*").eq("material_id", labelId);
    expect(rows.error).toBeNull();
    expect(rows.data).toEqual([expect.objectContaining({
      required: 3264, short: 3264, needed_by: neededBy, vendor_id: f.vendorId, lead_time_days: 5,
      buy_by: sql(`select public.add_business_days('${neededBy}', -5)::text`, true)[0], out_of_reach: false, label: true,
    })]);
  });

  it("leaves a label out of a draft purchase order, naming why", async () => {
    const f = await fixture();
    const lantern = await seedCatalog(f.brewery.id, { product: "Lantern", sku: "Lantern keg", packageType: "keg", bblPerUnit: 0.5 });
    const { labelId } = await labelledCases(f, lantern.brandId, 136, sql("select (current_date + 21)::text", true)[0]);

    const drafted = await runCommand("draft_purchase_order_from_requirements", { materialIds: [labelId] }, f.owner);
    expect(drafted).toEqual({ purchaseOrderIds: [], skipped: [{ materialId: labelId, reason: "label" }] });
    expect((await admin.from("purchase_orders").select("id").eq("brewery_id", f.brewery.id)).data).toEqual([]);
  });

  it("moves no label stock when a Case is repacked into Four Packs", async () => {
    const f = await fixture();
    const lantern = await seedCatalog(f.brewery.id, { product: "Lantern", sku: "Lantern keg", packageType: "keg", bblPerUnit: 0.5 });
    const labelled = await labelledCases(f, lantern.brandId, 1);
    const shelf = await seedLocation(f.brewery.id);
    await seedMovement(f.brewery.id, { materialId: labelled.labelId, locationId: shelf.id, binId: shelf.binId, qty: 100, createdBy: f.owner.userId });
    await runCommand("record_movement", { skuId: labelled.caseSkuId, locationId: shelf.id, binId: shelf.binId, qty: 1, type: "opening_balance" }, f.owner);

    await runCommand("record_repack", {
      locationId: shelf.id, binId: shelf.binId, parentSkuId: labelled.caseSkuId, parentQty: 1, childSkuId: labelled.fourPackSkuId, childQty: 6,
    }, f.owner);
    expect((await admin.from("material_movements").select("qty, type").eq("material_id", labelled.labelId)).data).toEqual([{ qty: 100, type: "opening_balance" }]);
  });
});

describe("a can lot's cost with labels", () => {
  // costedBatch's beer costs 1,000 cents a barrel, and a Case holds 0.096 bbl:
  // 96 cents of liquid. 24 labels at the typed 8.25 cents add 198; received
  // at 9.5 cents, a different price, they add 228.
  const LIQUID = 96;
  const LABELS = 198;

  async function labelledBatch() {
    const batch = await costedBatch();
    const f = await withLabelVendor(batch.brewery, batch.ctx);
    const labelled = await labelledCases(f, batch.catalog.brandId, 2, "2026-10-03");
    await runCommand("update_packaging_run", { runId: labelled.run.id, occupancyId: batch.brewed.occupancy.id }, f.owner);
    await runCommand("update_packaging_run", { runId: labelled.run.id, startedAt: "2026-10-03T12:00:00Z" }, f.owner);
    /** Closes the two Cases, confirming `used` labels from the batch's bin. */
    async function close(used: number) {
      const plan = await runCommand("get_packaging_close_plan", { runId: labelled.run.id }, f.owner) as { revision: string };
      await runCommand("close_packaging_run", {
        runId: labelled.run.id, planRevision: plan.revision, bblDrawn: 0.192, outputs: [{ skuId: labelled.caseSkuId, qtyActual: 2 }],
        lotCode: "LANTERN-CANS", packagedOn: "2026-10-03", locationId: batch.location.id, binId: batch.location.binId,
        actuals: [{ materialId: labelled.labelId, locationId: batch.location.id, binId: batch.location.binId, lotId: null, used, loss: 0, unused: 0 }],
      }, f.owner);
      const outputs = await admin.from("packaging_run_outputs").select("unit_cost_cents").eq("run_id", labelled.run.id);
      expect(outputs.error).toBeNull();
      expect(outputs.data?.every((output) => output.unit_cost_cents !== null)).toBe(true);
      return Number(outputs.data?.[0].unit_cost_cents);
    }
    const stock = (o: { qty: number; type?: "opening_balance" | "receipt"; unitCostCents?: number }) =>
      seedMovement(f.brewery.id, { materialId: labelled.labelId, locationId: batch.location.id, binId: batch.location.binId, createdBy: f.owner.userId, ...o });
    return { batch, f, labelled, close, stock };
  }

  it("adds the received label price, not the typed one", async () => {
    const t = await labelledBatch();
    await t.stock({ qty: 100, type: "receipt", unitCostCents: 9.5 });
    expect(await t.close(48)).toBeCloseTo(LIQUID + 228, 6);
  });

  it("adds the typed label price for labels counted onto the shelf, never received", async () => {
    const t = await labelledBatch();
    const lines = [{ materialId: t.labelled.labelId, qty: 100 }];
    const where = { locationId: t.batch.location.id, binId: t.batch.location.binId };
    const preview = await runCommand("get_material_count_preview", { ...where, lines }, t.f.owner) as { revision: string };
    await runCommand("record_material_count", { ...where, lines, revision: preview.revision }, t.f.owner);
    expect(await t.close(48)).toBeCloseTo(LIQUID + LABELS, 6);
  });

  it("adds the typed label price for labels received with no price", async () => {
    const t = await labelledBatch();
    await t.stock({ qty: 100, type: "receipt" });
    expect(await t.close(48)).toBeCloseTo(LIQUID + LABELS, 6);
  });

  it("costs the liquid alone when no labels were on hand to use", async () => {
    const t = await labelledBatch();
    expect(await t.close(0)).toBeCloseTo(LIQUID, 6);
  });
});
