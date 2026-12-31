import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { admin, closePgSessions, insertFixture, makeBrewery, makeStaffCtx, seedCatalog, seedLocation, seedMaterial, seedMovement, sql, staffSession } from "./helpers";
import { closeWithConfirmedMaterials } from "./packaging-fixture";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import type { Report } from "@/lib/commands/compliance";
import "@/lib/commands/all";

let breweryId: string;
let brewer: Ctx;
let owner: Ctx;

beforeEach(async () => {
  breweryId = (await makeBrewery()).id;
  brewer = await makeStaffCtx(breweryId, "brewer");
  owner = await makeStaffCtx(breweryId, "admin");
});
afterEach(closePgSessions);

type Source = { batchId: string; occupancyId: string; vesselId: string; brandId: string; skuId: string; formatId: string };
async function brew(initialBbl = 10, vesselId?: string, brewedOn = "2026-09-01", actuals: object[] = []): Promise<Source> {
  const catalog = await seedCatalog(breweryId, { product: `Pending ${crypto.randomUUID()}`, bblPerUnit: 0.01 });
  const vessel = vesselId ? { id: vesselId } : await runCommand("upsert_vessel", {
    name: `Pending FV ${crypto.randomUUID()}`, kind: "fermenter", capacityBbl: 100,
  }, owner) as { id: string };
  const batch = await runCommand("schedule_batch", {
    intendedBrandId: catalog.brandId, plannedOn: brewedOn, plannedBbl: initialBbl,
  }, brewer) as { id: string };
  const day = await runCommand("record_brew_day", {
    batchId: batch.id, vesselId: vessel.id, initialBbl, brewedOn, actuals, confirmEmpty: !actuals.length,
  }, brewer) as { occupancy: { id: string } };
  return { batchId: batch.id, occupancyId: day.occupancy.id, vesselId: vessel.id, ...catalog };
}

type Released = { occupancyId: string; batchId: string; emptiedOn: string; bbl: number };
function release(source: Source, confirmInTankBbl = 10, emptiedOn = "2026-09-03", requestId = crypto.randomUUID(), ctx = brewer) {
  return runCommand("release_tank_for_packaging", { occupancyId: source.occupancyId, emptiedOn, confirmInTankBbl }, ctx,
    { requestId, correlationId: crypto.randomUUID() }) as Promise<Released>;
}
function volume(occupancyId: string) {
  return Number(sql(`select bbl from occupancy_volumes where occupancy_id='${occupancyId}'`, true)[0]);
}
function requestCount(requestId: string) {
  return sql(`select count(*) from private.command_requests where request_id='${requestId}'`, true);
}
function plan(source: Source) {
  return runCommand("schedule_packaging_run", {
    occupancyId: source.occupancyId, brandId: source.brandId, plannedOn: "2026-09-03",
    outputs: [{ skuId: source.skuId, qtyPlanned: 100 }],
  }, brewer) as Promise<{ id: string }>;
}

// Reconciliation is covered separately; release itself must never manufacture
// stock or remove unrecorded beer from the batch's authoritative volume.
describe("release a tank while packaging reconciliation is pending", () => {
  it.each([false, true])("frees an exactly empty tank, preserves the batch, and permits same-day reuse (other tank: %s)", async split => {
    const source = await brew();
    let otherId: string | undefined;
    if (split) {
      const target = await runCommand("upsert_vessel", { name: "Other brite", kind: "brite", capacityBbl: 100 }, owner) as { id: string };
      const moved = await runCommand("record_cellar_transfer", {
        fromOccupancyId: source.occupancyId, toVesselId: target.id, volumeBbl: 5, lossBbl: 0, transferredOn: "2026-09-02",
      }, brewer) as { to_occupancy: { id: string } };
      otherId = moved.to_occupancy.id;
    }
    const run = await plan(source);
    const location = await seedLocation(breweryId);
    await runCommand("update_packaging_run", { runId: run.id, startedAt: new Date().toISOString() }, brewer);
    await closeWithConfirmedMaterials({ runId: run.id, bblDrawn: split ? 5 : 10,
      outputs: [{ skuId: source.skuId, qtyActual: split ? 500 : 1000 }], lotCode: `EMPTY-${crypto.randomUUID()}`,
      packagedOn: "2026-09-03", locationId: location.id, binId: location.binId }, brewer);
    const before = sql(`select sum(bbl) from occupancy_volumes where batch_id='${source.batchId}'`, true);
    const requestId = crypto.randomUUID();
    const result = await release(source, 0, "2026-09-03", requestId);
    expect(await release(source, 0, "2026-09-03", requestId)).toEqual(result);
    expect(result.bbl).toBe(0);
    expect(sql(`select ended_at is not null and packaging_pending_on is null from vessel_occupancies where id='${source.occupancyId}'`, true)).toEqual(["t"]);
    expect(sql(`select sum(bbl) from occupancy_volumes where batch_id='${source.batchId}'`, true)).toEqual(before);
    if (otherId) expect(volume(otherId)).toBe(5);
    expect((await brew(7, source.vesselId, "2026-09-03")).occupancyId).not.toBe(source.occupancyId);
    await expect(runCommand("correct_packaging_run_outputs", {
      runId: run.id, previousCorrectionId: null, bblDrawn: (split ? 5 : 10) - 1,
      outputs: [{ skuId: source.skuId, qtyActual: split ? 400 : 900 }], reason: "Mistyped count",
      locationId: location.id, binId: location.binId,
    }, brewer)).rejects.toThrow(/cannot reduce barrels drawn/i);
    expect(await runCommand("complete_batch", { batchId: source.batchId, confirmInTankBbl: split ? 5 : 0 }, brewer))
      .toMatchObject({ residualBbl: split ? 5 : 0 });
    await expect(runCommand("file_compliance_report", {
      jurisdiction: "TTB", periodStart: "2026-09-01", periodEnd: "2026-09-30",
    }, owner)).resolves.toMatchObject({ period_end: "2026-09-30" });
  });

  it.each([false, true])("refuses a zero-balance release naming an unfinished run (started: %s)", async started => {
    const source = await brew();
    const run = await plan(source);
    if (started) await runCommand("update_packaging_run", { runId: run.id, startedAt: new Date().toISOString() }, brewer);
    insertFixture("volume_adjustments", {
      brewery_id: breweryId, occupancy_id: source.occupancyId, bbl: -10,
      reason: "measurement", created_by: brewer.userId, at: "2026-09-02T12:00:00Z",
    });
    const number = sql(`select run_no from packaging_runs where id='${run.id}'`, true)[0];
    await expect(release(source, 0)).rejects.toThrow(new RegExp(`unfinished.*RUN-0*${number}`, "i"));
    expect(sql(`select ended_at is null from vessel_occupancies where id='${source.occupancyId}'`, true)).toEqual(["t"]);
  });

  it("ends only that stay, retains exact beer, writes no stock or loss, and replays", async () => {
    const source = await brew();
    const target = await runCommand("upsert_vessel", {
      name: `Pending BT ${crypto.randomUUID()}`, kind: "brite", capacityBbl: 100,
    }, owner) as { id: string };
    const moved = await runCommand("record_cellar_transfer", {
      fromOccupancyId: source.occupancyId, toVesselId: target.id, volumeBbl: 8, lossBbl: 0, transferredOn: "2026-09-02",
    }, brewer) as { to_occupancy: { id: string } };
    const requestId = crypto.randomUUID();
    const result = await release(source, 2, "2026-09-03", requestId);
    expect(result).toEqual({ occupancyId: source.occupancyId, batchId: source.batchId, emptiedOn: "2026-09-03", bbl: 2 });
    expect(await release(source, 2, "2026-09-03", requestId)).toEqual(result);
    await expect(release(source, 1, "2026-09-03", requestId)).rejects.toThrow(/different payload/);
    await expect(release(source, 2, "2026-09-04", requestId)).rejects.toThrow(/different payload/);
    expect(volume(source.occupancyId)).toBe(2);
    expect(volume(moved.to_occupancy.id)).toBe(8);
    expect(sql(`select packaging_pending_on='2026-09-03' and ended_at=('2026-09-04'::timestamp at time zone b.timezone)-interval '1 microsecond'
      from vessel_occupancies o join breweries b on b.id=o.brewery_id where o.id='${source.occupancyId}'`, true)).toEqual(["t"]);
    expect(sql(`select ended_at is null from vessel_occupancies where id='${moved.to_occupancy.id}'`, true)).toEqual(["t"]);
    expect(sql(`select count(*) from volume_adjustments where brewery_id='${breweryId}'`, true)).toEqual(["0"]);
    expect(sql(`select count(*) from inventory_movements where brewery_id='${breweryId}'`, true)).toEqual(["0"]);
    expect(sql(`select closed_at is null and completion_adjustment_id is null from batches where id='${source.batchId}'`, true)).toEqual(["t"]);
    const next = await brew(5, source.vesselId, "2026-09-03");
    expect(volume(next.occupancyId)).toBe(5);
    expect(sql(`select a.ended_at=b.started_at from vessel_occupancies a join vessel_occupancies b on b.id='${next.occupancyId}' where a.id='${source.occupancyId}'`, true)).toEqual(["t"]);
    await expect(runCommand("complete_batch", { batchId: source.batchId, confirmInTankBbl: 8 }, brewer)).rejects.toThrow(/packaging.*pending|reconcil/i);
  });

  it("releases a brew entered late with its ingredients on the day the tank was emptied", async () => {
    const location = await seedLocation(breweryId);
    const materialId = await seedMaterial(breweryId, { name: "Late malt", category: "malt" });
    const ingredient = { materialId, locationId: location.id, binId: location.binId };
    await seedMovement(breweryId, { ...ingredient, qty: 5, createdBy: brewer.userId });
    const source = await brew(10, undefined, "2026-09-01", [{ ...ingredient, stage: "mash", qty: 5 }]);
    expect(await release(source)).toMatchObject({ emptiedOn: "2026-09-03", bbl: 10 });
  });

  it("undoes a mistaken release before reuse without changing the beer or linked run", async () => {
    const source = await brew();
    const run = await plan(source);
    await release(source);
    const input = { occupancyId: source.occupancyId, emptiedOn: "2026-09-03", confirmInTankBbl: 10, emptyTankAction: "restore", reason: "Wrong tank" };
    await expect(runCommand("resolve_pending_packaging", { ...input, confirmInTankBbl: 9 }, brewer)).rejects.toThrow(/balance changed/);
    await expect(runCommand("resolve_pending_packaging", { ...input, emptiedOn: "2026-09-02" }, brewer)).rejects.toThrow(/not pending/);
    const request = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const result = await runCommand("resolve_pending_packaging", input, brewer, request);
    expect(await runCommand("list_occupancies", {}, brewer)).toContainEqual(expect.objectContaining({ occupancy_id: source.occupancyId, bbl: 10 }));
    expect(await runCommand("get_packaging_run", { runId: run.id }, brewer)).toMatchObject({ run: { started_at: null, cancelled_at: null, closed_at: null } });
    expect(sql(`select count(*) from volume_adjustments where brewery_id='${breweryId}'`, true)).toEqual(["0"]);
    await release(source);
    expect(await runCommand("resolve_pending_packaging", input, brewer, request)).toEqual(result);
    expect(await runCommand("list_late_packaging_sources", {}, brewer)).toContainEqual(expect.objectContaining({ occupancyId: source.occupancyId }));
  });

  it.each(["none", "planned", "started"])("records zero packages after reuse with a %s run and unblocks completion and filing", async phase => {
    const source = await brew();
    const run = phase === "none" ? null : await plan(source);
    if (run && phase === "started") await runCommand("update_packaging_run", { runId: run.id, startedAt: new Date().toISOString() }, brewer);
    await release(source);
    const next = await brew(7, source.vesselId, "2026-09-04");
    const input = { occupancyId: source.occupancyId, emptiedOn: "2026-09-03", confirmInTankBbl: 10, emptyTankAction: "loss", reason: "All lost before filling" };
    await expect(runCommand("resolve_pending_packaging", { ...input, emptyTankAction: "restore" }, brewer)).rejects.toThrow(/reused/);
    await runCommand("resolve_pending_packaging", input, brewer);
    await expect(runCommand("resolve_pending_packaging", input, brewer)).rejects.toThrow(/not pending/);
    expect(volume(next.occupancyId)).toBe(7);
    expect(volume(source.occupancyId)).toBe(0);
    expect(sql(`select bbl::float, occurred_on, note from volume_adjustments where occupancy_id='${source.occupancyId}'`, true)).toEqual(["-10|2026-09-03|All lost before filling"]);
    expect(sql(`select count(*) from inventory_movements where brewery_id='${breweryId}'`, true)).toEqual(["0"]);
    expect(sql(`select count(*) from lots where brewery_id='${breweryId}'`, true)).toEqual(["0"]);
    if (run) expect(await runCommand("get_packaging_run", { runId: run.id }, brewer)).toMatchObject(phase === "started"
      ? { run: { closed_at: expect.any(String), bbl_drawn: 0 }, counts_correctable: false, outputs: [{ qty_actual: 0 }] }
      : { run: { cancelled_at: expect.any(String) } });
    expect(await runCommand("complete_batch", { batchId: source.batchId }, brewer)).toMatchObject({ residualBbl: 0, adjustmentId: null });
    expect(await runCommand("file_compliance_report", { jurisdiction: "TTB", periodStart: "2026-09-01", periodEnd: "2026-09-30" }, owner))
      .toMatchObject({ figures: { cellarRemovals: { loss: 10 } } });
  });

  it("requires the exact balance and leaves a stale request retryable", async () => {
    const source = await brew();
    insertFixture("volume_adjustments", {
      brewery_id: breweryId, occupancy_id: source.occupancyId, bbl: 0.00000001,
      reason: "measurement", created_by: brewer.userId, at: "2026-09-02T12:00:00Z",
    });
    const requestId = crypto.randomUUID();
    await expect(release(source, 10, "2026-09-03", requestId)).rejects.toThrow(/confirm again/);
    expect(requestCount(requestId)).toEqual(["0"]);
    expect((await release(source, 10.00000001, "2026-09-03", requestId)).bbl).toBe(10.00000001);
    expect(volume(source.occupancyId)).toBe(10.00000001);
    for (const amount of [0, -1]) await expect(release(await brew(), amount)).rejects.toThrow();
    await expect(release(source, 10.00000001)).rejects.toThrow(/occupancy is closed/);
    await expect(runCommand("release_tank_for_packaging", {
      occupancyId: crypto.randomUUID(), emptiedOn: "2026-09-03", confirmInTankBbl: 1,
    }, brewer)).rejects.toThrow(/occupancy not found/);
    const empty = await brew();
    insertFixture("volume_adjustments", {
      brewery_id: breweryId, occupancy_id: empty.occupancyId, bbl: -10,
      reason: "measurement", created_by: brewer.userId, at: "2026-09-02T12:00:00Z",
    });
    await expect(release(empty)).rejects.toThrow(/confirm again/);
  });

  it("accepts one planned or started run but protects its plan, tank, and lifecycle", async () => {
    for (const started of [false, true]) {
      const source = await brew();
      const run = await plan(source);
      if (started) await runCommand("update_packaging_run", { runId: run.id, startedAt: new Date().toISOString() }, brewer);
      await release(source);
      for (const input of [{ outputs: [] }, { occupancyId: (await brew()).occupancyId }]) {
        await expect(runCommand("update_packaging_run", { runId: run.id, ...input }, brewer)).rejects.toThrow(/packaging.*pending|reconcil/i);
      }
      await expect(runCommand("reschedule_packaging_run", { runId: run.id, plannedOn: "2026-09-04" }, brewer)).rejects.toThrow(/packaging.*pending|reconcil/i);
      await expect(runCommand("cancel_packaging_run", { runId: run.id }, brewer)).rejects.toThrow(/packaging.*pending|reconcil/i);
      expect(sql(`select occupancy_id='${source.occupancyId}' and cancelled_at is null and closed_at is null and planned_on='2026-09-03'
        from packaging_runs where id='${run.id}'`, true)).toEqual(["t"]);
      expect(sql(`select qty_planned from packaging_run_outputs where run_id='${run.id}'`, true).map(Number)).toEqual([100]);
    }
  });

  it("rejects ambiguous unfinished runs without ending the stay, ignoring cancelled plans", async () => {
    const source = await brew();
    const first = await plan(source);
    await plan(source);
    await expect(release(source)).rejects.toThrow(/more than one|multiple|one unfinished/i);
    expect(sql(`select ended_at is null and packaging_pending_on is null from vessel_occupancies where id='${source.occupancyId}'`, true)).toEqual(["t"]);
    await runCommand("cancel_packaging_run", { runId: first.id }, brewer);
    expect((await release(source)).bbl).toBe(10);
  });

  it("preserves normal packaging plan edits for stays that are not pending", async () => {
    const source = await brew();
    const run = await plan(source);
    await runCommand("update_packaging_run", { runId: run.id, outputs: [{ skuId: source.skuId, qtyPlanned: 200 }] }, brewer);
    await runCommand("reschedule_packaging_run", { runId: run.id, plannedOn: "2026-09-04" }, brewer);
    await runCommand("cancel_packaging_run", { runId: run.id }, brewer);
    expect(sql(`select cancelled_at is not null and planned_on='2026-09-04' from packaging_runs where id='${run.id}'`, true)).toEqual(["t"]);
  });

  it("enforces tenant and role boundaries through commands and the RPC", async () => {
    const source = await brew();
    for (const role of ["sales", "warehouse"] as const) {
      const actor = await makeStaffCtx(breweryId, role);
      await expect(release(source, 10, "2026-09-03", crypto.randomUUID(), actor)).rejects.toThrow();
      const session = await staffSession(actor.userId, false);
      await expect(session.query("select public.release_tank_for_packaging($1,$2,'2026-09-03',10,$3)",
        [breweryId, source.occupancyId, crypto.randomUUID()])).rejects.toThrow();
    }
    const other = await makeStaffCtx((await makeBrewery()).id, "admin");
    await expect(release(source, 10, "2026-09-03", crypto.randomUUID(), other)).rejects.toThrow(/occupancy not found/);
    const session = await staffSession(other.userId, false);
    await expect(session.query("select public.release_tank_for_packaging($1,$2,'2026-09-03',10,$3)",
      [breweryId, source.occupancyId, crypto.randomUUID()])).rejects.toThrow();
    const authorized = await staffSession(brewer.userId, false);
    for (const amount of [null, -1, "NaN", "Infinity", "-Infinity"]) {
      await expect(authorized.query("select public.release_tank_for_packaging($1,$2,'2026-09-03',$3::numeric,$4)",
        [breweryId, source.occupancyId, amount, crypto.randomUUID()])).rejects.toThrow(/nonnegative and finite/);
    }
    expect((await release(source, 10, "2026-09-03", crypto.randomUUID(), owner)).bbl).toBe(10);
  });
});

describe("pending packaging dates and filing serialization", () => {
  it("rejects future days, pre-occupancy days, and every later physical source entry", async () => {
    const source = await brew();
    await expect(release(source, 10, "2099-01-01")).rejects.toThrow(/future/);
    await expect(release(source, 10, "2026-08-31")).rejects.toThrow(/did not hold this beer/);
    for (const kind of ["reading", "transfer", "adjustment", "brew", "addition"] as const) {
      const f = await brew();
      let amount = 10;
      if (kind === "reading") await runCommand("record_fermentation_reading", { occupancyId: f.occupancyId, at: "2026-09-04T12:00:00Z", gravityPlato: 3 }, brewer);
      if (kind === "transfer") {
        const target = await runCommand("upsert_vessel", { name: `Later ${crypto.randomUUID()}`, kind: "brite", capacityBbl: 100 }, owner) as { id: string };
        await runCommand("record_cellar_transfer", { fromOccupancyId: f.occupancyId, toVesselId: target.id, volumeBbl: 1, lossBbl: 0, transferredOn: "2026-09-04" }, brewer);
        amount = 9;
      }
      if (kind === "adjustment") {
        insertFixture("volume_adjustments", { brewery_id: breweryId, occupancy_id: f.occupancyId, bbl: 1, reason: "measurement", at: "2026-09-04T12:00:00Z", created_by: brewer.userId });
        amount = 11;
      }
      if (kind === "brew") {
        await runCommand("record_brew_day", { batchId: f.batchId, vesselId: f.vesselId, initialBbl: 1, brewedOn: "2026-09-04", actuals: [], confirmEmpty: true }, brewer);
        amount = 11;
      }
      if (kind === "addition") {
        const materialId = await seedMaterial(breweryId, { name: `Pending salt ${crypto.randomUUID()}`, category: "other" });
        const location = await seedLocation(breweryId);
        await seedMovement(breweryId, { materialId, locationId: location.id, binId: location.binId, qty: 1, createdBy: brewer.userId });
        await runCommand("record_batch_addition", { occupancyId: f.occupancyId, materialId, qty: 1, stage: "fermentation" }, brewer);
      }
      await expect(release(f, amount)).rejects.toThrow(/entries after 2026-09-03/);
      expect(sql(`select ended_at is null from vessel_occupancies where id='${f.occupancyId}'`, true)).toEqual(["t"]);
    }
  });

  it("dates previous packaged beer by its lot day, not its late closing time", async () => {
    const source = await brew();
    const run = await plan(source);
    const location = await seedLocation(breweryId);
    await runCommand("update_packaging_run", { runId: run.id, startedAt: new Date().toISOString() }, brewer);
    await closeWithConfirmedMaterials({ runId: run.id, bblDrawn: 1, outputs: [{ skuId: source.skuId, qtyActual: 100 }],
      lotCode: `PENDING-${crypto.randomUUID()}`, packagedOn: "2026-09-03", locationId: location.id, binId: location.binId }, brewer);
    await expect(release(source, 9, "2026-09-02")).rejects.toThrow(/entries after/);
    expect((await release(source, 9)).bbl).toBe(9);
  });

  it("ignores later reclassification legs without removing the original physical loss", async () => {
    const source = await brew();
    const [loss] = insertFixture<{ id: string }>("volume_adjustments", {
      brewery_id: breweryId, occupancy_id: source.occupancyId, bbl: -1,
      reason: "loss", removal_class: "loss", created_by: brewer.userId, at: "2026-09-02T12:00:00Z",
    });
    await runCommand("reattribute_loss", { adjustmentId: loss.id, bbl: 0.5, classification: "destruction" }, owner);
    expect((await release(source, 9)).bbl).toBe(9);
    expect(volume(source.occupancyId)).toBe(9);
    expect(sql(`select bbl from volume_adjustments where id='${loss.id}'`, true).map(Number)).toEqual([-1]);
  });

  it("blocks filings ending on or after the pending day, including later nonoverlapping periods", async () => {
    await release(await brew());
    for (const [periodStart, periodEnd] of [["2026-09-01", "2026-09-30"], ["2026-10-01", "2026-10-31"]]) {
      await expect(runCommand("file_compliance_report", { jurisdiction: "TTB", periodStart, periodEnd }, owner)).rejects.toThrow(/packaging.*pending|reconcil/i);
    }
    await expect(runCommand("file_compliance_report", { jurisdiction: "TTB", periodStart: "2026-08-01", periodEnd: "2026-08-31" }, owner)).resolves.toMatchObject({ period_end: "2026-08-31" });
  });

  it("names the unreconciled barrels in every report that will refuse to file, until they are resolved", async () => {
    const source = await brew();
    const report = (periodStart: string, periodEnd: string) => runCommand("generate_compliance_report", { jurisdiction: "TTB", periodStart, periodEnd }, owner) as Promise<Report>;
    expect(await report("2026-09-01", "2026-09-30")).toMatchObject({ warnings: [], figures: { inProcess: 10, balances: true } });
    await release(source);
    for (const [start, end] of [["2026-09-01", "2026-09-30"], ["2026-10-01", "2026-10-31"]]) {
      expect(await report(start, end)).toMatchObject({
        warnings: [expect.stringMatching(/^Pending FV .* was emptied on 2026-09-03 with 10 bbl awaiting packaging counts\./)],
        figures: { inProcess: 0, balances: false },
      });
    }
    expect(await report("2026-08-01", "2026-08-31")).toMatchObject({ warnings: [], figures: { balances: true } });
    await runCommand("resolve_pending_packaging", { occupancyId: source.occupancyId, emptiedOn: "2026-09-03", confirmInTankBbl: 10, emptyTankAction: "loss", reason: "All lost" }, brewer);
    expect(await report("2026-09-01", "2026-09-30")).toMatchObject({ warnings: [], figures: { balances: true, cellarRemovals: { loss: 10 } } });
  });

  it("refuses an already filed period without claiming the release request", async () => {
    const source = await brew();
    await admin.from("report_filings").insert({ brewery_id: breweryId, jurisdiction: "TTB", period_start: "2026-10-01", period_end: "2026-10-31",
      figures: {}, filed_at: "2026-11-01T12:00:00Z", filed_by: owner.userId }).throwOnError();
    const requestId = crypto.randomUUID();
    await expect(release(source, 10, "2026-09-03", requestId)).rejects.toThrow(/report is filed.*ending on or after/);
    expect(requestCount(requestId)).toEqual(["0"]);
    expect(sql(`select ended_at is null from vessel_occupancies where id='${source.occupancyId}'`, true)).toEqual(["t"]);
  });

  it("waits for a transfer and rechecks its exact committed balance", async () => {
    const source = await brew();
    const target = await runCommand("upsert_vessel", { name: `Race ${crypto.randomUUID()}`, kind: "brite", capacityBbl: 100 }, owner) as { id: string };
    const a = await staffSession(brewer.userId);
    const b = await staffSession(brewer.userId, false);
    await a.query("select public.record_cellar_transfer($1,$2,$3,1,0,$4,null,'2026-09-02')", [breweryId, source.occupancyId, target.id, crypto.randomUUID()]);
    await a.query("reset role");
    const pid = (await b.query("select pg_backend_pid() pid")).rows[0].pid;
    const requestId = crypto.randomUUID();
    const pending = b.query("select public.release_tank_for_packaging($1,$2,'2026-09-03',10,$3)", [breweryId, source.occupancyId, requestId]);
    pending.catch(() => {});
    await expect.poll(async () => (await a.query("select wait_event_type from pg_stat_activity where pid=$1", [pid])).rows[0]?.wait_event_type, { timeout: 3000 }).toBe("Lock");
    await a.query("commit");
    await expect(pending).rejects.toThrow(/now holds 9 bbl/);
    expect(requestCount(requestId)).toEqual(["0"]);
    expect((await release(source, 9, "2026-09-03", requestId)).bbl).toBe(9);
  });

  it("makes completion wait for release, then refuses without posting a loss", async () => {
    const source = await brew();
    const a = await staffSession(brewer.userId);
    const b = await staffSession(brewer.userId, false);
    await a.query("select public.release_tank_for_packaging($1,$2,'2026-09-03',10,$3)", [breweryId, source.occupancyId, crypto.randomUUID()]);
    await a.query("reset role");
    const pid = (await b.query("select pg_backend_pid() pid")).rows[0].pid;
    const requestId = crypto.randomUUID();
    const pending = b.query("select public.complete_batch($1,$2,$3,10)", [breweryId, source.batchId, requestId]);
    pending.catch(() => {});
    await expect.poll(async () => (await a.query("select wait_event_type from pg_stat_activity where pid=$1", [pid])).rows[0]?.wait_event_type, { timeout: 3000 }).toBe("Lock");
    await a.query("commit");
    await expect(pending).rejects.toThrow(/packaging.*pending|reconcil/i);
    expect(requestCount(requestId)).toEqual(["0"]);
    expect(sql(`select count(*) from volume_adjustments where brewery_id='${breweryId}'`, true)).toEqual(["0"]);
  });

  it("makes a concurrent filing wait for release, then refuses the unresolved packaging", async () => {
    const source = await brew();
    const a = await staffSession(brewer.userId);
    const b = await staffSession(owner.userId, false);
    await a.query("select public.release_tank_for_packaging($1,$2,'2026-09-03',10,$3)", [breweryId, source.occupancyId, crypto.randomUUID()]);
    await a.query("reset role");
    const pid = (await b.query("select pg_backend_pid() pid")).rows[0].pid;
    const requestId = crypto.randomUUID();
    const pending = b.query("select public.file_compliance_report($1,'TTB','2026-09-01','2026-09-30',null,$2)", [breweryId, requestId]);
    pending.catch(() => {});
    await expect.poll(async () => (await a.query("select wait_event_type from pg_stat_activity where pid=$1", [pid])).rows[0]?.wait_event_type, { timeout: 3000 }).toBe("Lock");
    await a.query("commit");
    await expect(pending).rejects.toThrow(/packaging.*pending|reconcil/i);
    expect(requestCount(requestId)).toEqual(["0"]);
    expect(sql(`select count(*) from report_filings where brewery_id='${breweryId}'`, true)).toEqual(["0"]);
  });
});
