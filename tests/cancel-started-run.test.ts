// tests/cancel-started-run.test.ts — a packaging run started by mistake is cancelled, not closed at zero: the run keeps
// its start, no lot is made, and its tank and batch are free again. Any recorded work still refuses the cancel.
import { afterEach, beforeAll, expect, it } from "vitest";
import { closePgSessions, makeBrewery, makeStaffCtx, seedCatalog, seedLocation, seedMaterial, seedMovement, sql, staffSession } from "./helpers";
import { closeWithConfirmedMaterials } from "./packaging-fixture";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import "@/lib/commands/all";

let breweryId: string;
let owner: Ctx;
let location: { id: string; binId: string };
let material: string;
type Run = { runId: string; brandId: string };
const RECORDED = /physical work is already recorded/;

beforeAll(async () => {
  breweryId = (await makeBrewery()).id;
  owner = await makeStaffCtx(breweryId, "admin");
  location = await seedLocation(breweryId);
  material = await seedMaterial(breweryId, { name: "Tray", category: "packaging", uom: "each" });
  await seedMovement(breweryId, { materialId: material, locationId: location.id, binId: location.binId, qty: 10, createdBy: owner.userId });
});
afterEach(closePgSessions);

const tank = () => runCommand("upsert_vessel", { name: `FV ${crypto.randomUUID()}`, kind: "fermenter", capacityBbl: 100 }, owner) as Promise<{ id: string }>;

async function startedRun() {
  const catalog = await seedCatalog(breweryId, { product: `Beer ${crypto.randomUUID()}`, bblPerUnit: 0.01 });
  const vessel = await tank();
  const batch = await runCommand("schedule_batch", { intendedBrandId: catalog.brandId, plannedOn: "2026-09-01", plannedBbl: 10 }, owner) as { id: string };
  const day = await runCommand("record_brew_day", { batchId: batch.id, vesselId: vessel.id, initialBbl: 10, brewedOn: "2026-09-01", actuals: [], confirmEmpty: true }, owner) as { occupancy: { id: string } };
  const source = { ...catalog, batchId: batch.id, vesselId: vessel.id, occupancyId: day.occupancy.id };
  return { ...source, runId: await start(source) };
}

async function start(source: { brandId: string; skuId: string; occupancyId: string }) {
  const run = await runCommand("schedule_packaging_run", {
    brandId: source.brandId, occupancyId: source.occupancyId, plannedOn: "2026-09-03", outputs: [{ skuId: source.skuId, qtyPlanned: 100 }],
  }, owner) as { id: string };
  await runCommand("update_packaging_run", { runId: run.id, startedAt: "2026-09-03T15:00:00Z" }, owner);
  return run.id;
}

const cancel = (runId: string) => runCommand("cancel_packaging_run", { runId }, owner);
const close = (source: { runId: string; skuId: string }) => closeWithConfirmedMaterials({
  runId: source.runId, bblDrawn: 1, outputs: [{ skuId: source.skuId, qtyActual: 100 }],
  lotCode: `LOT-${crypto.randomUUID()}`, packagedOn: "2026-09-03", locationId: location.id, binId: location.binId,
}, owner);

it("keeps the start on a cancelled run, makes no lot, and leaves the batch without an open run", async () => {
  const source = await startedRun();
  await expect(runCommand("get_batch_completion_preview", { batchId: source.batchId }, owner)).rejects.toThrow(/still open/);
  await expect(runCommand("reschedule_packaging_run", { runId: source.runId, plannedOn: "2026-09-04" }, owner)).rejects.toThrow(RECORDED);

  expect(await cancel(source.runId)).toMatchObject({ started_at: "2026-09-03T15:00:00+00:00", cancelled_at: expect.any(String), closed_at: null });

  expect(sql(`select count(*) from lots where packaging_run_id='${source.runId}'`, true)).toEqual(["0"]);
  expect(sql(`select bbl from occupancy_volumes where occupancy_id='${source.occupancyId}'`, true).map(Number)).toEqual([10]);
  const history = await runCommand("list_packaging_history", {}, owner) as { rows: unknown[] };
  expect(history.rows).toContainEqual(expect.objectContaining({ id: source.runId, started_at: expect.any(String), cancelled_at: expect.any(String) }));
  await expect(close(source)).rejects.toThrow(/cancelled/);
  await runCommand("complete_batch", { batchId: source.batchId, confirmInTankBbl: 10 }, owner);
});

it("frees the tank to be packaged, emptied by a transfer, written off, or brewed into again", async () => {
  const packaged = await startedRun();
  await cancel(packaged.runId);
  await close({ ...packaged, runId: await start(packaged) });

  const moved = await startedRun();
  await cancel(moved.runId);
  await runCommand("record_cellar_transfer", { fromOccupancyId: moved.occupancyId, toVesselId: (await tank()).id, volumeBbl: 10 }, owner);
  expect(sql(`select ended_at is not null from vessel_occupancies where id='${moved.occupancyId}'`, true)).toEqual(["t"]);

  const lost = await startedRun();
  await runCommand("record_cellar_transfer", { fromOccupancyId: lost.occupancyId, toVesselId: (await tank()).id, volumeBbl: 8 }, owner);
  await cancel(lost.runId);
  await runCommand("record_cellar_loss", { occupancyId: lost.occupancyId, confirmInTankBbl: 2 }, owner);

  const brewed = await startedRun();
  await cancel(brewed.runId);
  await runCommand("record_brew_day", { batchId: brewed.batchId, vesselId: brewed.vesselId, initialBbl: 5, brewedOn: "2026-09-02", actuals: [], confirmEmpty: true }, owner);
  expect(sql(`select bbl from occupancy_volumes where occupancy_id='${brewed.occupancyId}'`, true).map(Number)).toEqual([15]);
});

it("refuses once anything is recorded on the run", async () => {
  const closed = await startedRun();
  await close(closed);
  await expect(cancel(closed.runId)).rejects.toThrow(RECORDED);

  for (const work of [
    (run: Run) => `update packaging_run_outputs set qty_actual=0 where run_id='${run.runId}'`,
    (run: Run) => `update packaging_runs set bbl_drawn=0 where id='${run.runId}'`,
    (run: Run) => `insert into lots (brewery_id, brand_id, packaging_run_id, code, packaged_on) values ('${breweryId}','${run.brandId}','${run.runId}','LOT-${run.runId}','2026-09-03')`,
    (run: Run) => `insert into packaging_material_records (brewery_id, run_id, planned, created_by) values ('${breweryId}','${run.runId}','[]','${owner.userId}')`,
    (run: Run) => `with used as (insert into material_movements (brewery_id, material_id, location_id, bin_id, qty, type, created_by)
      values ('${breweryId}','${material}','${location.id}','${location.binId}',-1,'consumption','${owner.userId}') returning id)
      insert into packaging_run_consumptions (brewery_id, run_id, movement_id) select '${breweryId}','${run.runId}',id from used`,
  ]) {
    const source = await startedRun();
    sql(work(source));
    await expect(cancel(source.runId)).rejects.toThrow(RECORDED);
  }
});

it.each(["cancel", "close"] as const)("lets only the first of a cancel and a close through when %s wins", async (winner) => {
  const source = await startedRun();
  const session = await staffSession(owner.userId);
  // The first to finish holds the run until its transaction commits; the other waits, then reads what it left.
  if (winner === "cancel") await session.query("select public.cancel_packaging_run($1,$2,$3)", [breweryId, source.runId, crypto.randomUUID()]);
  else {
    const plan = await runCommand("get_packaging_close_plan", { runId: source.runId }, owner) as { revision: string };
    await session.query("select public.close_packaging_run(p_brewery=>$1,p_run=>$2,p_bbl_drawn=>1,p_outputs=>$3,p_lot_code=>$4,p_packaged_on=>'2026-09-03',p_best_by=>null,p_location=>$5,p_bin=>$6,p_request_id=>$7,p_plan_revision=>$8,p_actuals=>'[]')",
      [breweryId, source.runId, JSON.stringify([{ sku_id: source.skuId, qty_actual: 100 }]), `RACE-${crypto.randomUUID()}`, location.id, location.binId, crypto.randomUUID(), plan.revision]);
  }
  const loser = winner === "cancel" ? close(source) : cancel(source.runId);
  loser.catch(() => {});
  await expect.poll(() => sql("select count(*) from pg_stat_activity where wait_event_type='Lock' and state='active'", true).map(Number)[0]).toBeGreaterThan(0);
  await session.query("commit");
  await expect(loser).rejects.toThrow(winner === "cancel" ? /cancelled/ : RECORDED);
  expect(sql(`select cancelled_at is not null, closed_at is not null from packaging_runs where id='${source.runId}'`, true)).toEqual([winner === "cancel" ? "t|f" : "f|t"]);
});
