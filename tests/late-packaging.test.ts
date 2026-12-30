import { afterEach, beforeAll, expect, it } from "vitest";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import "@/lib/commands/all";
import type { LatePackagingPlan, LatePackagingSource } from "@/lib/mgr/late-packaging";
import { admin, closePgSessions, makeBrewery, makeStaffCtx, seedCatalog, seedLocation, seedMaterial, seedMovement, sql } from "./helpers";
import { closeWithConfirmedMaterials } from "./packaging-fixture";

let breweryId: string;
let owner: Ctx;
let brewer: Ctx;
let bin: { locationId: string; binId: string };
const packagedOn = "2026-09-04";

beforeAll(async () => {
  breweryId = (await makeBrewery()).id;
  owner = await makeStaffCtx(breweryId, "admin");
  brewer = await makeStaffCtx(breweryId, "brewer");
  const location = await seedLocation(breweryId);
  bin = { locationId: location.id, binId: location.binId };
});
afterEach(closePgSessions);

async function vessel() {
  return (await runCommand("upsert_vessel", {
    name: `Tank ${crypto.randomUUID()}`, kind: "fermenter", capacityBbl: 30,
  }, owner) as { id: string }).id;
}

async function brew(volume = 22, tank?: string, day = "2026-09-01", bblPerUnit = 0.5) {
  const name = crypto.randomUUID();
  const { brandId, skuId, formatId } = await seedCatalog(breweryId, { product: name, format: name, packageType: "keg", bblPerUnit });
  const vesselId = tank ?? await vessel();
  const { id: batchId } = await runCommand("schedule_batch", { intendedBrandId: brandId, plannedBbl: volume, plannedOn: day }, brewer) as { id: string };
  const { occupancy } = await runCommand("record_brew_day", {
    batchId, vesselId, brewedOn: day, initialBbl: volume, actuals: [], confirmEmpty: true,
  }, brewer) as { occupancy: { id: string } };
  return { brandId, skuId, formatId, vesselId, batchId, occupancyId: occupancy.id };
}

type Beer = { brandId: string; skuId: string; formatId: string; vesselId: string; batchId: string; occupancyId: string };
type LateInput = { occupancyId: string; brandId: string; outputs: { skuId: string; qtyActual: number }[]; packagedOn: string; lossId?: string };
async function start(beer: Beer, count: number) {
  const { id: runId } = await runCommand("schedule_packaging_run", {
    brandId: beer.brandId, occupancyId: beer.occupancyId, plannedOn: packagedOn, outputs: [{ skuId: beer.skuId, qtyPlanned: count }],
  }, brewer) as { id: string };
  await runCommand("update_packaging_run", { runId, startedAt: new Date().toISOString() }, brewer);
  return runId;
}

function input(beer: Beer, qtyActual: number, lossId?: string) {
  return { occupancyId: beer.occupancyId, brandId: beer.brandId, outputs: [{ skuId: beer.skuId, qtyActual }], packagedOn, lossId };
}
function preview(values: LateInput) {
  return runCommand("get_late_packaging_plan", values, brewer) as Promise<LatePackagingPlan>;
}
async function review(values: LateInput) {
  const plan = await preview(values);
  const submit = { ...values, ...bin, reason: "Found signed keg sheet", lotCode: crypto.randomUUID(),
    reviewKey: plan.reviewKey, confirmLossBbl: values.lossId ? plan.source.lossBbl : undefined, actuals: [] };
  return { plan, submit };
}
function complete(beer: Beer, confirmInTankBbl: number) {
  return runCommand("complete_batch", { batchId: beer.batchId, confirmInTankBbl, completedOn: "2026-09-05" }, brewer) as Promise<{ adjustmentId: string }>;
}
function balance(beer: Beer) {
  return Number(sql(`select bbl from occupancy_volumes where occupancy_id='${beer.occupancyId}'`, true)[0]);
}
function stock(beer: Beer) {
  return Number(sql(`select coalesce(sum(qty),0) from inventory_movements where sku_id='${beer.skuId}'`, true)[0]);
}

it("reconciles an existing run after tank reuse, consuming only reviewed materials, with exact replay", async () => {
  const old = await brew(10);
  const materialId = await seedMaterial(breweryId, { category: "packaging", name: "Keg caps", uom: "each" });
  await admin.from("format_bom").insert({ brewery_id: breweryId, material_id: materialId, format_id: old.formatId, qty_per_unit: 1 }).throwOnError();
  await seedMovement(breweryId, { materialId, ...bin, qty: 50, type: "receipt", createdBy: owner.userId });
  const runId = await start(old, 16);
  await runCommand("release_tank_for_packaging", { occupancyId: old.occupancyId, emptiedOn: packagedOn, confirmInTankBbl: 10 }, brewer);
  const next = await brew(22, old.vesselId, "2026-09-06");
  expect(stock(old)).toBe(0);
  const pending = () => runCommand("list_late_packaging_sources", {}, brewer) as Promise<LatePackagingSource[]>;
  expect(await pending()).toContainEqual(expect.objectContaining({ occupancyId: old.occupancyId, kind: "pending", runId, availableBbl: 10 }));
  await expect(preview({ ...input(old, 18), packagedOn: "2026-09-06" })).rejects.toThrow(/date|day|emptied/i);
  const { plan, submit } = await review(input(old, 18));
  expect(plan).toMatchObject({ addedBbl: 9, revisedLossBbl: 1, revisedYieldPct: 90, planned: [expect.objectContaining({ materialId, qty: 18 })] });
  const payload = { ...submit, actuals: [{ ...bin, materialId, lotId: null, used: 18, loss: 0, unused: 0 }] };
  const request = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
  const result = await runCommand("record_late_packaging", payload, brewer, request);
  expect(result).toMatchObject({ runId, batchId: old.batchId, addedBbl: 9 });
  expect(await runCommand("record_late_packaging", payload, brewer, request)).toEqual(result);
  await expect(runCommand("record_late_packaging", { ...payload, reason: "Different reason" }, brewer, request)).rejects.toThrow(/different payload/);
  await expect(runCommand("record_late_packaging", payload, brewer)).rejects.toThrow(/eligible|pending|available/i);
  expect(await pending()).not.toContainEqual(expect.objectContaining({ occupancyId: old.occupancyId }));
  expect(stock(old)).toBe(18);
  expect(await runCommand("get_packaging_run", { runId }, brewer)).toMatchObject({ counts_correctable: false, materials_correctable: true, outputs: [{ qty_planned: 16, qty_actual: 18 }] });
  expect(sql(`select sum(qty) from material_movements where material_id='${materialId}'`, true).map(Number)).toEqual([32]);
  expect(balance(next)).toBe(22);
  expect(balance(old)).toBe(0);
  expect(await complete(old, 0)).toMatchObject({ residualBbl: 1 });
});

it.each([
  { count: 21, unit: 0.5, increase: 0.5, total: 10.5 },
  { count: 60, unit: 0.16666667, increase: 0.0000002, total: 10.0000002 },
])("requires the exact reviewed measurement increase for $count kegs from a 10 bbl stay", async ({ count, unit, increase, total }) => {
  const beer = await brew(10, undefined, "2026-09-01", unit);
  await runCommand("release_tank_for_packaging", { occupancyId: beer.occupancyId, emptiedOn: packagedOn, confirmInTankBbl: 10 }, brewer);
  const next = await brew(7, beer.vesselId, "2026-09-06");
  const { plan, submit } = await review(input(beer, count));
  expect(plan).toMatchObject({ gainBbl: increase, baselineBbl: total, addedBbl: total, revisedYieldPct: 100, revisedLossBbl: 0 });
  for (const confirmGainBbl of [undefined, 1]) {
    await expect(runCommand("record_late_packaging", { ...submit, confirmGainBbl }, brewer)).rejects.toThrow(/confirm.*increase/i);
  }
  const excessive = await review(input(beer, 200));
  await expect(runCommand("record_late_packaging", { ...excessive.submit, confirmGainBbl: excessive.plan.gainBbl }, brewer)).rejects.toThrow(/will not fit/);
  const payload = { ...submit, confirmGainBbl: increase };
  await expect(runCommand("record_late_packaging", { ...payload, binId: crypto.randomUUID() }, brewer)).rejects.toThrow(/bin/);
  expect(balance(beer)).toBe(10);
  expect(stock(beer)).toBe(0);
  const request = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
  const receipt = await runCommand("record_late_packaging", payload, brewer, request);
  expect(await runCommand("record_late_packaging", payload, brewer, request)).toEqual(receipt);
  await expect(runCommand("record_late_packaging", submit, brewer, request)).rejects.toThrow(/different payload/);
  expect(stock(beer)).toBe(count);
  expect(balance(beer)).toBe(0);
  expect(balance(next)).toBe(7);
  expect(sql(`select bbl from volume_adjustments where occupancy_id='${beer.occupancyId}' and reason='measurement' and occurred_on='${packagedOn}'`, true).map(Number)).toEqual([increase]);
  expect(await complete(beer, 0)).toMatchObject({ residualBbl: 0, adjustmentId: null });
});

it("reconciles unplanned packaging on the first stay even after two more fills", async () => {
  const old = await brew(5);
  await runCommand("release_tank_for_packaging", { occupancyId: old.occupancyId, emptiedOn: packagedOn, confirmInTankBbl: 5 }, brewer);
  const middle = await brew(8, old.vesselId, "2026-09-05");
  await runCommand("release_tank_for_packaging", { occupancyId: middle.occupancyId, emptiedOn: "2026-09-06", confirmInTankBbl: 8 }, brewer);
  const current = await brew(9, old.vesselId, "2026-09-07");
  const { submit } = await review(input(old, 10));
  await runCommand("record_late_packaging", submit, brewer);
  expect(stock(old)).toBe(10);
  expect(balance(middle)).toBe(8);
  expect(balance(current)).toBe(9);
  const today = await runCommand("get_today", {}, brewer);
  expect(today).not.toContainEqual(expect.objectContaining({ subjectId: old.occupancyId }));
  expect(today).toContainEqual(expect.objectContaining({ reason: "packaging_pending", subjectId: middle.occupancyId }));
  expect(await complete(old, 0)).toMatchObject({ residualBbl: 0, adjustmentId: null });
});

it.each([14, 17.5])("adds four half kegs after completion with a previous %s bbl draw, preserving the transfer loss and later occupant", async drawn => {
  const fv = await brew();
  const tank = await vessel();
  const moved = await runCommand("record_cellar_transfer", { fromOccupancyId: fv.occupancyId, toVesselId: tank, volumeBbl: 17.5, transferredOn: "2026-09-02" }, brewer) as { to_occupancy: { id: string } };
  const bt = { ...fv, occupancyId: moved.to_occupancy.id };
  await runCommand("record_cellar_loss", { occupancyId: fv.occupancyId, confirmInTankBbl: 4.5, lostOn: "2026-09-02" }, brewer);
  const runId = await start(bt, 28);
  await closeWithConfirmedMaterials({ runId, ...bin, lotCode: crypto.randomUUID(), packagedOn, bblDrawn: drawn, outputs: input(bt, 28).outputs }, brewer);
  const { adjustmentId } = await complete(bt, 17.5 - drawn);
  const next = await brew(13, tank, "2026-09-06");
  const { plan, submit } = await review(input(bt, 4, adjustmentId));
  expect(plan).toMatchObject({ baselineBbl: 22, packagedBbl: 14, addedBbl: 2, revisedLossBbl: 1.5, source: { kind: "completion", lossBbl: 3.5 } });
  expect(plan.revisedYieldPct).toBeCloseTo(100 * 16 / 22, 1);
  await expect(preview(input(fv, 1, adjustmentId))).rejects.toThrow(/eligible|available/i);
  await expect(preview(input(bt, 8, adjustmentId))).rejects.toThrow(/exceed|available/i);
  await expect(runCommand("record_late_packaging", { ...submit, confirmLossBbl: 2 }, brewer)).rejects.toThrow(/confirm|loss/i);
  await expect(runCommand("record_late_packaging", { ...submit, binId: crypto.randomUUID() }, brewer)).rejects.toThrow(/bin/);
  expect(stock(bt)).toBe(28);
  const result = await runCommand("record_late_packaging", submit, brewer) as { runId: string; lotId: string };
  expect(result.runId).not.toBe(runId);
  expect(stock(bt)).toBe(32);
  expect(balance(next)).toBe(13);
  expect(sql(`select occurred_on,qty,ref from inventory_movements where lot_id='${result.lotId}'`, true)).toEqual([`${packagedOn}|4.00|${result.runId}`]);
  expect(await runCommand("get_brew_day", { batchId: fv.batchId }, brewer)).toMatchObject({
    batch: { closed_at: expect.any(String) }, packagedBbl: 16, writeOffBbl: 1.5,
    lossHistory: { losses: [{ kind: "transfer", bbl: 4.5 }, { kind: "completion", originalBbl: 3.5, bbl: 1.5 }] },
  });
  expect(sql(`select -sum(bbl) from private.report_cellar_removals('${breweryId}','2026-09-01','2026-09-30') where id in (select id from volume_adjustments where occupancy_id='${bt.occupancyId}')`, true).map(Number)).toEqual([1.5]);
  await expect(runCommand("reattribute_loss", { adjustmentId, bbl: 2, classification: "destruction" }, owner)).rejects.toThrow(/remaining loss/);
  await expect(runCommand("record_late_packaging", { ...submit, lotCode: crypto.randomUUID() }, brewer)).rejects.toThrow(/available|review/i);
  expect(await runCommand("get_loss_review", { periodStart: "2026-09-01", periodEnd: "2026-09-30" }, owner))
    .toContainEqual(expect.objectContaining({ adjustment_id: adjustmentId, recovered_bbl: "2.00000000", remaining_bbl: "1.50000000" }));
});

it("keeps fractional-barrel keg recovery exact across multiple late lots", async () => {
  const beer = await brew(1, undefined, "2026-09-01", 0.16666667);
  const { adjustmentId } = await complete(beer, 1);
  const values = input(beer, 1, adjustmentId);
  const first = await review(values);
  await runCommand("record_late_packaging", first.submit, brewer);
  await expect(runCommand("record_late_packaging", { ...first.submit, lotCode: crypto.randomUUID() }, brewer)).rejects.toThrow(/review/i);
  const second = await review(values);
  expect(second.plan.source.lossBbl).toBe(0.83333333);
  await runCommand("record_late_packaging", second.submit, brewer);
  expect(balance(beer)).toBe(0.66666666);
  expect(stock(beer)).toBe(2);
  expect(await runCommand("get_brew_day", { batchId: beer.batchId }, brewer)).toMatchObject({ packagedBbl: 0.33333334, writeOffBbl: 0.66666666 });
});

it("only restores a reviewed source loss; reclassification invalidates the preview and prevents over-allocation", async () => {
  const fv = await brew(10);
  const dest = await vessel();
  await runCommand("record_cellar_transfer", { fromOccupancyId: fv.occupancyId, toVesselId: dest, volumeBbl: 8, transferredOn: "2026-09-02" }, brewer);
  const { adjustmentId } = await runCommand("record_cellar_loss", { occupancyId: fv.occupancyId, confirmInTankBbl: 2, lostOn: packagedOn }, brewer) as { adjustmentId: string };
  const next = await brew(12, fv.vesselId, "2026-09-07");
  const values = input(fv, 2, adjustmentId);
  const { submit } = await review(values);
  await expect(runCommand("record_late_packaging", { ...submit, confirmLossBbl: undefined }, brewer)).rejects.toThrow(/confirm|loss/i);
  await runCommand("reattribute_loss", { adjustmentId, bbl: 0.5, classification: "destruction" }, owner);
  await expect(runCommand("record_late_packaging", submit, brewer)).rejects.toThrow(/changed|review/i);
  await expect(preview(input(fv, 4, adjustmentId))).rejects.toThrow(/exceed|available/i);
  const updated = await review(values);
  expect(updated.plan).toMatchObject({ source: { kind: "transfer", lossBbl: 1.5 }, revisedLossBbl: 0.5 });
  await runCommand("record_late_packaging", updated.submit, brewer);
  expect(balance(next)).toBe(12);
  expect(balance(fv)).toBe(0);
  expect(stock(fv)).toBe(2);
  expect(await runCommand("get_batch_completion_preview", { batchId: fv.batchId }, brewer)).toMatchObject({ packagedBbl: 1, attributedBbl: 1, residualBbl: 8 });
});

it("offers a tank loss once and leaves its unstarted plans alone", async () => {
  const fv = await brew(10);
  const plans: string[] = [];
  for (const count of [4, 6]) {
    plans.push((await runCommand("schedule_packaging_run", {
      brandId: fv.brandId, occupancyId: fv.occupancyId, plannedOn: packagedOn, outputs: [{ skuId: fv.skuId, qtyPlanned: count }],
    }, brewer) as { id: string }).id);
  }
  await runCommand("record_cellar_transfer", { fromOccupancyId: fv.occupancyId, toVesselId: await vessel(), volumeBbl: 8, transferredOn: "2026-09-02" }, brewer);
  const { adjustmentId } = await runCommand("record_cellar_loss", { occupancyId: fv.occupancyId, confirmInTankBbl: 2, lostOn: packagedOn }, brewer) as { adjustmentId: string };
  expect(await runCommand("list_late_packaging_sources", { batchId: fv.batchId }, brewer))
    .toEqual([expect.objectContaining({ kind: "transfer", lossId: adjustmentId, availableBbl: 2, runId: null, runNo: null })]);
  const { submit } = await review(input(fv, 4, adjustmentId));
  const { runId } = await runCommand("record_late_packaging", submit, brewer) as { runId: string };
  expect(plans).not.toContain(runId);
  expect(stock(fv)).toBe(4);
  expect(balance(fv)).toBe(0);
  for (const plan of plans) {
    expect(await runCommand("get_packaging_run", { runId: plan }, brewer)).toMatchObject({ run: { started_at: null, closed_at: null, cancelled_at: null } });
  }
});

it("does not offer the rounding remainder of a fully packaged batch", async () => {
  const beer = await brew(4.667, undefined, "2026-09-01", 0.16666667);
  const runId = await start(beer, 28);
  await closeWithConfirmedMaterials({ runId, ...bin, lotCode: crypto.randomUUID(), packagedOn, bblDrawn: 4.667, outputs: input(beer, 28).outputs }, brewer);
  expect(await complete(beer, 0)).toMatchObject({ residualBbl: 0.00033324, adjustmentId: null });
  expect(await runCommand("list_late_packaging_sources", { batchId: beer.batchId }, brewer)).toEqual([]);
});

it("checks recovered losses only when a stay's dates or batch change, not on every tank write", () => {
  expect(sql("select pg_get_triggerdef(oid) from pg_trigger where tgname='vessel_occupancies_completion_graph'", true)[0])
    .toMatch(/UPDATE OF batch_id, started_at, ended_at ON/);
});

it("refuses wrong brands, fractional kegs, release date mismatches, and a filing after review", async () => {
  const beer = await brew(5);
  const { adjustmentId } = await complete(beer, 5);
  const values = input(beer, 2, adjustmentId);
  await expect(preview(input(beer, 1.5, adjustmentId))).rejects.toThrow(/whole/);
  await expect(preview({ ...values, brandId: crypto.randomUUID() })).rejects.toThrow(/brand/i);
  await expect(preview({ ...values, packagedOn: "2026-08-31" })).rejects.toThrow(/date|day|stay/i);
  const { submit } = await review(values);
  const filing = (await admin.from("report_filings").insert({
    brewery_id: breweryId, jurisdiction: "TTB", period_start: "2026-09-01", period_end: "2026-09-30",
    figures: {}, filed_at: "2026-10-01T12:00:00Z", filed_by: owner.userId,
  }).select("id").single().throwOnError()).data!;
  try {
    await expect(runCommand("record_late_packaging", submit, brewer)).rejects.toThrow(/filed/i);
    expect(stock(beer)).toBe(0);
    expect(await runCommand("get_brew_day", { batchId: beer.batchId }, brewer)).toMatchObject({ writeOffBbl: 5 });
  } finally {
    await admin.from("report_filings").delete().eq("id", filing.id).throwOnError();
  }
});
