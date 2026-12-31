// A batch split: record_cellar_transfer with toBatchId starts a planned batch
// in an empty tank from part of another batch (docs/plans/batch-split.md).
import { closeWithConfirmedMaterials } from "./packaging-fixture";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import { admin, makeBrewery, makeStaffCtx, seedCatalog, seedLocation, seedMaterial, seedMovement, sql } from "./helpers";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import "@/lib/commands/all";
import { batchesFromQuery, type BatchListRow } from "@/lib/mgr/batches-view";
import { brewedAsPlanned, brewPlanActuals, canRecordBrewDay, currentBrewRecords, type BrewMaterialSource, type BrewPlan, type BrewRecordView } from "@/lib/mgr/brew-day-view";
import type { RecipeOutcome } from "@/lib/mgr/recipe-view";
import { batchLabel } from "@/lib/mgr/doc-no";
import { splitRecipe, type BatchTransfer, type SplitRecipeChoice } from "@/lib/mgr/cellar-transfer-view";
import { BatchTransfers } from "@/components/mgr/views/batch-transfers";
import { BrewDayView } from "@/components/mgr/views/brew-day";

type Transfer = {
  transfer: { id: string; at: string };
  to_occupancy: { id: string; batch_id: string };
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

const tank = () => runCommand("upsert_vessel", {
  name: `FV ${crypto.randomUUID()}`, kind: "fermenter", capacityBbl: 100,
}, owner) as Promise<{ id: string }>;

async function plan(actor = ctx) {
  const catalog = await seedCatalog(actor.breweryId, {
    product: `Brand ${crypto.randomUUID()}`, sku: `Case ${crypto.randomUUID()}`, bblPerUnit: 0.01,
  });
  const batch = await runCommand("schedule_batch", {
    intendedBrandId: catalog.brandId, plannedOn: "2026-09-01", plannedBbl: 20,
  }, actor) as { id: string };
  return { batchId: batch.id, ...catalog };
}

async function brew(initialBbl = 20, actuals: object[] = []) {
  const planned = await plan();
  const vessel = await tank();
  const day = await runCommand("record_brew_day", { actuals, confirmEmpty: !actuals.length,
    batchId: planned.batchId, vesselId: vessel.id, initialBbl, brewedOn: "2026-09-01",
  }, ctx) as { occupancy: { id: string } };
  return { ...planned, occupancyId: day.occupancy.id, vesselId: vessel.id };
}

const transfer = (fromOccupancyId: string, toVesselId: string, volumeBbl: number, toBatchId?: string) =>
  runCommand("record_cellar_transfer", { fromOccupancyId, toVesselId, volumeBbl, lossBbl: 0, toBatchId }, ctx) as Promise<Transfer>;

const baseline = async (batchId: string) =>
  Number((await runCommand("get_batch_completion_preview", { batchId }, ctx) as { baselineBbl: number | string }).baselineBbl);

const brewedOn = (batchId: string) => sql(`select coalesce(brewed_on::text, 'null') from batches where id='${batchId}'`, true)[0];

describe("batch split by cellar transfer", () => {
  describe.each(["same", "planned", "new"] as const)("stored transfer precision into %s batch", (destination) => {
    it.each([
      [9.4994, 0.5006, 9.499, 0.501, true],
      [9.4995, 0.5005, 9.5, 0.501, false],
      [9.4996, 0.5004, 9.5, 0.5, true],
      [9.4995, 0.5, 9.5, 0.5, true],
      [9.49949, 0.50102, 9.499, 0.501, false],
    ])("conserves volume or atomically refuses movement %s plus loss %s", async (volumeBbl, lossBbl, storedMoving, storedLoss, accepted) => {
      const source = await brew(10);
      const empty = await tank();
      const target = destination === "planned" ? await plan() : null;
      const beforeBatches = sql(`select count(*) from batches where brewery_id='${breweryId}'`, true);
      const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
      const command = destination === "new" ? "split_batch" : "record_cellar_transfer";
      const input = {
        fromOccupancyId: source.occupancyId, toVesselId: empty.id, volumeBbl, lossBbl,
        ...(destination === "new" ? { intendedBrandId: source.brandId } : { toBatchId: target?.batchId }),
      };
      const send = () => runCommand(command, input, ctx, execution);
      if (!accepted) {
        await expect(send()).rejects.toThrow(/only .* bbl in that vessel/);
        expect(sql(`select bbl from occupancy_volumes where occupancy_id='${source.occupancyId}'`, true).map(Number)).toEqual([10]);
        expect(sql(`select ended_at is null from vessel_occupancies where id='${source.occupancyId}'`, true)).toEqual(["t"]);
        expect(sql(`select count(*) from transfers where from_occupancy_id='${source.occupancyId}'`, true)).toEqual(["0"]);
        expect(sql(`select count(*) from volume_adjustments where occupancy_id='${source.occupancyId}'`, true)).toEqual(["0"]);
        expect(sql(`select count(*) from vessel_occupancies where vessel_id='${empty.id}'`, true)).toEqual(["0"]);
        expect(sql(`select count(*) from batches where brewery_id='${breweryId}'`, true)).toEqual(beforeBatches);
        if (target) expect(brewedOn(target.batchId)).toBe("null");
        expect(sql(`select count(*) from private.command_requests where request_id='${execution.requestId}'`, true)).toEqual(["0"]);
        return;
      }
      const moved = await send() as Transfer & { transfer: { bbl: number }; from_occupancy: { ended_at: string | null } };
      expect(Number(moved.transfer.bbl)).toBe(storedMoving);
      expect(moved.from_occupancy.ended_at).not.toBeNull();
      expect(sql(`select bbl from occupancy_volumes where occupancy_id='${source.occupancyId}'`, true).map(Number)).toEqual([0]);
      expect(sql(`select bbl from occupancy_volumes where occupancy_id='${moved.to_occupancy.id}'`, true).map(Number)).toEqual([storedMoving]);
      expect(sql(`select -bbl from volume_adjustments where occupancy_id='${source.occupancyId}' and reason='loss'`, true).map(Number)).toEqual([storedLoss]);
      expect(await send()).toEqual(moved);
      await expect(runCommand(command, { ...input, lossBbl: lossBbl + 0.00001 }, ctx, execution)).rejects.toMatchObject({ code: "conflict" });
      const reviewed = await runCommand("get_batch_completion_preview", { batchId: source.batchId }, ctx) as {
        residualBbl: number; attributedBbl: number; inTankBbl: number; inTankRequiresConfirmation: boolean;
      };
      expect(Number(reviewed.residualBbl)).toBe(destination === "same" ? storedMoving : 0);
      expect(Number(reviewed.attributedBbl)).toBe(storedLoss);
      const closed = await runCommand("complete_batch", {
        batchId: source.batchId,
        ...(reviewed.inTankRequiresConfirmation ? { confirmInTankBbl: Number(reviewed.inTankBbl) } : {}),
      }, ctx) as { closedAt: string };
      expect(closed.closedAt).toBeTruthy();
    });
  });

  it("starts the planned batch in the empty tank and moves the volume between the two balances", async () => {
    const source = await brew(20);
    const target = await plan();
    const empty = await tank();

    const moved = await transfer(source.occupancyId, empty.id, 8, target.batchId);

    expect(moved.to_occupancy.batch_id).toBe(target.batchId);
    expect(sql(`select count(*) from vessel_occupancies where vessel_id='${empty.id}' and batch_id='${target.batchId}' and ended_at is null`, true)).toEqual(["1"]);
    // The transfer's date in the brewery's time zone.
    expect(brewedOn(target.batchId)).toBe(sql(
      `select ('${moved.transfer.at}'::timestamptz at time zone timezone)::date::text from breweries where id='${breweryId}'`, true)[0]);
    expect(await baseline(source.batchId)).toBe(12);
    expect(await baseline(target.batchId)).toBe(8);
  });

  it("without toBatchId a transfer into an empty tank continues the source batch", async () => {
    const source = await brew(20);
    const empty = await tank();
    const moved = await transfer(source.occupancyId, empty.id, 8);
    expect(moved.to_occupancy.batch_id).toBe(source.batchId);
    expect(await baseline(source.batchId)).toBe(20);
  });

  it("refuses a destination that already holds beer", async () => {
    const source = await brew(20);
    const occupied = await brew(5);
    const target = await plan();
    await expect(transfer(source.occupancyId, occupied.vesselId, 8, target.batchId))
      .rejects.toThrow("another batch can only start in an empty vessel");
    expect(brewedOn(target.batchId)).toBe("null");
    expect(sql(`select count(*) from transfers where from_occupancy_id='${source.occupancyId}'`, true)).toEqual(["0"]);
  });

  it("refuses a batch that is brewed, closed, cancelled, the source's own, or another brewery's", async () => {
    const source = await brew(20);
    const empty = await tank();
    const refused = "only an unstarted planned batch can start from a transfer";

    const brewed = await brew(5);
    await expect(transfer(source.occupancyId, empty.id, 8, brewed.batchId)).rejects.toThrow(refused);

    const closed = await brew(5);
    await runCommand("complete_batch", { batchId: closed.batchId, confirmInTankBbl: 5 }, ctx);
    await expect(transfer(source.occupancyId, empty.id, 8, closed.batchId)).rejects.toThrow(refused);

    const cancelled = await plan();
    await runCommand("cancel_batch", { batchId: cancelled.batchId }, ctx);
    await expect(transfer(source.occupancyId, empty.id, 8, cancelled.batchId)).rejects.toThrow(refused);

    await expect(transfer(source.occupancyId, empty.id, 8, source.batchId)).rejects.toThrow(refused);

    const foreign = await plan(await makeStaffCtx((await makeBrewery()).id, "brewer"));
    await expect(transfer(source.occupancyId, empty.id, 8, foreign.batchId)).rejects.toThrow();
    expect(brewedOn(foreign.batchId)).toBe("null");

    expect(sql(`select count(*) from vessel_occupancies where vessel_id='${empty.id}'`, true)).toEqual(["0"]);
  });

  it("packages the split batch under its own brand and traces the lot to both batches", async () => {
    const source = await brew(20);
    const target = await plan();
    const empty = await tank();
    const moved = await runCommand("record_cellar_transfer", {
      fromOccupancyId: source.occupancyId, toVesselId: empty.id, volumeBbl: 8, toBatchId: target.batchId, transferredOn: "2026-09-02",
    }, ctx) as Transfer;

    const run = await runCommand("schedule_packaging_run", {
      brandId: target.brandId, plannedOn: "2026-09-02", occupancyId: moved.to_occupancy.id,
      outputs: [{ skuId: target.skuId, qtyPlanned: 100 }],
    }, ctx) as { id: string };
    await runCommand("update_packaging_run", { runId: run.id, startedAt: new Date().toISOString() }, ctx);
    await closeWithConfirmedMaterials({
      runId: run.id, bblDrawn: 1, outputs: [{ skuId: target.skuId, qtyActual: 100 }], lotCode: `LOT-${crypto.randomUUID()}`,
      packagedOn: "2026-09-02", locationId: location.id, binId: location.binId,
    }, ctx);
    const lot = (await admin.from("lots").select("id, brand_id").eq("packaging_run_id", run.id).single()).data!;
    expect(lot.brand_id).toBe(target.brandId);
    expect(target.brandId).not.toBe(source.brandId);

    const sources = await owner.db.rpc("trace_lot_sources", { p_brewery: breweryId, p_lot: lot.id });
    expect(sources.error).toBeNull();
    const traced = sources.data as unknown as { batches: { id: string }[] };
    expect(traced.batches.map(batch => batch.id).sort()).toEqual([source.batchId, target.batchId].sort());

    const lots = await owner.db.rpc("trace_batch_lots", { p_brewery: breweryId, p_batch: source.batchId });
    expect(lots.error).toBeNull();
    expect(lots.data?.map(row => row.id)).toContain(lot.id);
  });
});

// A split batch is brewed (brewed_on, an open tank) with no brew record. These are the reads its pages run.
describe("a split batch on its own pages", () => {
  type BrewDay = { batch: { batch_no: number; brewed_on: string | null; closed_at: string | null; planned_bbl: number; planned_on: string };
    startedFrom: { batch_id: string; batch_no: number; brand_name: string | null; bbl: number; at: string } | null;
    occupancy: { id: string; vessel_id: string; vessel_name: string; initial_bbl: number } | null };
  type PlanRead = { plan: BrewPlan; sources: BrewMaterialSource[]; pulls: unknown[] };
  type Preview = { baselineBbl: number | string; inTankBbl: number | string; inTankRequiresConfirmation: boolean };

  let recipeId: string;
  let split: { batchId: string; occupancyId: string; vesselId: string; at: string };
  let sourceBatchId: string;
  let ordinaryBatchId: string;
  const sourceBrand = `Source ${crypto.randomUUID()}`;
  const brewDay = (batchId: string) => runCommand("get_brew_day", { batchId }, ctx) as Promise<BrewDay>;
  const outcomes = async () => (await runCommand("get_recipe_outcomes", { recipeId }, ctx) as { batches: RecipeOutcome[] }).batches.map(row => row.batchId);

  beforeAll(async () => {
    const malt = await seedMaterial(breweryId, { name: `Malt ${crypto.randomUUID()}`, category: "malt", extractPotential: 1.037 });
    recipeId = (await runCommand("create_recipe", { name: `Recipe ${crypto.randomUUID()}` }, ctx) as { id: string }).id;
    const version = await runCommand("create_recipe_version", {
      recipeId, brewhouseEfficiency: 0.75, yeastAttenuation: 0.78,
      mashSchedule: [{ name: "Rest", kind: "infusion", tempF: 152, minutes: 60 }], ingredients: [{ materialId: malt, perBblQty: 60, stage: "mash" }],
    }, ctx) as { id: string };
    const { brandId } = await seedCatalog(breweryId, { product: sourceBrand, sku: `Case ${crypto.randomUUID()}` });
    /** A batch of the recipe, brewed into its own tank. */
    const brewRecipe = async (initialBbl: number) => {
      const batch = await runCommand("schedule_batch", { intendedBrandId: brandId, recipeVersionId: version.id, plannedOn: "2026-09-01", plannedBbl: initialBbl }, ctx) as { id: string };
      const day = await runCommand("record_brew_day", { actuals: [], confirmEmpty: true,
        batchId: batch.id, vesselId: (await tank()).id, initialBbl, brewedOn: "2026-09-01" }, ctx) as { occupancy: { id: string } };
      return { batchId: batch.id, occupancyId: day.occupancy.id };
    };
    const source = await brewRecipe(20);
    sourceBatchId = source.batchId;
    ordinaryBatchId = (await brewRecipe(5)).batchId;
    const target = await runCommand("schedule_batch", { recipeVersionId: version.id, plannedOn: "2026-09-01", plannedBbl: 8 }, ctx) as { id: string };
    const empty = await tank();
    const moved = await transfer(source.occupancyId, empty.id, 8, target.id);
    split = { batchId: target.id, occupancyId: moved.to_occupancy.id, vesselId: empty.id, at: moved.transfer.at };
    await runCommand("record_fermentation_reading", { occupancyId: split.occupancyId, at: new Date().toISOString(), gravityPlato: 12 }, ctx);
  });

  it("lists as Active with its open tank on Batches and the Cellar map", async () => {
    const active = await runCommand("list_batches", { readings: true, open: true }, ctx) as BatchListRow[];
    const row = active.find(batch => batch.id === split.batchId)!;
    expect(row.active_occupancies.map(occupancy => occupancy.id)).toEqual([split.occupancyId]);
    expect(row.og_reading?.gravity_plato).toBe(12);

    const snapshot = batchesFromQuery(active);
    const shown = snapshot.active!.find(batch => batch.key === split.batchId)!;
    expect(row.knockout_bbl).toBeNull();
    expect(shown.barrels).toBeNull();
    expect(shown.readings!.map(reading => reading.key)).toEqual([split.occupancyId]);
    expect(snapshot.planned).toEqual([]);
  });

  it("holds beer in list_occupancies", async () => {
    const occupied = await runCommand("list_occupancies", {}, ctx) as { occupancy_id: string; vessel_id: string; batch_id: string; bbl: number | string }[];
    const row = occupied.find(occupancy => occupancy.occupancy_id === split.occupancyId)!;
    expect(row).toMatchObject({ vessel_id: split.vesselId, batch_id: split.batchId, has_transfer_out: false });
    expect(occupied.find(o => o.batch_id === sourceBatchId)).toMatchObject({ has_transfer_out: true });
    expect(Number(row.bbl)).toBe(8);
  });

  it("opens its batch page with no brew record", async () => {
    const day = await brewDay(split.batchId);
    expect(day.batch.brewed_on).not.toBeNull();
    expect(day.occupancy).toMatchObject({ id: split.occupancyId, vessel_id: split.vesselId });
    const history = await runCommand("get_brew_record", { batchId: split.batchId }, ctx) as { records: BrewRecordView[] };
    expect(history.records).toEqual([]);
    const plan = await runCommand("get_brew_day_plan", { batchId: split.batchId }, ctx) as PlanRead;
    expect(plan.plan.ingredients).toHaveLength(1);

    // The model app/(app)/batches/[id]/page.tsx builds for a recorded batch.
    expect(currentBrewRecords(history.records)).toEqual([]);
    expect(brewPlanActuals(plan.plan, Number(day.batch.planned_bbl), plan.sources)).toHaveLength(1);
    const initialBbl = String(Number(day.occupancy!.initial_bbl));
    expect(() => brewedAsPlanned({ bbl: Number(day.batch.planned_bbl), on: day.batch.planned_on }, { bbl: initialBbl, on: day.batch.brewed_on! })).not.toThrow();
    // Recorded, so the page shows the read-out and never the brew-day form.
    expect(canRecordBrewDay({ title: "", vessels: [], vesselId: split.vesselId, initialBbl, brewedOn: day.batch.brewed_on!, recorded: true })).toBe(false);
  });

  it("names the batch it started from; a brewed batch names none", async () => {
    const source = await brewDay(sourceBatchId);
    const { startedFrom } = await brewDay(split.batchId);
    expect(startedFrom).toMatchObject({ batch_id: sourceBatchId, batch_no: source.batch.batch_no, brand_name: sourceBrand, bbl: 8 });
    expect(Date.parse(startedFrom!.at)).toBe(Date.parse(split.at));
    expect(source.startedFrom).toBeNull();
    expect((await brewDay(ordinaryBatchId)).startedFrom).toBeNull();
  });

  it("reads on its page as started from that batch, not as brewed", async () => {
    const { batch, startedFrom } = await brewDay(split.batchId);
    const label = batchLabel(startedFrom!.batch_no, startedFrom!.brand_name);
    const html = renderToStaticMarkup(createElement(BrewDayView, { model: {
      title: "", vessels: [], vesselId: split.vesselId, vesselName: "FV", initialBbl: String(startedFrom!.bbl), brewedOn: batch.brewed_on!, recorded: true, records: [],
      startedFrom: { label, href: `/batches/${sourceBatchId}`, bbl: startedFrom!.bbl },
    } }));
    expect(html).toContain("Started from");
    expect(html).toMatch(new RegExp(`<a [^>]*href="/batches/${sourceBatchId}"[^>]*>${label}</a>`));
    expect(html).toContain(label);
    expect(html).toContain("8 bbl by transfer");
    expect(html).toContain("Started on");
    expect(html).toContain("No brew sheet: its brew-day ingredients and earlier additions are on the batch it came from.");
    for (const brewedWording of ["Knockout", "Brewed on", "predates material records"]) expect(html).not.toContain(brewedWording);
  });

  it("refuses a brew turn, and has no brew record to correct", async () => {
    const today = sql(`select private.brewery_today('${breweryId}')`, true)[0];
    const turn = (vesselId: string) => runCommand("record_brew_day", { actuals: [], confirmEmpty: true,
      batchId: split.batchId, vesselId, initialBbl: 5, brewedOn: today }, ctx);
    await expect(turn(split.vesselId)).rejects.toThrow("a cellar transfer already depends on this batch");
    await expect(turn((await tank()).id)).rejects.toThrow("brew turn must use the batch existing open tank");
    await expect(runCommand("correct_brew_record", { recordId: crypto.randomUUID(), reason: "None", initialBbl: 5, actuals: [], confirmEmpty: true }, ctx))
      .rejects.toThrow();
    expect(await baseline(split.batchId)).toBe(8);
  });

  it("stays out of the recipe's batch actuals, open and completed, and completes on its transfer in", async () => {
    expect(await outcomes()).toEqual(expect.arrayContaining([sourceBatchId, ordinaryBatchId]));
    expect(await outcomes()).not.toContain(split.batchId);

    const preview = await runCommand("get_batch_completion_preview", { batchId: split.batchId }, ctx) as Preview;
    expect(Number(preview.baselineBbl)).toBe(8);
    expect(Number(preview.inTankBbl)).toBe(8);
    const done = await runCommand("complete_batch", { batchId: split.batchId, confirmInTankBbl: 8 }, ctx) as { closedAt: string | null; baselineBbl: number | string };
    expect(done.closedAt).not.toBeNull();
    expect(Number(done.baselineBbl)).toBe(8);

    expect(await outcomes()).toEqual(expect.arrayContaining([sourceBatchId, ordinaryBatchId]));
    expect(await outcomes()).not.toContain(split.batchId);
    const closed = await runCommand("get_brew_day", { batchId: split.batchId }, ctx) as BrewDay & { writeOffBbl: number | null; packagedBbl: number | null };
    expect(closed).toMatchObject({ occupancy: null, writeOffBbl: 8, packagedBbl: 0 });
    const history = await runCommand("list_batch_history", { status: "completed" }, ctx) as { rows: BatchListRow[] };
    expect(batchesFromQuery(history.rows).completed!.map(batch => batch.key)).toContain(split.batchId);
  });
});

// #1970: a transfer may carry the day the beer moved, and split_batch plans the
// receiving batch and transfers into it in one step. Brews here are dated 2026-09-01.
describe("backdated transfers and split_batch", () => {
  const localDate = (at: string) => sql(
    `select ('${at}'::timestamptz at time zone timezone)::date::text from breweries where id='${breweryId}'`, true)[0];
  const transferOn = (fromOccupancyId: string, toVesselId: string, transferredOn: string, extra: object = {}) =>
    runCommand("record_cellar_transfer", { fromOccupancyId, toVesselId, volumeBbl: 8, lossBbl: 0, transferredOn, ...extra }, ctx) as
      Promise<Transfer & { from_occupancy: { ended_at: string | null } }>;

  it("dates the transfer, the tank it opens and the batch it starts on the day given", async () => {
    const source = await brew(20);
    const target = await plan();
    const moved = await transferOn(source.occupancyId, (await tank()).id, "2026-09-03", { toBatchId: target.batchId });

    expect(localDate(moved.transfer.at)).toBe("2026-09-03");
    expect(sql(`select started_at = '${moved.transfer.at}' from vessel_occupancies where id='${moved.to_occupancy.id}'`, true)).toEqual(["t"]);
    expect(brewedOn(target.batchId)).toBe("2026-09-03");
  });

  // The removal reports date a cellar loss by when it was recorded (#821 D1), so a loss on an earlier day would land in two periods.
  it("refuses a loss on a transfer dated before today", async () => {
    const source = await brew(20);
    await expect(transferOn(source.occupancyId, (await tank()).id, "2026-09-03", { lossBbl: 1 }))
      .rejects.toThrow("a transfer dated before today cannot carry a loss; record the loss on its own");
  });

  it("ends a tank emptied by a backdated transfer on that day, unless something was recorded on it later", async () => {
    const emptied = await brew(8);
    const moved = await transferOn(emptied.occupancyId, (await tank()).id, "2026-09-03");
    expect(moved.from_occupancy.ended_at).toBe(moved.transfer.at);

    const read = await brew(8);
    await runCommand("record_fermentation_reading", { occupancyId: read.occupancyId, at: new Date().toISOString(), gravityPlato: 3 }, ctx);
    await expect(transferOn(read.occupancyId, (await tank()).id, "2026-09-03")).rejects.toThrow("that tank has entries after 2026-09-03");
  });

  it("dates brew ingredients by their brew day, even when the brew was entered late", async () => {
    const materialId = await seedMaterial(breweryId, { name: `Late malt ${crypto.randomUUID()}`, category: "malt" });
    const ingredient = { materialId, locationId: location.id, binId: location.binId };
    await seedMovement(breweryId, { ...ingredient, qty: 5, createdBy: ctx.userId });
    const source = await brew(8, [{ ...ingredient, stage: "mash", qty: 5 }]);
    const moved = await transferOn(source.occupancyId, (await tank()).id, "2026-09-03");
    expect(moved.from_occupancy.ended_at).toBe(moved.transfer.at);
  });

  it("empties a tank on an earlier day after a loss on it was reclassified", async () => {
    const source = await brew(9);
    const adjustmentId = sql(`insert into volume_adjustments (brewery_id, occupancy_id, bbl, reason, removal_class, at, created_by)
      values ('${breweryId}', '${source.occupancyId}', -1, 'loss', 'loss', '2026-09-02T12:00:00Z', '${ctx.userId}') returning id`, true)[0];
    // The two legs are written now, but they change the loss's class, not what the tank held.
    await runCommand("reattribute_loss", { adjustmentId, bbl: 1, classification: "destruction" }, owner);
    const moved = await transferOn(source.occupancyId, (await tank()).id, "2026-09-03");
    expect(moved.from_occupancy.ended_at).toBe(moved.transfer.at);
  });

  // A run entered late closes today; the day its lot was packaged is what places it before or after the transfer.
  it("counts packaging on the source by the day its lot was packaged, not when the run was closed", async () => {
    const packaged = async () => {
      const source = await brew(10);
      const run = await runCommand("schedule_packaging_run", {
        brandId: source.brandId, plannedOn: "2026-09-02", occupancyId: source.occupancyId,
        outputs: [{ skuId: source.skuId, qtyPlanned: 200 }],
      }, ctx) as { id: string };
      await runCommand("update_packaging_run", { runId: run.id, startedAt: new Date().toISOString() }, ctx);
      await closeWithConfirmedMaterials({
        runId: run.id, bblDrawn: 2, outputs: [{ skuId: source.skuId, qtyActual: 200 }], lotCode: `LOT-${crypto.randomUUID()}`,
        packagedOn: "2026-09-02", locationId: location.id, binId: location.binId,
      }, ctx);
      return source;
    };

    const moved = await transferOn((await packaged()).occupancyId, (await tank()).id, "2026-09-02");
    expect(moved.from_occupancy.ended_at).toBe(moved.transfer.at);
    await expect(transferOn((await packaged()).occupancyId, (await tank()).id, "2026-09-01")).rejects.toThrow("that tank has entries after 2026-09-01");
  });

  it("refuses a day before the source held the beer, in the future, or while the destination held other beer", async () => {
    const source = await brew(20);
    const empty = await tank();
    await expect(transferOn(source.occupancyId, empty.id, "2099-01-01")).rejects.toThrow("a transfer cannot be dated in the future");
    await expect(transferOn(source.occupancyId, empty.id, "2026-08-31")).rejects.toThrow(/did not hold this beer on 2026-08-31/);

    // A tank that held another batch from 09-01 until today was not empty on 09-03, nor on 08-31,
    // but 08-31 is refused for the source first.
    const earlier = await brew(8);
    await transfer(earlier.occupancyId, (await tank()).id, 8);
    await expect(transferOn(source.occupancyId, earlier.vesselId, "2026-09-03")).rejects.toThrow(/is occupied on 2026-09-03/);
    await expect(transferOn(source.occupancyId, earlier.vesselId, "2026-08-31")).rejects.toThrow(/did not hold this beer on 2026-08-31/);
    expect(sql(`select count(*) from transfers where from_occupancy_id='${source.occupancyId}'`, true)).toEqual(["0"]);
  });

  it("allows beer added earlier the same day, and refuses a day before beer was added", async () => {
    const source = await brew(5);
    const topUp = await brew(5);
    await transferOn(topUp.occupancyId, source.vesselId, "2026-09-02", { volumeBbl: 5 });
    await expect(transferOn(source.occupancyId, (await tank()).id, "2026-09-01")).rejects.toThrow("beer or ingredients were added to that tank after 2026-09-01");
    const moved = await transferOn(source.occupancyId, (await tank()).id, "2026-09-02");
    expect(localDate(moved.transfer.at)).toBe("2026-09-02");
  });

  // Lot trace keeps an ingredient only when it was added before the transfer that carried the beer on.
  it("refuses a day before an ingredient was added to the source", async () => {
    const source = await brew(20);
    const salt = await seedMaterial(breweryId, { name: `Salt ${crypto.randomUUID()}`, category: "other" });
    await seedMovement(breweryId, { materialId: salt, locationId: location.id, binId: location.binId, qty: 5, createdBy: ctx.userId });
    await runCommand("record_batch_addition", { occupancyId: source.occupancyId, materialId: salt, stage: "fermentation", qty: 1 }, ctx);
    await expect(transferOn(source.occupancyId, (await tank()).id, "2026-09-03")).rejects.toThrow("beer or ingredients were added to that tank after 2026-09-03");
  });

  // A lot traces every transfer into its tank before the run closed, so an earlier-dated blend would join a lot already packaged.
  it("refuses a blend dated before a packaging run closed on the destination", async () => {
    const source = await brew(20);
    const destination = await brew(20);
    const run = await runCommand("schedule_packaging_run", {
      brandId: destination.brandId, plannedOn: "2026-09-02", occupancyId: destination.occupancyId,
      outputs: [{ skuId: destination.skuId, qtyPlanned: 100 }],
    }, ctx) as { id: string };
    await runCommand("update_packaging_run", { runId: run.id, startedAt: new Date().toISOString() }, ctx);
    await closeWithConfirmedMaterials({
      runId: run.id, bblDrawn: 1, outputs: [{ skuId: destination.skuId, qtyActual: 100 }], lotCode: `LOT-${crypto.randomUUID()}`,
      packagedOn: "2026-09-02", locationId: location.id, binId: location.binId,
    }, ctx);
    await expect(transferOn(source.occupancyId, destination.vesselId, "2026-09-03")).rejects.toThrow("that tank was packaged after 2026-09-03");
  });

  it("refuses a day on or before the end of a filed period", async () => {
    const source = await brew(20);
    const filing = (await admin.from("report_filings").insert({ brewery_id: breweryId, jurisdiction: "TTB", period_start: "2026-09-01",
      period_end: "2026-09-30", figures: {}, filed_at: "2026-10-01T12:00:00Z", filed_by: owner.userId }).select("id").single().throwOnError()).data!;
    try {
      await expect(transferOn(source.occupancyId, (await tank()).id, "2026-09-03")).rejects.toThrow("a report is filed for a period ending on or after 2026-09-03");
    } finally {
      await admin.from("report_filings").delete().eq("id", filing.id).throwOnError();
    }
  });

  const split = (fromOccupancyId: string, toVesselId: string, intendedBrandId: string, transferredOn?: string) =>
    runCommand("split_batch", { fromOccupancyId, toVesselId, volumeBbl: 8, intendedBrandId, transferredOn }, ctx) as
      Promise<Transfer & { batch: { id: string; intended_brand_id: string; planned_bbl: number; planned_on: string; brewed_on: string; recipe_version_id: string | null } }>;

  it("split_batch creates the batch for its brand and starts it from the beer moved", async () => {
    const source = await brew(20);
    const { brandId } = await seedCatalog(breweryId, { product: `Brand ${crypto.randomUUID()}`, sku: `Case ${crypto.randomUUID()}`, bblPerUnit: 0.01 });

    const moved = await split(source.occupancyId, (await tank()).id, brandId, "2026-09-03");

    expect(moved.batch).toMatchObject({ intended_brand_id: brandId, planned_bbl: 8, planned_on: "2026-09-03", brewed_on: "2026-09-03" });
    expect(moved.to_occupancy.batch_id).toBe(moved.batch.id);
    expect(await baseline(source.batchId)).toBe(12);
    expect(await baseline(moved.batch.id)).toBe(8);
  });

  // The transfer sheet names the recipe with splitRecipe; it must be the one split_batch stores.
  it("split_batch gives the new batch the recipe the transfer sheet names", async () => {
    const source = await brew(20);
    const { brandId } = await seedCatalog(breweryId, { product: `Brand ${crypto.randomUUID()}`, sku: `Case ${crypto.randomUUID()}`, bblPerUnit: 0.01 });
    const fruit = await seedMaterial(breweryId, { name: `Fruit ${crypto.randomUUID()}`, category: "other" });
    const base = await runCommand("create_recipe", { name: `Base ${crypto.randomUUID()}` }, ctx) as { id: string };
    const recipe = await runCommand("create_recipe", { brandId, baseRecipeId: base.id }, ctx) as { id: string };
    await runCommand("create_recipe_version", { recipeId: recipe.id, mashSchedule: [], ingredients: [{ materialId: fruit, perBblQty: 10, stage: "fermentation" }] }, ctx);

    const named = splitRecipe(brandId, await runCommand("list_recipes", {}, ctx) as SplitRecipeChoice[]);
    const moved = await split(source.occupancyId, (await tank()).id, brandId);

    expect(named).toMatchObject({ id: recipe.id, baseTitle: expect.stringMatching(/^Base /) });
    expect(moved.batch.recipe_version_id).toBe(named!.latest_version_id);

    // A second recipe of the brand: the sheet names none and the split stores none.
    await runCommand("create_recipe", { brandId, name: "Second" }, ctx);
    expect(splitRecipe(brandId, await runCommand("list_recipes", {}, ctx) as SplitRecipeChoice[])).toBeNull();
    const again = await split((await brew(20)).occupancyId, (await tank()).id, brandId);
    expect(again.batch.recipe_version_id).toBeNull();
  });

  it("split_batch leaves no batch behind when the transfer is refused", async () => {
    const source = await brew(20);
    const occupied = await brew(5);
    const { brandId } = await seedCatalog(breweryId, { product: `Brand ${crypto.randomUUID()}`, sku: `Case ${crypto.randomUUID()}`, bblPerUnit: 0.01 });
    await expect(split(source.occupancyId, occupied.vesselId, brandId)).rejects.toThrow("another batch can only start in an empty vessel");
    expect(sql(`select count(*) from batches where intended_brand_id='${brandId}'`, true)).toEqual(["0"]);
  });
});

describe("list_batch_transfers (#2728)", () => {
  const list = (batchId: string, actor = ctx) => runCommand("list_batch_transfers", { batchId }, actor) as Promise<BatchTransfer[]>;

  it("returns a move to both batches it joins, and once when both tanks held one batch", async () => {
    const source = await brew(20);
    const [bright, splitTank] = [await tank(), await tank()];
    const own = await transfer(source.occupancyId, bright.id, 20);
    const target = await plan();
    const split = await transfer(own.to_occupancy.id, splitTank.id, 8, target.batchId);
    const blend = await brew(10);
    const into = await transfer(own.to_occupancy.id, blend.vesselId, 5);

    const listed = await list(source.batchId);
    expect(listed.map(move => [move.id, move.bbl, move.from.batch_id, move.to.batch_id])).toEqual([
      [into.transfer.id, 5, source.batchId, blend.batchId],
      [split.transfer.id, 8, source.batchId, target.batchId],
      [own.transfer.id, 20, source.batchId, source.batchId],
    ]);
    expect(listed[0].moved_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(await list(target.batchId)).toEqual([listed[1]]);
    expect(await list(blend.batchId)).toEqual([listed[0]]);

    // The page: the other batch is named and linked, the batch's own tanks are not.
    const { data: names } = await admin.from("batches").select("id, batch_no, brands(name)").in("id", [target.batchId, source.batchId]).throwOnError();
    const label = (id: string) => { const row = names!.find(batch => batch.id === id)!; return batchLabel(row.batch_no, row.brands!.name); };
    const html = renderToStaticMarkup(createElement(BatchTransfers, { batchId: source.batchId, transfers: listed }));
    expect(html).toContain(`href="/batches/${target.batchId}"`);
    expect(html).toContain(label(target.batchId));
    expect(html).toContain("8 bbl");
    expect(html).not.toContain(label(source.batchId));
    expect(renderToStaticMarkup(createElement(BatchTransfers, { batchId: source.batchId, transfers: [] }))).toBe("");
  });

  it("refuses Sales, and returns nothing for another brewery's batch", async () => {
    const source = await brew(10);
    await transfer(source.occupancyId, (await tank()).id, 10);
    const sales = await makeStaffCtx(breweryId, "sales");
    await expect(list(source.batchId, sales)).rejects.toMatchObject({ code: "permission_denied" });
    const stranger = await makeStaffCtx((await makeBrewery()).id, "brewer");
    expect(await list(source.batchId, stranger)).toEqual([]);
  });
});
