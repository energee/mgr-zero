import { closeWithConfirmedMaterials } from "./packaging-fixture";
import { beforeAll, describe, expect, it } from "vitest";
import { admin, insertFixture, makeBrewery, makeStaffCtx, seedCatalog, seedLocation, seedMaterial, seedMovement, sql } from "./helpers";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import "@/lib/commands/all";

type Completion = {
  batchId: string;
  closedAt: string | null;
  baselineBbl: number | string;
  packagedBbl: number | string;
  attributedBbl: number | string;
  residualBbl: number | string;
  thresholdBbl: number | string;
  adjustmentId: string | null;
  inTankBbl: number | string;
  inTankRequiresConfirmation: boolean;
  inTank: { occupancyId: string; vesselId: string; vesselName: string; bbl: number | string }[];
};

let breweryId: string;
let ctx: Ctx;
let owner: Ctx;
let location: { id: string; binId: string };

beforeAll(async () => {
  breweryId = (await makeBrewery()).id;
  ctx = await makeStaffCtx(breweryId, "brewer");
  owner = await makeStaffCtx(breweryId, "admin");
  location = await seedLocation(breweryId);
});

async function brew(initialBbl: number, startedAt = "2026-09-01T00:00:00Z") {
  const { brandId } = await seedCatalog(breweryId, { product: `Batch ${crypto.randomUUID()}` });
  const vessel = await runCommand("upsert_vessel", {
    name: `FV ${crypto.randomUUID()}`, kind: "fermenter", capacityBbl: 100,
  }, owner) as { id: string };
  const batch = await runCommand("schedule_batch", {
    intendedBrandId: brandId, plannedOn: "2026-09-01", plannedBbl: initialBbl,
  }, ctx) as { id: string };
  const day = await runCommand("record_brew_day", { actuals: [], confirmEmpty: true,
    batchId: batch.id, vesselId: vessel.id, initialBbl, brewedOn: "2026-09-01",
  }, ctx) as { occupancy: { id: string } };
  sql(`update vessel_occupancies set started_at = '${startedAt}' where id = '${day.occupancy.id}'`, true);
  return { batchId: batch.id, occupancyId: day.occupancy.id, vesselId: vessel.id, brandId };
}

async function packageBeer(source: Awaited<ReturnType<typeof brew>>, packagedBbl: number, bblDrawn = packagedBbl) {
  const { skuId, formatId } = await seedCatalog(breweryId, {
    product: `Pack ${crypto.randomUUID()}`, sku: `Case ${crypto.randomUUID()}`, bblPerUnit: 0.01,
  });
  await admin.from("batches").update({ intended_brand_id: (await admin.from("skus").select("brand_id").eq("id", skuId).single()).data!.brand_id }).eq("id", source.batchId);
  const qty = packagedBbl / 0.01;
  const run = await runCommand("schedule_packaging_run", {
    brandId: (await admin.from("skus").select("brand_id").eq("id", skuId).single()).data!.brand_id,
    plannedOn: "2026-09-02", occupancyId: source.occupancyId, outputs: [{ skuId, qtyPlanned: qty }],
  }, ctx) as { id: string };
  await runCommand("update_packaging_run", { runId: run.id, startedAt: "2026-09-02T12:00:00Z" }, ctx);
  await closeWithConfirmedMaterials({
    runId: run.id, bblDrawn, outputs: [{ skuId, qtyActual: qty }], lotCode: `LOT-${crypto.randomUUID()}`,
    packagedOn: "2026-09-02", locationId: location.id, binId: location.binId,
  }, ctx);
  return { runId: run.id, formatId };
}

async function sixtels(initialBbl: number) {
  const source = await brew(initialBbl);
  const catalog = await seedCatalog(breweryId, {
    product: `Sixtels ${crypto.randomUUID()}`, sku: "Sixtel", packageType: "keg", bblPerUnit: 0.16666667,
  });
  await admin.from("batches").update({ intended_brand_id: catalog.brandId }).eq("id", source.batchId).throwOnError();
  async function close(qty: number, bblDrawn: number, actor = ctx) {
    const run = await runCommand("schedule_packaging_run", {
      brandId: catalog.brandId, plannedOn: "2026-09-02", occupancyId: source.occupancyId,
      outputs: [{ skuId: catalog.skuId, qtyPlanned: qty }],
    }, actor) as { id: string };
    await runCommand("update_packaging_run", { runId: run.id, startedAt: "2026-09-02T12:00:00Z" }, actor);
    await closeWithConfirmedMaterials({
      runId: run.id, bblDrawn, outputs: [{ skuId: catalog.skuId, qtyActual: qty }],
      lotCode: `SIXTEL-${crypto.randomUUID()}`, packagedOn: "2026-09-02", locationId: location.id, binId: location.binId,
    }, actor);
    return run;
  }
  return { ...source, ...catalog, close };
}

const preview = (batchId: string, actor = ctx) => runCommand("get_batch_completion_preview", { batchId }, actor) as Promise<Completion>;
// Acknowledges whatever volume the preview names, as the form does; a preview that
// refuses (open run, negative residual) leaves no acknowledgement and completion repeats the refusal.
const complete = async (batchId: string, actor = ctx, requestId = crypto.randomUUID(), acknowledge = true) => {
  const reviewed = acknowledge ? await preview(batchId, actor).catch(() => null) : null;
  return runCommand("complete_batch", {
    batchId, ...(reviewed?.inTankRequiresConfirmation ? { confirmInTankBbl: Number(reviewed.inTankBbl) } : {}),
  }, actor, { requestId, correlationId: crypto.randomUUID() }) as Promise<Completion>;
};
const n = (value: number | string) => Number(value);

// A batch can be completed on the day its tank was emptied, entered later, so the next
// brew in that tank keeps its real day. Brews here start 2026-09-01 and are packaged 2026-09-02.
// Kept above the reconciliation tests: one of them re-rates the 0.01 bbl format packageBeer shares.
describe("a completion dated on an earlier day", () => {
  const completeOn = (batchId: string, completedOn: string, confirmInTankBbl: number) =>
    runCommand("complete_batch", { batchId, completedOn, confirmInTankBbl }, ctx) as Promise<Completion>;

  it("ends the tank on that day, so the next brew in it starts the same day", async () => {
    const first = await brew(20);
    // The lot is dated 2026-09-02; the run is closed today, as it is when entered late.
    await packageBeer(first, 2);
    const input = { batchId: first.batchId, completedOn: "2026-09-02", confirmInTankBbl: 18 };
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const saved = await runCommand("complete_batch", input, ctx, execution) as Completion;
    // The day is part of the request: the same request cannot carry another day.
    await expect(runCommand("complete_batch", { ...input, completedOn: "2026-09-03" }, ctx, execution)).rejects.toThrow(/different payload/);

    // The last instant of that day on the brewery's clock.
    expect(sql(`select b.closed_at = ('2026-09-03'::timestamp at time zone w.timezone) - interval '1 microsecond'
      from batches b join breweries w on w.id = b.brewery_id where b.id='${first.batchId}'`, true)).toEqual(["t"]);
    expect(sql(`select ended_at = '${saved.closedAt}' from vessel_occupancies where id='${first.occupancyId}'`, true)).toEqual(["t"]);
    // The write-off is reported on that day, not the day it was entered, so the period the tank left in balances.
    const reportedOn = (start: string, end: string) => sql(
      `select d::text from private.report_cellar_removals('${breweryId}', ${start}, ${end}) where id='${saved.adjustmentId}'`, true);
    expect(reportedOn("'2026-09-01'", "'2026-09-30'")).toEqual(["2026-09-02"]);
    expect(reportedOn("current_date - 1", "current_date + 1")).toEqual([]);

    const next = await runCommand("schedule_batch", { intendedBrandId: first.brandId, plannedOn: "2026-09-02", plannedBbl: 20 }, ctx) as { id: string };
    const day = await runCommand("record_brew_day", { actuals: [], confirmEmpty: true,
      batchId: next.id, vesselId: first.vesselId, initialBbl: 20, brewedOn: "2026-09-02",
    }, ctx) as { occupancy: { id: string } };
    expect(sql(`select started_at = '${saved.closedAt}' from vessel_occupancies where id='${day.occupancy.id}'`, true)).toEqual(["t"]);
  });

  it("previews the brewery's own day, and a completion dated then is recorded as of now", async () => {
    const source = await brew(4);
    const [today] = sql(`select (now() at time zone timezone)::date from breweries where id='${breweryId}'`, true);
    const reviewed = await preview(source.batchId) as Completion & { today: string };
    expect(reviewed.today).toBe(today);
    const saved = await completeOn(source.batchId, reviewed.today, 4);
    expect(sql(`select a.occurred_on is null and a.at = b.closed_at and b.closed_at <= now()
      from batches b join volume_adjustments a on a.id=b.completion_adjustment_id where b.id='${source.batchId}'`, true)).toEqual(["t"]);
    expect(saved.closedAt).not.toBeNull();
  });

  it.each(["brew ingredients", "empty", "later cellar addition"])("checks the day of use for a late-entered brew: %s", async scenario => {
    const materialId = await seedMaterial(breweryId, { name: `Late entry malt ${scenario}`, category: "malt" });
    const source = { materialId, locationId: location.id, binId: location.binId };
    await seedMovement(breweryId, { ...source, qty: 20, createdBy: ctx.userId });
    const [brewedOn, completedOn] = sql(`select (now() at time zone timezone)::date - 7, (now() at time zone timezone)::date - 1
      from breweries where id='${breweryId}'`, true)[0].split("|");
    const vessel = await runCommand("upsert_vessel", { name: `Late entry ${scenario}`, kind: "fermenter", capacityBbl: 10 }, owner) as { id: string };
    const batch = await runCommand("schedule_batch", { plannedOn: brewedOn, plannedBbl: 4 }, ctx) as { id: string };
    const empty = scenario === "empty";
    const { occupancy } = await runCommand("record_brew_day", {
      batchId: batch.id, vesselId: vessel.id, brewedOn, initialBbl: 4,
      actuals: empty ? [] : [{ ...source, stage: "mash", qty: 5 }], confirmEmpty: empty,
    }, ctx) as { occupancy: { id: string } };

    if (scenario === "later cellar addition") {
      await runCommand("record_batch_addition", { occupancyId: occupancy.id, materialId, stage: "fermentation", qty: 1 }, ctx);
      await expect(completeOn(batch.id, completedOn, 4)).rejects.toThrow("the batch has entries after");
      expect(sql(`select ended_at is null from vessel_occupancies where id='${occupancy.id}'`, true)).toEqual(["t"]);
      expect(sql(`select sum(qty) = 14 from material_movements where material_id='${materialId}'`, true)).toEqual(["t"]);
      return;
    }
    const saved = await completeOn(batch.id, completedOn, 4);
    expect(sql(`select ended_at = '${saved.closedAt}', (ended_at at time zone w.timezone)::date
      from vessel_occupancies o join breweries w on w.id=o.brewery_id where o.id='${occupancy.id}'`, true))
      .toEqual([`t|${completedOn}`]);
    expect(sql(`select sum(qty) = ${empty ? 20 : 15}, min(created_at) > '${saved.closedAt}'
      from material_movements where material_id='${materialId}'`, true)).toEqual(["t|t"]);
  });

  it("reviews a dated completion loss in its reporting month, not its recording month", async () => {
    const brewery = await makeBrewery();
    const actor = await makeStaffCtx(brewery.id, "admin");
    const vessel = await runCommand("upsert_vessel", { name: "Dated loss", kind: "fermenter", capacityBbl: 10 }, actor) as { id: string };
    const batch = await runCommand("schedule_batch", { plannedOn: "2026-09-01", plannedBbl: 4 }, actor) as { id: string };
    await runCommand("record_brew_day", {
      batchId: batch.id, vesselId: vessel.id, brewedOn: "2026-09-01", initialBbl: 4, actuals: [], confirmEmpty: true,
    }, actor);
    const saved = await runCommand("complete_batch", { batchId: batch.id, completedOn: "2026-09-02", confirmInTankBbl: 4 }, actor) as Completion;
    const effective = { periodStart: "2026-09-01", periodEnd: "2026-09-30" };
    const [periodStart, periodEnd] = sql(`select concat_ws('|',
      date_trunc('month', a.created_at at time zone w.timezone)::date,
      (date_trunc('month', a.created_at at time zone w.timezone) + interval '1 month - 1 day')::date)
      from volume_adjustments a join breweries w on w.id=a.brewery_id where a.id='${saved.adjustmentId}'`, true)[0].split("|");
    const recorded = { periodStart, periodEnd };
    const review = (range: typeof effective) =>
      runCommand("get_loss_review", range, actor) as Promise<{ adjustment_id: string; remaining_bbl: string }[]>;
    const report = (range: typeof effective) =>
      runCommand("generate_compliance_report", { jurisdiction: "TTB", ...range }, actor) as Promise<{ figures: { cellarRemovals: Record<string, number> } }>;

    expect((await report(effective)).figures.cellarRemovals.loss).toBe(4);
    expect((await report(recorded)).figures.cellarRemovals.loss ?? 0).toBe(0);
    const original = await review(effective);
    expect(original.map(loss => loss.adjustment_id)).toEqual([saved.adjustmentId]);
    expect(Number(original[0].remaining_bbl)).toBe(4);
    expect(await review(recorded)).toEqual([]);

    await runCommand("reattribute_loss", { adjustmentId: saved.adjustmentId, bbl: 1, classification: "destruction" }, actor);
    const reclassified = await review(effective);
    expect(reclassified.map(loss => loss.adjustment_id)).toEqual([saved.adjustmentId]);
    expect(Number(reclassified[0].remaining_bbl)).toBe(3);
    // The reattribution counts on the loss's day, so the month under review changes.
    expect((await report(effective)).figures.cellarRemovals).toMatchObject({ loss: 3, destruction: 1 });
    expect((await report(recorded)).figures.cellarRemovals).toEqual({});

    const file = (period_start: string, period_end: string) => admin.from("report_filings").insert({
      brewery_id: brewery.id, jurisdiction: "TTB", period_start, period_end, figures: {}, filed_at: new Date().toISOString(), filed_by: actor.userId,
    }).throwOnError();
    // A filing that ended before the loss does not count it.
    await file("2026-08-01", "2026-08-31");
    await runCommand("reattribute_loss", { adjustmentId: saved.adjustmentId, bbl: 1, classification: "destruction" }, actor);
    expect((await report(effective)).figures.cellarRemovals).toMatchObject({ loss: 2, destruction: 2 });
    // Once a filed report counts the loss, a reattribution counts in the month it is recorded.
    await file("2026-09-01", "2026-09-30");
    await runCommand("reattribute_loss", { adjustmentId: saved.adjustmentId, bbl: 0.5, classification: "destruction" }, actor);
    expect((await report(effective)).figures.cellarRemovals).toMatchObject({ loss: 2, destruction: 2 });
    expect((await report(recorded)).figures.cellarRemovals).toMatchObject({ loss: -0.5, destruction: 0.5 });
  });

  it("is not held back by a loss on the tank that was reclassified later", async () => {
    const source = await brew(20);
    const lossId = sql(`insert into volume_adjustments (brewery_id, occupancy_id, bbl, reason, removal_class, at, created_by)
      values ('${breweryId}', '${source.occupancyId}', -1, 'loss', 'loss', '2026-09-02T12:00:00Z', '${ctx.userId}') returning id`, true)[0];
    // The two legs are written now, but they change the loss's class, not what the tank held.
    await runCommand("reattribute_loss", { adjustmentId: lossId, bbl: 1, classification: "destruction" }, owner);
    await completeOn(source.batchId, "2026-09-03", 19);
    expect(sql(`select count(*) from batches where id='${source.batchId}' and closed_at is not null`, true)).toEqual(["1"]);
  });

  it("refuses a future day, a day before the tank held the beer, and a day before a later entry", async () => {
    const source = await brew(20);
    await expect(completeOn(source.batchId, "2099-01-01", 20)).rejects.toThrow("a completion cannot be dated in the future");
    await expect(completeOn(source.batchId, "2026-08-30", 20)).rejects.toThrow("the batch was not in its tank on 2026-08-30");
    await packageBeer(source, 2);
    await expect(completeOn(source.batchId, "2026-09-01", 18)).rejects.toThrow("the batch has entries after 2026-09-01");

    const read = await brew(8);
    await runCommand("record_fermentation_reading", { occupancyId: read.occupancyId, at: new Date().toISOString(), gravityPlato: 3 }, ctx);
    await expect(completeOn(read.batchId, "2026-09-03", 8)).rejects.toThrow("the batch has entries after 2026-09-03");
    expect(sql(`select count(*) from batches where id in ('${source.batchId}','${read.batchId}') and closed_at is null`, true)).toEqual(["2"]);
  });

  it("refuses a day before a later blend, volume correction, addition or brew turn", async () => {
    const refused = (batchId: string, inTankBbl: number) =>
      expect(completeOn(batchId, "2026-09-03", inTankBbl)).rejects.toThrow("the batch has entries after 2026-09-03");

    const blended = await brew(20);
    const topUp = await brew(5);
    await runCommand("record_cellar_transfer", { fromOccupancyId: topUp.occupancyId, toVesselId: blended.vesselId, volumeBbl: 5, lossBbl: 0 }, ctx);
    await refused(blended.batchId, 25);

    const corrected = await brew(20);
    const recordId = sql(`select id from brew_records where occupancy_id='${corrected.occupancyId}'`, true)[0];
    await runCommand("correct_brew_record", { recordId, reason: "Dipped the tank", initialBbl: 19, actuals: [], confirmEmpty: true }, ctx);
    await refused(corrected.batchId, 19);

    const salted = await brew(20);
    const salt = await seedMaterial(breweryId, { name: `Salt ${crypto.randomUUID()}`, category: "other" });
    await seedMovement(breweryId, { materialId: salt, locationId: location.id, binId: location.binId, qty: 5, createdBy: ctx.userId });
    await runCommand("record_batch_addition", { occupancyId: salted.occupancyId, materialId: salt, stage: "fermentation", qty: 1 }, ctx);
    await refused(salted.batchId, 20);

    const topped = await brew(20);
    await runCommand("record_brew_day", { actuals: [], confirmEmpty: true,
      batchId: topped.batchId, vesselId: topped.vesselId, initialBbl: 5, brewedOn: "2026-09-05",
    }, ctx);
    await refused(topped.batchId, 25);
  });

  it("refuses a day on or before the end of a filed period", async () => {
    const source = await brew(20);
    const filing = (await admin.from("report_filings").insert({ brewery_id: breweryId, jurisdiction: "TTB", period_start: "2026-09-01",
      period_end: "2026-09-30", figures: {}, filed_at: "2026-10-01T12:00:00Z", filed_by: owner.userId }).select("id").single().throwOnError()).data!;
    try {
      await expect(completeOn(source.batchId, "2026-09-03", 20)).rejects.toThrow("a report is filed for a period ending on or after 2026-09-03");
    } finally {
      await admin.from("report_filings").delete().eq("id", filing.id).throwOnError();
    }
  });
});

describe("batch completion reconciliation", () => {
  it("refuses to write off beer still in a named tank without acknowledgement (#808)", async () => {
    const source = await brew(20);
    await packageBeer(source, 2);
    const tank = (await admin.from("vessels").select("name").eq("id", source.vesselId).single()).data!;
    const reviewed = await preview(source.batchId);
    expect(n(reviewed.inTankBbl)).toBe(18);
    expect(reviewed.inTank).toEqual([{ occupancyId: source.occupancyId, vesselId: source.vesselId, vesselName: tank.name, bbl: 18 }]);

    const requestId = crypto.randomUUID();
    await expect(complete(source.batchId, ctx, requestId, false)).rejects.toMatchObject({ code: "bad_request" });
    await expect(complete(source.batchId, ctx, requestId, false)).rejects.toThrow(`18 bbl in ${tank.name}`);
    expect(sql(`select (closed_at is null)::text from batches where id='${source.batchId}'`, true)).toEqual(["true"]);
    expect(sql(`select (ended_at is null)::text from vessel_occupancies where id='${source.occupancyId}'`, true)).toEqual(["true"]);
    expect(sql(`select count(*) from volume_adjustments where occupancy_id='${source.occupancyId}' and affects_occupancy=false`, true)).toEqual(["0"]);

    expect(reviewed.inTankRequiresConfirmation).toBe(true);
    const confirmed = () => runCommand("complete_batch", { batchId: source.batchId, confirmInTankBbl: 18 }, ctx, { requestId, correlationId: crypto.randomUUID() }) as Promise<Completion>;
    const saved = await confirmed();
    expect(n(saved.residualBbl)).toBe(18);
    expect(await confirmed()).toEqual(saved);
    await expect(complete(source.batchId, ctx, requestId, false)).rejects.toMatchObject({ code: "conflict" });
    expect(sql(`select count(*) from volume_adjustments where occupancy_id='${source.occupancyId}' and affects_occupancy=false`, true)).toEqual(["1"]);
  });

  it("refuses an acknowledgement for a volume other than the one now in tanks (#808)", async () => {
    const source = await brew(20);
    const reviewed = await preview(source.batchId);
    expect(n(reviewed.inTankBbl)).toBe(20);
    // Another session adds beer to the tank after the brewer reviewed 20 bbl.
    insertFixture("volume_adjustments", {
      brewery_id: breweryId, occupancy_id: source.occupancyId, bbl: 2, reason: "measurement", created_by: ctx.userId,
    });
    const requestId = crypto.randomUUID();
    const stale = () => runCommand("complete_batch", { batchId: source.batchId, confirmInTankBbl: 20 }, ctx, { requestId, correlationId: crypto.randomUUID() });
    await expect(stale()).rejects.toThrow(/22 bbl.*not the 20 bbl acknowledged/);
    // An unchanged retry carries the same stale acknowledgement and is refused again.
    await expect(stale()).rejects.toThrow(/not the 20 bbl acknowledged/);
    expect(sql(`select (closed_at is null)::text from batches where id='${source.batchId}'`, true)).toEqual(["true"]);
    expect(sql(`select count(*) from volume_adjustments where occupancy_id='${source.occupancyId}' and affects_occupancy=false`, true)).toEqual(["0"]);
    const saved = await runCommand("complete_batch", { batchId: source.batchId, confirmInTankBbl: 22 }, ctx) as Completion;
    expect(n(saved.residualBbl)).toBe(22);
  });

  it("names every open tank in the write-off confirmation preview (#808)", async () => {
    const source = await brew(20);
    const tank = await runCommand("upsert_vessel", { name: `BT ${crypto.randomUUID()}`, kind: "brite", capacityBbl: 100 }, owner) as { id: string };
    const moved = await runCommand("record_cellar_transfer", { fromOccupancyId: source.occupancyId, toVesselId: tank.id, volumeBbl: 8, lossBbl: 0 }, ctx) as { to_occupancy: { id: string } };
    const reviewed = await preview(source.batchId);
    expect(n(reviewed.inTankBbl)).toBe(20);
    expect(reviewed.inTank).toHaveLength(2);
    expect(reviewed.inTankRequiresConfirmation).toBe(true);
    expect(reviewed.inTank.map((entry) => ({ occupancyId: entry.occupancyId, bbl: n(entry.bbl) }))).toEqual(expect.arrayContaining([
      { occupancyId: source.occupancyId, bbl: 12 },
      { occupancyId: moved.to_occupancy.id, bbl: 8 },
    ]));
    await expect(complete(source.batchId, ctx, crypto.randomUUID(), false)).rejects.toThrow(/20 bbl/);
    expect(sql(`select count(*) from vessel_occupancies where batch_id='${source.batchId}' and ended_at is null`, true)).toEqual(["2"]);
  });

  it("requires acknowledgement at the in-tank threshold but not below it (#808)", async () => {
    const exact = await brew(10);
    await packageBeer(exact, 9.95);
    expect((await preview(exact.batchId)).inTankRequiresConfirmation).toBe(true);
    await expect(complete(exact.batchId, ctx, crypto.randomUUID(), false)).rejects.toThrow(/0\.05 bbl/);
    const below = await brew(10);
    await packageBeer(below, 9.96);
    expect((await preview(below.batchId)).inTankRequiresConfirmation).toBe(false);
    expect((await complete(below.batchId, ctx, crypto.randomUUID(), false)).adjustmentId).toBeNull();
  });

  it("refuses an open packaging run without changing the batch or occupancies", async () => {
    const source = await brew(10);
    await runCommand("schedule_packaging_run", {
      brandId: source.brandId, plannedOn: "2026-09-02", occupancyId: source.occupancyId, outputs: [],
    }, ctx);
    await expect(complete(source.batchId)).rejects.toThrow(/packaging run.*open/i);
    expect(sql(`select (closed_at is null)::text from batches where id='${source.batchId}'`, true)).toEqual(["true"]);
    expect(sql(`select count(*) from volume_adjustments where occupancy_id='${source.occupancyId}' and affects_occupancy=false`, true)).toEqual(["0"]);
  });

  it("writes one exact nonphysical root at the threshold and none below it", async () => {
    const exact = await brew(10);
    await packageBeer(exact, 9.95);
    const atThreshold = await complete(exact.batchId);
    expect(n(atThreshold.residualBbl)).toBe(0.05);
    expect(n(atThreshold.thresholdBbl)).toBe(0.05);
    expect(atThreshold.adjustmentId).toBeTruthy();
    expect(sql(`select bbl||'|'||reason||'|'||removal_class||'|'||affects_occupancy from volume_adjustments where id='${atThreshold.adjustmentId}'`, true)).toEqual(["-0.05000000|loss|loss|false"]);

    const below = await brew(10);
    await packageBeer(below, 9.96);
    const result = await complete(below.batchId);
    expect(n(result.residualBbl)).toBeCloseTo(0.04, 10);
    expect(result.adjustmentId).toBeNull();
  });

  it("get_brew_day reads a completed batch's close and its write-off (#1480)", async () => {
    const lossy = await brew(10);
    const { runId } = await packageBeer(lossy, 8);
    const packagingRuns = [{ id: runId, packaged_on: "2026-09-02", formats: [{ qty_actual: 800, bbl: 8 }] }];
    expect(await runCommand("get_brew_day", { batchId: lossy.batchId }, ctx)).toMatchObject({ batch: { closed_at: null }, writeOffBbl: null, packagedBbl: null });
    expect(await runCommand("list_batch_packaging_runs", { batchId: lossy.batchId }, ctx)).toMatchObject(packagingRuns);
    const saved = await complete(lossy.batchId);
    const day = await runCommand("get_brew_day", { batchId: lossy.batchId }, ctx) as { batch: { closed_at: string }; writeOffBbl: number | null; packagedBbl: number | null };
    expect(new Date(day.batch.closed_at).getTime()).toBe(new Date(saved.closedAt!).getTime());
    expect(day.writeOffBbl).toBe(2);
    // The packaged volume comes from the database's one balance rule, after completion (#1480).
    expect(day.packagedBbl).toBe(8);
    expect(await runCommand("list_batch_packaging_runs", { batchId: lossy.batchId }, ctx)).toMatchObject(packagingRuns);

    const clean = await brew(10);
    await packageBeer(clean, 9.96);
    await complete(clean.batchId);
    expect((await runCommand("get_brew_day", { batchId: clean.batchId }, ctx) as { writeOffBbl: number | null }).writeOffBbl).toBeNull();
  });

  it.each([
    [3.5, "admin"], [5, "warehouse"], [10, "brewer"], [10.5, "admin"], [15, "warehouse"], [20, "brewer"],
  ] as const)("closes %s bbl of whole-tank sixtels as %s without a write-off (#2674)", async (volume, role) => {
    const source = await sixtels(volume);
    const actor = await makeStaffCtx(breweryId, role);
    await source.close(volume * 6, volume, actor);
    const reviewed = await preview(source.batchId);
    expect(n(reviewed.baselineBbl)).toBe(volume);
    expect(n(reviewed.packagedBbl)).toBe(Number((volume * 6 * 0.16666667).toFixed(8)));
    expect(n(reviewed.residualBbl)).toBe(0);
    const saved = await complete(source.batchId);
    expect(saved.adjustmentId).toBeNull();
    expect(saved.closedAt).not.toBeNull();
    expect(sql(`select m.qty = ${volume * 6}, m.bbl = ${volume * 6} * 0.16666667,
      m.bbl / m.qty = 0.16666667 from inventory_movements m
      where m.sku_id='${source.skuId}' and m.type='production_in'`, true)).toEqual(["t|t|t"]);
    expect(sql(`select count(*) from volume_adjustments where occupancy_id='${source.occupancyId}'`, true)).toEqual(["0"]);
  });

  it("closes two runs of 30 sixtels from one 10 bbl batch without a write-off (#2674)", async () => {
    const source = await sixtels(10);
    await source.close(30, 5);
    await source.close(30, 5);
    const saved = await complete(source.batchId);
    expect(n(saved.packagedBbl)).toBe(10.0000002);
    expect(n(saved.residualBbl)).toBe(0);
    expect(saved.adjustmentId).toBeNull();
    expect(sql(`select qty = 30, bbl = 5.00000010 from inventory_movements
      where sku_id='${source.skuId}' and type='production_in'`, true)).toEqual(["t|t", "t|t"]);
  });

  it("corrects a closed run up to a whole tank of sixtels and still refuses an extra keg (#2674)", async () => {
    const source = await sixtels(10);
    const run = await source.close(59, 10);
    const input = {
      runId: run.id, previousCorrectionId: null, reason: "Final sixtel count", bblDrawn: 10,
      outputs: [{ skuId: source.skuId, qtyActual: 60 }], locationId: location.id, binId: location.binId,
    };
    const corrected = await runCommand("correct_packaging_run_outputs", input, ctx) as { correction: { id: string } };
    expect(n((await preview(source.batchId)).packagedBbl)).toBe(10.0000002);
    await expect(runCommand("correct_packaging_run_outputs", {
      ...input, previousCorrectionId: corrected.correction.id, outputs: [{ skuId: source.skuId, qtyActual: 61 }],
    }, ctx)).rejects.toThrow();
    expect(n((await preview(source.batchId)).residualBbl)).toBe(0);
    expect((await complete(source.batchId)).adjustmentId).toBeNull();
  });

  it.each([0, 0.00009999, 0.0001, 0.00010001, 0.0004])(
    "allows only format-rounding shortfalls up to 0.0001 bbl on close: %s (#2674)", async excess => {
      const source = await brew(10);
      const catalog = await seedCatalog(breweryId, {
        product: `Rounding boundary ${crypto.randomUUID()}`, bblPerUnit: 10 + excess,
      });
      await admin.from("batches").update({ intended_brand_id: catalog.brandId }).eq("id", source.batchId).throwOnError();
      const run = await runCommand("schedule_packaging_run", {
        brandId: catalog.brandId, plannedOn: "2026-09-02", occupancyId: source.occupancyId,
        outputs: [{ skuId: catalog.skuId, qtyPlanned: 1 }],
      }, ctx) as { id: string };
      await runCommand("update_packaging_run", { runId: run.id, startedAt: "2026-09-02T12:00:00Z" }, ctx);
      const close = closeWithConfirmedMaterials({
        runId: run.id, bblDrawn: 10, outputs: [{ skuId: catalog.skuId, qtyActual: 1 }],
        lotCode: `BOUNDARY-${crypto.randomUUID()}`, packagedOn: "2026-09-02", locationId: location.id, binId: location.binId,
      }, ctx);
      if (excess > 0.0001) {
        await expect(close).rejects.toThrow(/packaged .* bbl across this batch's runs.*batch had/i);
      } else {
        await close;
        const result = await complete(source.batchId);
        expect(n(result.packagedBbl)).toBe(10 + excess);
        expect(n(result.residualBbl)).toBe(0);
        expect(result.adjustmentId).toBeNull();
      }
    },
  );

  it.each([0.0001, 0.00010001])("uses the same rounding boundary in completion preview: %s (#2674)", async excess => {
    const source = await brew(10);
    await packageBeer(source, 5, 5);
    insertFixture("volume_adjustments", {
      brewery_id: breweryId, occupancy_id: source.occupancyId, bbl: -5 - excess, reason: "measurement", created_by: ctx.userId,
    });
    if (excess > 0.0001) {
      await expect(preview(source.batchId)).rejects.toThrow(/negative.*residual/);
      await expect(complete(source.batchId)).rejects.toThrow(/negative.*residual/);
    } else {
      expect(n((await preview(source.batchId)).residualBbl)).toBe(0);
      expect((await complete(source.batchId)).adjustmentId).toBeNull();
    }
  });

  it("preserves a positive full-precision residual below the rounding allowance (#2674)", async () => {
    const source = await brew(10);
    await packageBeer(source, 9.9999, 10);
    expect(n((await preview(source.batchId)).residualBbl)).toBe(0.0001);
    expect((await complete(source.batchId)).adjustmentId).toBeNull();
  });

  it("refuses the run close that tips the batch's packaged total past its baseline (#499)", async () => {
    const source = await brew(10);
    // Both closes fit draw/tank tolerance; the batch guard still rejects this overage beyond format rounding.
    await packageBeer(source, 5, 5);
    await expect(packageBeer(source, 5.0004, 5)).rejects.toThrow(/packaged .* bbl across this batch's runs.*batch had/i);
    // The refused close rolled back: its run is still open and booked no finished goods.
    expect(sql(`select (r.closed_at is not null)::text || '|' || count(m.id) from packaging_runs r
      join vessel_occupancies o on o.id = r.occupancy_id
      left join packaging_run_outputs po on po.run_id = r.id
      left join inventory_movements m on m.id = po.movement_id
      where o.batch_id='${source.batchId}' group by r.id order by 1`, true)).toEqual(["false|0", "true|1"]);
  });

  it("refuses a negative full-precision residual atomically", async () => {
    const source = await brew(10);
    // Packaging fit when it closed; a measurement since then shrank the baseline under it.
    await packageBeer(source, 5, 5);
    insertFixture("volume_adjustments", {
      brewery_id: breweryId, occupancy_id: source.occupancyId, bbl: -5.01, reason: "measurement", created_by: ctx.userId,
    });
    await expect(complete(source.batchId)).rejects.toThrow(/packaged.*baseline|negative residual/i);
    expect(sql(`select (closed_at is null)::text from batches where id='${source.batchId}'`, true)).toEqual(["true"]);
    expect(sql(`select (ended_at is null)::text from vessel_occupancies where id='${source.occupancyId}'`, true)).toEqual(["true"]);
  });

  it("uses frozen packaged movement BBL rather than current format volume or bbl_drawn", async () => {
    const source = await brew(10);
    const { formatId } = await packageBeer(source, 9.5, 9.6);
    sql(`update formats set bbl_per_unit=0.02 where id='${formatId}'`, true);
    const result = await preview(source.batchId);
    expect(n(result.packagedBbl)).toBe(9.5);
    expect(n(result.residualBbl)).toBe(0.5);
  });

  it("preserves all eight frozen movement decimals in the receipt and root", async () => {
    const source = await brew(1);
    const { skuId } = await seedCatalog(breweryId, {
      product: `Exact ${crypto.randomUUID()}`, sku: `Exact case ${crypto.randomUUID()}`, bblPerUnit: 0.94258065,
    });
    const brandId = (await admin.from("skus").select("brand_id").eq("id", skuId).single()).data!.brand_id;
    await admin.from("batches").update({ intended_brand_id: brandId }).eq("id", source.batchId);
    const run = await runCommand("schedule_packaging_run", {
      brandId, plannedOn: "2026-09-02", occupancyId: source.occupancyId, outputs: [{ skuId, qtyPlanned: 1 }],
    }, ctx) as { id: string };
    await runCommand("update_packaging_run", { runId: run.id, startedAt: "2026-09-02T12:00:00Z" }, ctx);
    await closeWithConfirmedMaterials({
      runId: run.id, bblDrawn: 0.95, outputs: [{ skuId, qtyActual: 1 }], lotCode: `EXACT-${crypto.randomUUID()}`,
      packagedOn: "2026-09-02", locationId: location.id, binId: location.binId,
    }, ctx);
    const result = await complete(source.batchId);
    expect(String(result.residualBbl)).toBe("0.05741935");
    expect(sql(`select (-bbl)::text from volume_adjustments where id='${result.adjustmentId}'`, true)).toEqual(["0.05741935"]);
  });

  it("cancels same-batch transfers, owns cross-batch boundaries, and includes prior loss and signed physical adjustments", async () => {
    const source = await brew(10);
    const empty = await runCommand("upsert_vessel", { name: `BT ${crypto.randomUUID()}`, kind: "brite", capacityBbl: 100 }, owner) as { id: string };
    const moved = await runCommand("record_cellar_transfer", {
      fromOccupancyId: source.occupancyId, toVesselId: empty.id, volumeBbl: 4, lossBbl: 0.2,
    }, ctx) as { to_occupancy: { id: string } };
    insertFixture("volume_adjustments", [
      { brewery_id: breweryId, occupancy_id: source.occupancyId, bbl: 1, reason: "gain", created_by: ctx.userId },
      { brewery_id: breweryId, occupancy_id: moved.to_occupancy.id, bbl: -0.5, reason: "measurement", created_by: ctx.userId },
    ]);
    const same = await preview(source.batchId);
    expect(n(same.baselineBbl)).toBe(10.5);
    expect(n(same.attributedBbl)).toBe(0.2);
    expect(n(same.residualBbl)).toBe(10.3);

    const receiving = await brew(5);
    await runCommand("record_cellar_transfer", {
      fromOccupancyId: moved.to_occupancy.id, toVesselId: receiving.vesselId, volumeBbl: 2, lossBbl: 0.1,
    }, ctx);
    expect(n((await preview(source.batchId)).baselineBbl)).toBe(8.5);
    expect(n((await preview(source.batchId)).attributedBbl)).toBe(0.3);
    expect(n((await preview(receiving.batchId)).baselineBbl)).toBe(7);
  });

  it("does not subtract the completion root from occupancy volume and closes every scoped occupancy at one valid time", async () => {
    const future = "2099-01-02T03:04:05Z";
    const source = await brew(10, future);
    const empty = await runCommand("upsert_vessel", { name: `Future BT ${crypto.randomUUID()}`, kind: "brite", capacityBbl: 100 }, owner) as { id: string };
    const moved = await runCommand("record_cellar_transfer", {
      fromOccupancyId: source.occupancyId, toVesselId: empty.id, volumeBbl: 4, lossBbl: 0,
    }, ctx) as { to_occupancy: { id: string } };
    sql(`update vessel_occupancies set started_at='${future}' where id='${moved.to_occupancy.id}'`, true);
    const result = await complete(source.batchId);
    expect(n(result.residualBbl)).toBe(10);
    const rows = sql(`select ended_at::text from vessel_occupancies where batch_id='${source.batchId}' order by id`, true);
    expect(new Set(rows).size).toBe(1);
    expect(new Date(rows[0]).getTime()).toBeGreaterThanOrEqual(new Date(future).getTime());
    expect(sql(`select bbl from occupancy_volumes where occupancy_id='${moved.to_occupancy.id}'`, true)).toEqual(["4.000"]);
  });

  it("replays exactly, refuses a fresh completion, and denies wrong roles and tenants without residue", async () => {
    const source = await brew(2);
    const requestId = crypto.randomUUID();
    // A retry resends the original acknowledgement; it does not re-review the closed batch.
    const send = () => runCommand("complete_batch", { batchId: source.batchId, confirmInTankBbl: 2 }, ctx, { requestId, correlationId: crypto.randomUUID() });
    const first = await send();
    expect(await send()).toEqual(first);
    await expect(complete(source.batchId)).rejects.toThrow(/already completed/i);
    const sales = await makeStaffCtx(breweryId, "sales");
    await expect(preview(source.batchId, sales)).rejects.toMatchObject({ code: "permission_denied" });
    const foreign = await makeStaffCtx((await makeBrewery()).id, "admin");
    await expect(preview(source.batchId, foreign)).rejects.toThrow(/batch not found/i);
  });

  it("permits only one of two fresh concurrent completions", async () => {
    const source = await brew(1);
    const outcomes = await Promise.allSettled([complete(source.batchId), complete(source.batchId)]);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.status === "rejected")).toHaveLength(1);
    expect(sql(`select count(*) from volume_adjustments where brewery_id='${breweryId}' and occupancy_id='${source.occupancyId}' and affects_occupancy=false`, true)).toEqual(["1"]);
  });

  it("refuses absent, unbrewed, and occupancy-less brewed batches without residue", async () => {
    const before = sql(`select count(*) from volume_adjustments where brewery_id='${breweryId}'`, true);
    await expect(preview(crypto.randomUUID())).rejects.toThrow(/batch not found/i);
    const unbrewed = await runCommand("schedule_batch", {
      plannedOn: "2026-09-04", plannedBbl: 1,
    }, ctx) as { id: string };
    await expect(preview(unbrewed.id)).rejects.toThrow(/not been brewed/i);
    sql(`update batches set brewed_on='2026-09-04' where id='${unbrewed.id}'`, true);
    await expect(complete(unbrewed.id)).rejects.toThrow(/no authoritative occupancy/i);
    expect(sql(`select count(*) from volume_adjustments where brewery_id='${breweryId}'`, true)).toEqual(before);
    expect(sql(`select closed_at is null from batches where id='${unbrewed.id}'`, true)).toEqual(["t"]);
  });

  it("lists and completes a brewed batch whose only occupancy was closed by a full cross-batch transfer", async () => {
    const source = await brew(1);
    const receiving = await brew(1);
    await runCommand("record_cellar_transfer", {
      fromOccupancyId: source.occupancyId, toVesselId: receiving.vesselId, volumeBbl: 0.9, lossBbl: 0.1,
    }, ctx);
    expect(sql(`select (ended_at is not null)::text from vessel_occupancies where id='${source.occupancyId}'`, true)).toEqual(["true"]);

    const listed = await runCommand("list_batches", {}, ctx) as { id: string; brewed_on: string | null; closed_at: string | null }[];
    expect(listed.find((batch) => batch.id === source.batchId)).toMatchObject({ brewed_on: "2026-09-01", closed_at: null });
    const result = await preview(source.batchId);
    expect(n(result.residualBbl)).toBe(0);
    expect((await complete(source.batchId)).adjustmentId).toBeNull();

    const after = await runCommand("list_batch_history", { status: "completed" }, ctx) as { rows: { id: string; closed_at: string | null }[] };
    expect(after.rows.find((batch) => batch.id === source.batchId)?.closed_at).not.toBeNull();
  });

  it("list_batch_history gives a completed batch its first and last gravity readings", async () => {
    const source = await brew(0.01);
    for (const [at, gravityPlato] of [["2026-09-01T12:00:00Z", 15], ["2026-09-03T12:00:00Z", 5]] as const) {
      await runCommand("record_fermentation_reading", { occupancyId: source.occupancyId, at, tempF: 65, gravityPlato }, ctx);
    }
    // A later reading with no gravity is not the final gravity.
    await runCommand("record_fermentation_reading", { occupancyId: source.occupancyId, at: "2026-09-04T12:00:00Z", tempF: 40 }, ctx);
    await complete(source.batchId);
    const completed = await runCommand("list_batch_history", { status: "completed" }, ctx) as { rows: { id: string }[] };
    expect(completed.rows.find((batch) => batch.id === source.batchId)).toMatchObject({ og_reading: { gravity_plato: 15 }, fg_reading: { gravity_plato: 5 } });
    const cancelled = await runCommand("list_batch_history", { status: "cancelled" }, ctx) as { rows: object[] };
    for (const row of cancelled.rows) expect(row).not.toHaveProperty("fg_reading");
  });

  // #431: a lossless full transfer leaves a zero baseline (1 in − 1 out). That is
  // a batch with nothing left to account for, not an error, so it must close.
  it("completes a batch whose whole volume moved losslessly into another batch's tank (zero baseline)", async () => {
    const source = await brew(1);
    const receiving = await brew(1);
    await runCommand("record_cellar_transfer", {
      fromOccupancyId: source.occupancyId, toVesselId: receiving.vesselId, volumeBbl: 1, lossBbl: 0,
    }, ctx);

    const result = await preview(source.batchId);
    expect(n(result.baselineBbl)).toBe(0);
    expect(n(result.residualBbl)).toBe(0);
    const completed = await complete(source.batchId);
    expect(completed.adjustmentId).toBeNull();
    expect(completed.closedAt).toBeTruthy();
    expect(sql(`select count(*)::text from volume_adjustments a join vessel_occupancies o on o.id = a.occupancy_id
      where o.batch_id='${source.batchId}'`, true)).toEqual(["0"]);
  });
});

describe("completion root structure and privileges", () => {
  it("rejects non-finite and ninth-decimal adjustment BBL and direct app/service writes", async () => {
    const source = await brew(1);
    for (const bbl of ["NaN", "Infinity", "-Infinity", "0.000000001"]) {
      expect(() => insertFixture("volume_adjustments", {
        brewery_id: breweryId, occupancy_id: source.occupancyId, bbl, reason: "gain", created_by: ctx.userId,
      })).toThrow(/23514/);
    }
    expect((await ctx.db.from("volume_adjustments").insert({ brewery_id: breweryId, occupancy_id: source.occupancyId, bbl: 1, reason: "gain", created_by: ctx.userId })).error).not.toBeNull();
    expect((await admin.from("volume_adjustments").insert({ brewery_id: breweryId, occupancy_id: source.occupancyId, bbl: 1, reason: "gain", created_by: ctx.userId })).error).not.toBeNull();
    expect(sql(`select bool_and(not has_function_privilege('service_role', p.oid, 'execute'))::text
      from pg_proc p where p.oid in (
        'private.lock_cellar_workflow(uuid)'::regprocedure,
        'private.batch_completion_calculation(uuid,uuid)'::regprocedure,
        'private.enforce_cellar_removal()'::regprocedure,
        'private.enforce_completion_adjustment_graph()'::regprocedure
      )`, true)).toEqual(["true"]);
  });

  it("allows ordinary physical adjustments but rejects standalone nonphysical rows and invalid completion pointers at commit", async () => {
    const source = await brew(1);
    expect(insertFixture("volume_adjustments", {
      brewery_id: breweryId, occupancy_id: source.occupancyId, bbl: "0.12345678", reason: "gain", affects_occupancy: true, created_by: ctx.userId,
    })).toHaveLength(1);
    expect(() => sql(`begin; insert into volume_adjustments(brewery_id,occupancy_id,bbl,reason,removal_class,affects_occupancy,created_by) values('${breweryId}','${source.occupancyId}',-0.1,'loss','loss',false,'${ctx.userId}'); commit`, true, "sqlstate")).toThrow();
    const physical = insertFixture<{ id: string }>("volume_adjustments", {
      brewery_id: breweryId, occupancy_id: source.occupancyId, bbl: -0.1, reason: "loss", removal_class: "loss", affects_occupancy: true, created_by: ctx.userId,
    })[0];
    expect(() => sql(`begin; update batches set completion_adjustment_id='${physical.id}' where id='${source.batchId}'; commit`, true, "sqlstate")).toThrow();
  });

  it("validates both sides when a valid root pointer is removed or repointed", async () => {
    const source = await brew(1);
    const completed = await complete(source.batchId);
    expect(completed.adjustmentId).toBeTruthy();
    expect(() => sql(`begin; update batches set completion_adjustment_id=null where id='${source.batchId}'; commit`, true, "sqlstate")).toThrow();

    const other = await brew(1);
    expect(() => sql(`begin;
      update batches set completion_adjustment_id=null where id='${source.batchId}';
      update batches set closed_at=now(), completion_adjustment_id='${completed.adjustmentId}' where id='${other.batchId}';
      commit`, true, "sqlstate")).toThrow();
    expect(sql(`select completion_adjustment_id::text from batches where id='${source.batchId}'`, true)).toEqual([completed.adjustmentId!]);
  });

  it("rejects service-role reparenting of a completed root occupancy and rolls the row back", async () => {
    const ordinary = await brew(1);
    const ordinaryTarget = await brew(1);
    // A brewed occupancy can never change batch: its brew record names
    // (occupancy, batch) through a composite FK (readings-on-batch).
    expect((await admin.from("vessel_occupancies").update({ batch_id: ordinaryTarget.batchId }).eq("id", ordinary.occupancyId)).error?.code)
      .toBe("23503");

    const source = await brew(1);
    expect((await complete(source.batchId)).adjustmentId).toBeTruthy();
    const other = await brew(1);

    const changed = await admin.from("vessel_occupancies").update({ batch_id: other.batchId }).eq("id", source.occupancyId);
    expect(changed.error).not.toBeNull();
    expect((await admin.from("vessel_occupancies").select("batch_id").eq("id", source.occupancyId).single()).data?.batch_id)
      .toBe(source.batchId);
  });

  it("requires explicit valid tax/state branches and derives Taproom tax from system identity", async () => {
    const source = await brew(1);
    for (const row of [
      { bbl: -0.1, reason: "loss", removal_class: "sample" },
      { bbl: -0.1, reason: "loss", removal_class: "loss", dest_state: "PA" },
      { bbl: -0.1, reason: "measurement", removal_class: "loss" },
    ]) expect(() => insertFixture("volume_adjustments", {
      brewery_id: breweryId, occupancy_id: source.occupancyId, created_by: ctx.userId, ...row,
    })).toThrow(/23514/);

    sql(`update sale_channels set name='Renamed room', tax_treatment='research' where brewery_id='${breweryId}' and system_code='taproom'`, true);
    const taproom = insertFixture<{ tax_treatment: string }>("volume_adjustments", {
      brewery_id: breweryId, occupancy_id: source.occupancyId, bbl: -0.1, reason: "loss",
      removal_class: "taproom", tax_treatment: "taxable", created_by: ctx.userId,
    })[0];
    expect(taproom.tax_treatment).toBe("research");
  });
});

// #759: Cellar offers Complete batch only for brewed, unclosed batches. The
// page used to read every batch ever and filter; `open` asks Postgres instead.
describe("list_batches open", () => {
  it("returns only brewed batches that are not yet completed", async () => {
    const live = await brew(1);
    const done = await brew(1);
    await complete(done.batchId);
    const planned = await runCommand("schedule_batch", { plannedOn: "2026-09-05", plannedBbl: 1 }, ctx) as { id: string };

    const open = await runCommand("list_batches", { open: true }, ctx) as { id: string; brewed_on: string | null; closed_at: string | null }[];
    const ids = open.map(b => b.id);
    expect(ids).toContain(live.batchId);
    expect(ids).not.toContain(done.batchId);
    expect(ids).not.toContain(planned.id);
    expect(open.every(b => b.brewed_on !== null && b.closed_at === null)).toBe(true);
    const unfinished = (await runCommand("list_batches", {}, ctx) as { id: string }[]).map(b => b.id);
    expect(unfinished).toEqual(expect.arrayContaining([live.batchId, planned.id]));
    expect(unfinished).not.toContain(done.batchId);
  });
});
