import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { admin, closePgSessions, insertFixture, makeBrewery, makeStaffCtx, seedCatalog, seedLocation, seedMaterial, seedMovement, sql, staffSession } from "./helpers";
import { closeWithConfirmedMaterials } from "./packaging-fixture";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import "@/lib/commands/all";

type Loss = { occupancyId: string; batchId: string; adjustmentId: string; lostBbl: number; endedAt: string };
type Transfer = { to_occupancy: { id: string } };
type Brew = { batchId: string; occupancyId: string; vesselId: string; brandId: string; skuId: string };

let breweryId: string;
let brewer: Ctx;
let owner: Ctx;
let location: { id: string; binId: string };

beforeAll(async () => {
  breweryId = (await makeBrewery()).id;
  brewer = await makeStaffCtx(breweryId, "brewer");
  owner = await makeStaffCtx(breweryId, "admin");
  location = await seedLocation(breweryId);
});

afterEach(closePgSessions);

function tank() {
  return runCommand("upsert_vessel", {
    name: `Loss FV ${crypto.randomUUID()}`, kind: "fermenter", capacityBbl: 100,
  }, owner) as Promise<{ id: string }>;
}

async function brew(initialBbl = 10, actuals: object[] = []): Promise<Brew> {
  const catalog = await seedCatalog(breweryId, { product: `Loss ${crypto.randomUUID()}`, bblPerUnit: 0.01 });
  const vessel = await tank();
  const batch = await runCommand("schedule_batch", {
    intendedBrandId: catalog.brandId, plannedOn: "2026-09-01", plannedBbl: initialBbl,
  }, brewer) as { id: string };
  const day = await runCommand("record_brew_day", {
    batchId: batch.id, vesselId: vessel.id, initialBbl, brewedOn: "2026-09-01", actuals, confirmEmpty: !actuals.length,
  }, brewer) as { occupancy: { id: string } };
  return { batchId: batch.id, occupancyId: day.occupancy.id, vesselId: vessel.id, ...catalog };
}

async function move(source: Brew, volumeBbl = 8, transferredOn = "2026-09-02") {
  const destination = await tank();
  return runCommand("record_cellar_transfer", {
    fromOccupancyId: source.occupancyId, toVesselId: destination.id, volumeBbl, lossBbl: 0, transferredOn,
  }, brewer) as Promise<Transfer>;
}

function recordLoss(occupancyId: string, confirmInTankBbl = 2, lostOn?: string, requestId = crypto.randomUUID(), actor = brewer) {
  return runCommand("record_cellar_loss", { occupancyId, confirmInTankBbl, lostOn }, actor, {
    requestId, correlationId: crypto.randomUUID(),
  }) as Promise<Loss>;
}

async function packageBeer(source: Brew, packagedOn: string) {
  const run = await runCommand("schedule_packaging_run", {
    brandId: source.brandId, occupancyId: source.occupancyId, plannedOn: packagedOn,
    outputs: [{ skuId: source.skuId, qtyPlanned: 100 }],
  }, brewer) as { id: string };
  await runCommand("update_packaging_run", { runId: run.id, startedAt: new Date().toISOString() }, brewer);
  await closeWithConfirmedMaterials({
    runId: run.id, bblDrawn: 1, outputs: [{ skuId: source.skuId, qtyActual: 100 }],
    lotCode: `LOSS-${crypto.randomUUID()}`, packagedOn, locationId: location.id, binId: location.binId,
  }, brewer);
}

function tankVolume(occupancyId: string) {
  return Number(sql(`select bbl from occupancy_volumes where occupancy_id='${occupancyId}'`, true)[0]);
}

function requestCount(requestId: string) {
  return sql(`select count(*) from private.command_requests where actor_id='${brewer.userId}' and request_id='${requestId}'`, true);
}

describe("record remaining cellar beer as loss", () => {
  it("empties only the source, conserves the batch and replays without another removal", async () => {
    const source = await brew();
    const moved = await move(source);
    const requestId = crypto.randomUUID();
    const loss = await recordLoss(source.occupancyId, 2, undefined, requestId);
    expect(loss).toMatchObject({ occupancyId: source.occupancyId, batchId: source.batchId, lostBbl: 2 });
    expect(await recordLoss(source.occupancyId, 2, undefined, requestId)).toEqual(loss);
    await expect(recordLoss(source.occupancyId, 1, undefined, requestId)).rejects.toThrow(/different payload/);
    await expect(recordLoss(source.occupancyId, 2, "2026-09-03", requestId)).rejects.toThrow(/different payload/);
    expect(tankVolume(source.occupancyId)).toBe(0);
    expect(tankVolume(moved.to_occupancy.id)).toBe(8);
    expect(sql(`select ended_at='${loss.endedAt}' from vessel_occupancies where id='${source.occupancyId}'`, true)).toEqual(["t"]);
    expect(sql(`select ended_at is null from vessel_occupancies where id='${moved.to_occupancy.id}'`, true)).toEqual(["t"]);
    expect(sql(`select closed_at is null and completion_adjustment_id is null from batches where id='${source.batchId}'`, true)).toEqual(["t"]);
    expect(sql(`select count(*) from volume_adjustments where occupancy_id='${source.occupancyId}'`, true)).toEqual(["1"]);
    expect(sql(`select bbl=-2 and reason='loss' and removal_class='loss' and affects_occupancy
      and created_by='${brewer.userId}' and reclassification_id is null from volume_adjustments where id='${loss.adjustmentId}'`, true)).toEqual(["t"]);

    const preview = await runCommand("get_batch_completion_preview", { batchId: source.batchId }, brewer) as {
      baselineBbl: number; attributedBbl: number; residualBbl: number; inTankBbl: number;
    };
    expect(preview).toMatchObject({ baselineBbl: 10, attributedBbl: 2, residualBbl: 8, inTankBbl: 8 });
    // Completing the remaining tank accounts only for its 8 bbl, not the heel again.
    const done = await runCommand("complete_batch", { batchId: source.batchId, confirmInTankBbl: 8 }, brewer) as { adjustmentId: string };
    expect(sql(`select -sum(bbl) from volume_adjustments where occupancy_id in ('${source.occupancyId}','${moved.to_occupancy.id}')`, true).map(Number)).toEqual([10]);
    expect(sql(`select bbl from volume_adjustments where id='${done.adjustmentId}'`, true).map(Number)).toEqual([-8]);
  });

  it("shows original losses in effective order across tanks, through reclassification and completion", async () => {
    const source = await brew(22);
    const day = () => runCommand("get_brew_day", { batchId: source.batchId }, brewer);
    expect(await day()).toMatchObject({ lossHistory: { baselineBbl: 22, losses: [] }, packagedBbl: null });
    const moved = await move(source, 17.5);
    const destination = await tank();
    await runCommand("record_cellar_transfer", {
      fromOccupancyId: moved.to_occupancy.id, toVesselId: destination.id, volumeBbl: 17, lossBbl: 0.5,
    }, brewer);
    // Enter the earlier loss last, after the receiving tank has also emptied.
    const earlier = await recordLoss(source.occupancyId, 4.5, "2026-09-03");
    await runCommand("reattribute_loss", { adjustmentId: earlier.adjustmentId, bbl: 1, classification: "destruction" }, owner);
    const nameOf = (occupancyId: string) => sql(`select v.name from vessel_occupancies o join vessels v on v.id=o.vessel_id where o.id='${occupancyId}'`, true)[0];
    const transfers = [
      { id: earlier.adjustmentId, on: "2026-09-03", vesselName: nameOf(source.occupancyId), kind: "transfer", bbl: 4.5 },
      { vesselName: nameOf(moved.to_occupancy.id), kind: "transfer", bbl: 0.5 },
    ];
    expect(await day()).toMatchObject({ lossHistory: { baselineBbl: 22, losses: transfers }, writeOffBbl: null, packagedBbl: null });
    const done = await runCommand("complete_batch", { batchId: source.batchId, confirmInTankBbl: 17 }, brewer) as { adjustmentId: string };
    expect(await day()).toMatchObject({
      writeOffBbl: 17, packagedBbl: 0,
      lossHistory: { baselineBbl: 22, losses: [...transfers, { id: done.adjustmentId, kind: "completion", bbl: 17 }] },
    });
  });

  it("conserves a split batch without completing either beer", async () => {
    const source = await brew();
    const next = await runCommand("schedule_batch", {
      intendedBrandId: source.brandId, plannedOn: "2026-09-02", plannedBbl: 8,
    }, brewer) as { id: string };
    const moved = await runCommand("record_cellar_transfer", {
      fromOccupancyId: source.occupancyId, toVesselId: (await tank()).id,
      toBatchId: next.id, volumeBbl: 8, lossBbl: 0, transferredOn: "2026-09-02",
    }, brewer) as Transfer;
    await recordLoss(source.occupancyId);
    expect(await runCommand("get_brew_day", { batchId: source.batchId }, brewer))
      .toMatchObject({ lossHistory: { baselineBbl: 2, losses: [{ bbl: 2 }] } });
    expect(await runCommand("get_brew_day", { batchId: next.id }, brewer))
      .toMatchObject({ lossHistory: { baselineBbl: 8, losses: [] } });
    expect(await runCommand("get_batch_completion_preview", { batchId: source.batchId }, brewer))
      .toMatchObject({ baselineBbl: 2, attributedBbl: 2, residualBbl: 0, inTankBbl: 0 });
    expect(await runCommand("get_batch_completion_preview", { batchId: next.id }, brewer))
      .toMatchObject({ baselineBbl: 8, attributedBbl: 0, residualBbl: 8, inTankBbl: 8 });
    expect(tankVolume(moved.to_occupancy.id)).toBe(8);
    expect(sql(`select count(*) from batches where id in ('${source.batchId}','${next.id}') and closed_at is null`, true)).toEqual(["2"]);
  });

  it("waits for a concurrent transfer and rechecks its committed volume", async () => {
    const source = await brew();
    await move(source);
    const target = await tank();
    const a = await staffSession(brewer.userId);
    const b = await staffSession(brewer.userId, false);
    await a.query("select public.record_cellar_transfer($1,$2,$3,0.5,0,$4)", [breweryId, source.occupancyId, target.id, crypto.randomUUID()]);
    await a.query("reset role");
    const pid = (await b.query("select pg_backend_pid() pid")).rows[0].pid;
    const requestId = crypto.randomUUID();
    const pending = b.query("select public.record_cellar_loss($1,$2,2,$3)", [breweryId, source.occupancyId, requestId]);
    pending.catch(() => {});
    await expect.poll(async () =>
      (await a.query("select wait_event_type from pg_stat_activity where pid=$1", [pid])).rows[0]?.wait_event_type,
    { timeout: 3000 }).toBe("Lock");
    await a.query("commit");
    await expect(pending).rejects.toThrow(/now holds 1.5 bbl/);
    expect(requestCount(requestId)).toEqual(["0"]);
    expect((await b.query("select public.record_cellar_loss($1,$2,1.5,$3) result", [breweryId, source.occupancyId, requestId])).rows[0].result.lostBbl).toBe(1.5);
    expect(tankVolume(source.occupancyId)).toBe(0);
  });

  it("requires the exact current positive volume and leaves failed requests retryable", async () => {
    const source = await brew();
    await move(source);
    const requestId = crypto.randomUUID();
    await expect(recordLoss(source.occupancyId, 1, undefined, requestId)).rejects.toThrow(/now holds 2 bbl/);
    expect(requestCount(requestId)).toEqual(["0"]);
    insertFixture("volume_adjustments", {
      brewery_id: breweryId, occupancy_id: source.occupancyId, bbl: 0.00000001,
      reason: "measurement", created_by: brewer.userId,
    });
    await expect(recordLoss(source.occupancyId, 2, undefined, requestId)).rejects.toThrow(/confirm again/);
    expect(requestCount(requestId)).toEqual(["0"]);
    const loss = await recordLoss(source.occupancyId, 2.00000001, undefined, requestId);
    expect(loss.lostBbl).toBe(2.00000001);
    expect(tankVolume(source.occupancyId)).toBe(0);
  });

  it("refuses unknown, closed, non-source and zero-volume occupancies without a ledger write", async () => {
    await expect(recordLoss(crypto.randomUUID())).rejects.toThrow(/occupancy not found/);
    const untouched = await brew();
    await expect(recordLoss(untouched.occupancyId, 10)).rejects.toThrow(/no outbound cellar transfer/);
    const source = await brew();
    const moved = await move(source);
    await expect(recordLoss(moved.to_occupancy.id, 8)).rejects.toThrow(/no outbound cellar transfer/);
    expect(sql(`select count(*) from volume_adjustments where occupancy_id='${source.occupancyId}'`, true)).toEqual(["0"]);
    insertFixture("volume_adjustments", {
      brewery_id: breweryId, occupancy_id: source.occupancyId, bbl: -2,
      reason: "loss", removal_class: "loss", created_by: brewer.userId,
    });
    await expect(recordLoss(source.occupancyId, 2)).rejects.toThrow(/no positive tank volume/);
    const empty = await brew();
    await move(empty, 10);
    await expect(recordLoss(empty.occupancyId)).rejects.toThrow(/occupancy is closed/);
    expect(sql(`select count(*) from volume_adjustments where occupancy_id in ('${untouched.occupancyId}','${moved.to_occupancy.id}','${empty.occupancyId}')`, true)).toEqual(["0"]);
  });

  it("enforces brewer/admin and tenant boundaries at the RPC itself", async () => {
    const source = await brew();
    await move(source);
    const sales = await makeStaffCtx(breweryId, "sales");
    const other = await makeStaffCtx((await makeBrewery()).id, "admin");
    for (const actor of [sales, other]) {
      const session = await staffSession(actor.userId, false);
      await expect(session.query("select public.record_cellar_loss($1,$2,2,$3)", [breweryId, source.occupancyId, crypto.randomUUID()])).rejects.toThrow();
    }
    await expect(recordLoss(source.occupancyId, 2, undefined, crypto.randomUUID(), other)).rejects.toThrow(/occupancy not found/);
    const session = await staffSession(brewer.userId, false);
    for (const invalid of [null, "0", "-1", "NaN", "Infinity", "-Infinity"]) {
      await expect(session.query("select public.record_cellar_loss($1,$2,$3::numeric,$4)", [breweryId, source.occupancyId, invalid, crypto.randomUUID()]))
        .rejects.toThrow(/acknowledged volume must be positive and finite/);
    }
    expect((await recordLoss(source.occupancyId, 2, undefined, crypto.randomUUID(), owner)).lostBbl).toBe(2);
  });

  it("refuses to strand an active packaging draw but allows an unstarted plan", async () => {
    const source = await brew();
    await move(source);
    const run = await runCommand("schedule_packaging_run", {
      brandId: source.brandId, occupancyId: source.occupancyId, plannedOn: "2026-09-03",
      outputs: [{ skuId: source.skuId, qtyPlanned: 100 }],
    }, brewer) as { id: string };
    await runCommand("update_packaging_run", { runId: run.id, startedAt: new Date().toISOString() }, brewer);
    const requestId = crypto.randomUUID();
    await expect(recordLoss(source.occupancyId, 2, undefined, requestId)).rejects.toThrow(/started packaging run still draws from this tank/);
    expect(requestCount(requestId)).toEqual(["0"]);
    expect(tankVolume(source.occupancyId)).toBe(2);
    await closeWithConfirmedMaterials({
      runId: run.id, bblDrawn: 1, outputs: [{ skuId: source.skuId, qtyActual: 100 }],
      lotCode: `LOSS-${crypto.randomUUID()}`, packagedOn: "2026-09-03", locationId: location.id, binId: location.binId,
    }, brewer);
    expect((await recordLoss(source.occupancyId, 1, undefined, requestId)).lostBbl).toBe(1);

    const planned = await brew();
    await move(planned);
    const pending = await runCommand("schedule_packaging_run", {
      brandId: planned.brandId, occupancyId: planned.occupancyId, plannedOn: "2026-09-03", outputs: [],
    }, brewer) as { id: string };
    await recordLoss(planned.occupancyId);
    await expect(runCommand("update_packaging_run", { runId: pending.id, startedAt: new Date().toISOString() }, brewer))
      .rejects.toThrow(/occupancy is closed/);
  });
});

describe("cellar loss dated on an earlier brewery day", () => {
  it("ends only that stay on the chosen day and makes the tank available for its next brew", async () => {
    const source = await brew();
    const moved = await move(source);
    // A later reading on the other tank does not prevent emptying this one earlier.
    await runCommand("record_fermentation_reading", { occupancyId: moved.to_occupancy.id, at: new Date().toISOString(), gravityPlato: 3 }, brewer);
    const loss = await recordLoss(source.occupancyId, 2, "2026-09-02");
    expect(sql(`select ended_at = ('2026-09-03'::timestamp at time zone w.timezone) - interval '1 microsecond'
      from vessel_occupancies o join breweries w on w.id=o.brewery_id where o.id='${source.occupancyId}'`, true)).toEqual(["t"]);
    const next = await runCommand("schedule_batch", {
      intendedBrandId: source.brandId, plannedOn: "2026-09-02", plannedBbl: 5,
    }, brewer) as { id: string };
    const day = await runCommand("record_brew_day", {
      batchId: next.id, vesselId: source.vesselId, initialBbl: 5, brewedOn: "2026-09-02", actuals: [], confirmEmpty: true,
    }, brewer) as { occupancy: { id: string } };
    expect(sql(`select started_at='${loss.endedAt}' from vessel_occupancies where id='${day.occupancy.id}'`, true)).toEqual(["t"]);
    expect(tankVolume(moved.to_occupancy.id)).toBe(8);
  });

  it("reports and reviews one physical loss in its effective month and can reattribute it", async () => {
    const source = await brew();
    await move(source);
    const period = { periodStart: "2026-09-01", periodEnd: "2026-09-30" };
    async function reportedLoss() {
      const report = await runCommand("generate_compliance_report", { jurisdiction: "TTB", ...period }, owner) as {
        figures: { cellarRemovals: { loss?: number } };
      };
      return report.figures.cellarRemovals.loss ?? 0;
    }
    const before = await reportedLoss();
    const loss = await recordLoss(source.occupancyId, 2, "2026-09-03");
    expect(await reportedLoss()).toBe(before + 2);
    const review = await runCommand("get_loss_review", period, owner) as { adjustment_id: string; remaining_bbl: string }[];
    expect(Number(review.find(row => row.adjustment_id === loss.adjustmentId)!.remaining_bbl)).toBe(2);
    expect(sql(`select d::text from private.report_cellar_removals('${breweryId}','2026-09-01','2026-09-30') where id='${loss.adjustmentId}'`, true)).toEqual(["2026-09-03"]);
    expect(sql(`select bbl from private.report_cellar_removals('${breweryId}','2026-09-01','2026-09-30') where id='${loss.adjustmentId}'`, true).map(Number)).toEqual([-2]);
    expect(sql(`select count(*) from private.report_cellar_removals('${breweryId}',current_date-1,current_date+1) where id='${loss.adjustmentId}'`, true)).toEqual(["0"]);
    const balance = JSON.parse(sql(`select private.batch_volume_balance('${breweryId}','${source.batchId}')`, true)[0]);
    expect(balance).toMatchObject({ baselineBbl: 10, attributedBbl: 2, residualBbl: 8 });
    await runCommand("reattribute_loss", { adjustmentId: loss.adjustmentId, bbl: 1, classification: "destruction" }, owner);
    const updated = await runCommand("get_loss_review", period, owner) as { adjustment_id: string; remaining_bbl: string }[];
    expect(Number(updated.find(row => row.adjustment_id === loss.adjustmentId)!.remaining_bbl)).toBe(1);
    // The reattributed barrel leaves the loss line in the loss's own month.
    expect(await reportedLoss()).toBe(before + 1);
    expect(tankVolume(source.occupancyId)).toBe(0);
    const after = JSON.parse(sql(`select private.batch_volume_balance('${breweryId}','${source.batchId}')`, true)[0]);
    expect(after).toEqual(balance);
  });

  it("refuses future dates, dates before occupancy, and dates before the outbound transfer", async () => {
    const source = await brew();
    await move(source);
    await expect(recordLoss(source.occupancyId, 2, "2099-01-01")).rejects.toThrow(/loss cannot be dated in the future/);
    await expect(recordLoss(source.occupancyId, 2, "2026-08-31")).rejects.toThrow(/tank did not hold this beer/);
    await expect(recordLoss(source.occupancyId, 2, "2026-09-01")).rejects.toThrow(/tank has entries after 2026-09-01/);
    expect(tankVolume(source.occupancyId)).toBe(2);
  });

  it("refuses dates before later readings, incoming transfers, physical adjustments, and additions", async () => {
    for (const entry of ["reading", "incoming", "adjustment", "addition"] as const) {
      const source = await brew();
      await move(source);
      let remaining = 2;
      if (entry === "reading") {
        await runCommand("record_fermentation_reading", { occupancyId: source.occupancyId, at: new Date().toISOString(), gravityPlato: 3 }, brewer);
      } else if (entry === "incoming") {
        const topUp = await brew(1);
        await runCommand("record_cellar_transfer", { fromOccupancyId: topUp.occupancyId, toVesselId: source.vesselId, volumeBbl: 1, lossBbl: 0 }, brewer);
        remaining = 3;
      } else if (entry === "adjustment") {
        insertFixture("volume_adjustments", { brewery_id: breweryId, occupancy_id: source.occupancyId, bbl: 1, reason: "measurement", created_by: brewer.userId });
        remaining = 3;
      } else {
        const materialId = await seedMaterial(breweryId, { name: `Loss salt ${crypto.randomUUID()}`, category: "other" });
        await seedMovement(breweryId, { materialId, locationId: location.id, binId: location.binId, qty: 1, createdBy: brewer.userId });
        await runCommand("record_batch_addition", { occupancyId: source.occupancyId, materialId, qty: 1, stage: "fermentation" }, brewer);
      }
      await expect(recordLoss(source.occupancyId, remaining, "2026-09-03")).rejects.toThrow(/tank has entries after 2026-09-03/);
      expect(tankVolume(source.occupancyId)).toBe(remaining);
    }
  });

  it("dates brew ingredients by their brew day, even when they were entered after the loss's day", async () => {
    const materialId = await seedMaterial(breweryId, { name: `Loss malt ${crypto.randomUUID()}`, category: "malt" });
    const ingredient = { materialId, locationId: location.id, binId: location.binId };
    await seedMovement(breweryId, { ...ingredient, qty: 5, createdBy: brewer.userId });
    const source = await brew(10, [{ ...ingredient, stage: "mash", qty: 5 }]);
    await move(source);
    expect((await recordLoss(source.occupancyId, 2, "2026-09-03")).lostBbl).toBe(2);
    expect(tankVolume(source.occupancyId)).toBe(0);
  });

  it("uses packaged-on rather than closing time and ignores nonphysical reclassification legs", async () => {
    const source = await brew();
    await move(source);
    await packageBeer(source, "2026-09-03");
    const adjustmentId = sql(`insert into volume_adjustments (brewery_id,occupancy_id,bbl,reason,removal_class,at,created_by)
      values ('${breweryId}','${source.occupancyId}',-0.25,'loss','loss','2026-09-03T12:00:00Z','${brewer.userId}') returning id`, true)[0];
    await runCommand("reattribute_loss", { adjustmentId, bbl: 0.25, classification: "destruction" }, owner);
    await expect(recordLoss(source.occupancyId, 0.75, "2026-09-02")).rejects.toThrow(/tank has entries after 2026-09-02/);
    expect((await recordLoss(source.occupancyId, 0.75, "2026-09-03")).lostBbl).toBe(0.75);
    expect(tankVolume(source.occupancyId)).toBe(0);
  });

  it("refuses to change an already filed period without closing the tank", async () => {
    const source = await brew();
    await move(source);
    const filing = (await admin.from("report_filings").insert({
      brewery_id: breweryId, jurisdiction: "TTB", period_start: "2026-09-01", period_end: "2026-09-30",
      figures: {}, filed_at: "2026-10-01T12:00:00Z", filed_by: owner.userId,
    }).select("id").single().throwOnError()).data!;
    const requestId = crypto.randomUUID();
    try {
      await expect(recordLoss(source.occupancyId, 2, "2026-09-03", requestId)).rejects.toThrow(/report is filed for a period ending on or after 2026-09-03/);
      expect(requestCount(requestId)).toEqual(["0"]);
      expect(tankVolume(source.occupancyId)).toBe(2);
    } finally {
      await admin.from("report_filings").delete().eq("id", filing.id).throwOnError();
    }
    expect((await recordLoss(source.occupancyId, 2, "2026-09-03", requestId)).lostBbl).toBe(2);
  });
});
