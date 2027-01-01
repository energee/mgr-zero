import { describe, expect, it } from "vitest";
import { ins, insertFixture, makeBrewery, makeStaffCtx, seedCatalog, seedLocation, seedMaterial, seedMovement, sql } from "./helpers";
import { runCommand } from "@/lib/commands/registry";
import type { Report, Filing } from "@/lib/commands/compliance";
import "@/lib/commands/all";

const SEPTEMBER = { jurisdiction: "TTB", periodStart: "2025-09-01", periodEnd: "2025-09-30" };

async function historicalPackaging(initialBbl = 1, laterBbl = 4, laterOn = "2025-10-01") {
  const brewery = await makeBrewery();
  const owner = await makeStaffCtx(brewery.id);
  const catalog = await seedCatalog(brewery.id, { packageType: "keg", bblPerUnit: 0.5 });
  const location = await seedLocation(brewery.id);
  const vessel = await ins("vessels", { brewery_id: brewery.id, name: "Historical source", kind: "fermenter", capacity_bbl: 20 });
  const batch = await runCommand("schedule_batch", { plannedOn: "2025-09-29", plannedBbl: initialBbl + laterBbl, intendedBrandId: catalog.brandId }, owner) as { id: string };
  const brewed = await runCommand("record_brew_day", { batchId: batch.id, vesselId: vessel.id, brewedOn: "2025-09-29", initialBbl, actuals: [], confirmEmpty: true }, owner) as { occupancy: { id: string } };
  await runCommand("record_brew_day", { batchId: batch.id, vesselId: vessel.id, brewedOn: laterOn, initialBbl: laterBbl, actuals: [], confirmEmpty: true }, owner);

  async function startRun() {
    const run = await runCommand("schedule_packaging_run", { brandId: catalog.brandId, occupancyId: brewed.occupancy.id, plannedOn: "2025-10-03", outputs: [{ skuId: catalog.skuId, qtyPlanned: 4 }] }, owner) as { id: string };
    await runCommand("update_packaging_run", { runId: run.id, startedAt: "2025-10-03T12:00:00Z" }, owner);
    const plan = await runCommand("get_packaging_close_plan", { runId: run.id }, owner) as { revision: string };
    return {
      runId: run.id, bblDrawn: 2, outputs: [{ skuId: catalog.skuId, qtyActual: 4 }],
      lotCode: `HISTORY-${run.id}`, packagedOn: "2025-09-30",
      locationId: location.id, binId: location.binId, actuals: [], planRevision: plan.revision,
    };
  }

  return { brewery, owner, catalog, location, occupancyId: brewed.occupancy.id, startRun };
}

describe("period-end beer in process (#1640)", () => {
  it("lowers past-month production and in-process together from 100 to 10", async () => {
    const brewery = await makeBrewery();
    const owner = await makeStaffCtx(brewery.id);
    const vessel = await ins("vessels", { brewery_id: brewery.id, name: "Reduced knockout", kind: "fermenter", capacity_bbl: 100 });
    const batch = await runCommand("schedule_batch", { plannedOn: "2025-09-20", plannedBbl: 100 }, owner) as { id: string };
    const brew = await runCommand("record_brew_day", { batchId: batch.id, vesselId: vessel.id, brewedOn: "2025-09-20", initialBbl: 100, actuals: [], confirmEmpty: true }, owner) as { record: { id: string } };
    await runCommand("correct_brew_record", { recordId: brew.record.id, reason: "Extra zero", initialBbl: 10, actuals: [], confirmEmpty: true }, owner);
    expect((await runCommand("generate_compliance_report", SEPTEMBER, owner) as Report).figures).toMatchObject({ beerProduced: 10, inProcess: 10 });
  });

  it("lets a backdated packaging close draw the corrected knockout before it was entered", async () => {
    const f = await historicalPackaging();
    const recordId = sql(`select id from brew_records where occupancy_id='${f.occupancyId}' and turn=1`, true)[0];
    await runCommand("correct_brew_record", { recordId, reason: "Missing knockout", initialBbl: 10, actuals: [], confirmEmpty: true }, f.owner);
    const input = await f.startRun();
    await runCommand("close_packaging_run", { ...input, bblDrawn: 4, outputs: [{ skuId: f.catalog.skuId, qtyActual: 8 }] }, f.owner);
    expect((await runCommand("generate_compliance_report", SEPTEMBER, f.owner) as Report).figures).toMatchObject({ beerProduced: 10, inProcess: 6, packaged: 4 });
  });

  it("rejects a knockout reduction that overdraws a past day even when a later turn hides it today", async () => {
    const f = await historicalPackaging(10, 5, "2025-10-05");
    const input = await f.startRun();
    await runCommand("close_packaging_run", { ...input, bblDrawn: 8, outputs: [{ skuId: f.catalog.skuId, qtyActual: 16 }] }, f.owner);
    const recordId = sql(`select id from brew_records where occupancy_id='${f.occupancyId}' and turn=1`, true)[0];
    const before = sql(`select to_jsonb(br) from brew_records br where occupancy_id='${f.occupancyId}' order by id`, true);
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    await expect(runCommand("correct_brew_record", { recordId, reason: "Recount", initialBbl: 5, actuals: [], confirmEmpty: true }, f.owner, execution)).rejects.toThrow(/negative tank volume on 2025-09-30/);
    expect(sql(`select to_jsonb(br) from brew_records br where occupancy_id='${f.occupancyId}' order by id`, true)).toEqual(before);
    expect(sql(`select count(*) from volume_adjustments where occupancy_id='${f.occupancyId}'`, true)).toEqual(["0"]);
    expect(sql(`select count(*) from private.command_requests where request_id='${execution.requestId}'`, true)).toEqual(["0"]);
  });

  it.each(["2025-09-29", "2025-10-15", "2025-10-31"])("refuses a first brew on %s without changing a filed October or using stock", async brewedOn => {
    const brewery = await makeBrewery();
    const owner = await makeStaffCtx(brewery.id);
    const vessel = await ins("vessels", { brewery_id: brewery.id, name: "Filed first turn", kind: "fermenter", capacity_bbl: 30 });
    const batch = await runCommand("schedule_batch", { plannedOn: brewedOn, plannedBbl: 10 }, owner) as { id: string };
    const location = await seedLocation(brewery.id);
    const materialId = await seedMaterial(brewery.id, { name: "Filed brew malt", category: "malt" });
    const source = { materialId, locationId: location.id, binId: location.binId };
    await seedMovement(brewery.id, { ...source, qty: 10, createdBy: owner.userId });
    const input = { batchId: batch.id, vesselId: vessel.id, brewedOn, initialBbl: 10, actuals: [{ ...source, stage: "mash", qty: 2 }] };
    const october = { jurisdiction: "TTB", periodStart: "2025-10-01", periodEnd: "2025-10-31" };
    const filed = await runCommand("file_compliance_report", october, owner) as Filing;
    expect(filed.figures.inProcess).toBe(0);

    await expect(runCommand("record_brew_day", input, owner)).rejects.toThrow("filed report already depends");
    expect(sql(`select brewed_on is null,
      (select count(*) from vessel_occupancies where batch_id='${batch.id}'),
      (select count(*) from brew_records where batch_id='${batch.id}'),
      (select count(*) from material_movements where material_id='${materialId}')
      from batches where id='${batch.id}'`, true)).toEqual(["t|0|0|1"]);
    expect((await runCommand("generate_compliance_report", october, owner) as Report).figures).toEqual(filed.figures);

    const later = await runCommand("record_brew_day", { ...input, brewedOn: "2025-11-01" }, owner);
    expect(later).toMatchObject({ record: { turn: 1 }, occupancy: { initial_bbl: 10 } });
    expect(Number(sql(`select sum(qty) from material_movements where material_id='${materialId}'`, true)[0])).toBe(8);
    expect((await runCommand("list_compliance_reports", october, owner) as { filings: Filing[] }).filings[0].figures).toEqual(filed.figures);
  });

  it("blocks earlier additional turns but preserves later turns, successful replays and saved snapshots", async () => {
    const brewery = await makeBrewery();
    const owner = await makeStaffCtx(brewery.id);
    const vessel = await ins("vessels", { brewery_id: brewery.id, name: "Filed dependency", kind: "fermenter", capacity_bbl: 20 });
    const batch = await runCommand("schedule_batch", { plannedOn: "2025-09-29", plannedBbl: 20 }, owner) as { id: string };
    const input = { batchId: batch.id, vesselId: vessel.id, brewedOn: "2025-09-29", initialBbl: 10, actuals: [], confirmEmpty: true };
    const brewExecution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const brewed = await runCommand("record_brew_day", input, owner, brewExecution);
    const secondInput = { ...input, brewedOn: "2025-09-30", initialBbl: 5 };
    const secondExecution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const second = await runCommand("record_brew_day", secondInput, owner, secondExecution);
    const october = { jurisdiction: "TTB", periodStart: "2025-10-01", periodEnd: "2025-10-31" };
    const filingExecution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const filed = await runCommand("file_compliance_report", october, owner, filingExecution) as Filing;
    expect(filed.figures.inProcess).toBe(15);
    for (const brewedOn of ["2025-09-30", "2025-10-01", "2025-10-15", "2025-10-31"]) {
      await expect(runCommand("record_brew_day", { ...input, brewedOn, initialBbl: 5 }, owner)).rejects.toThrow("filed report already depends");
    }
    await runCommand("record_brew_day", { ...input, brewedOn: "2025-11-01", initialBbl: 5 }, owner);
    expect((await runCommand("generate_compliance_report", october, owner) as Report).figures).toEqual(filed.figures);
    expect(await runCommand("file_compliance_report", october, owner, filingExecution)).toEqual(filed);
    expect(await runCommand("record_brew_day", input, owner, brewExecution)).toEqual(brewed);
    expect(await runCommand("record_brew_day", secondInput, owner, secondExecution)).toEqual(second);
    expect(Number(sql(`select initial_bbl from public.vessel_occupancies where batch_id='${batch.id}'`, true)[0])).toBe(20);
    expect(sql(`select count(*) from public.brew_records where batch_id='${batch.id}'`, true)).toEqual(["3"]);
    expect((await runCommand("list_compliance_reports", october, owner) as { filings: Filing[] }).filings[0].figures).toEqual(filed.figures);
  });

  it("rejects a backdated close against beer brewed later without committing any close effects", async () => {
    const f = await historicalPackaging();
    const input = await f.startRun();
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    await expect(runCommand("close_packaging_run", input, f.owner, execution)).rejects.toThrow("negative tank volume");
    expect(sql(`select closed_at is null from packaging_runs where id='${input.runId}'`, true)).toEqual(["t"]);
    for (const table of ["lots", "packaging_material_records"]) {
      const column = table === "lots" ? "packaging_run_id" : "run_id";
      expect(sql(`select count(*) from ${table} where ${column}='${input.runId}'`, true)).toEqual(["0"]);
    }
    expect(sql(`select count(*) from inventory_movements where ref='${input.runId}'`, true)).toEqual(["0"]);
    expect(sql(`select count(*) from private.command_requests where request_id='${execution.requestId}'`, true)).toEqual(["0"]);
    expect(sql(`select bbl from occupancy_volumes where occupancy_id='${f.occupancyId}'`, true)).toEqual(["5.000"]);
    const report = await runCommand("generate_compliance_report", SEPTEMBER, f.owner) as Report;
    expect(report.figures.inProcess).toBe(1);
    expect(report.figures.packaged).toBe(0);
  });

  it.each([
    { packagedOn: "2025-09-30", bblDrawn: 1, qtyActual: 2, inProcess: 0, packaged: 1 },
    { packagedOn: "2025-10-01", bblDrawn: 2, qtyActual: 4, inProcess: 1, packaged: 0 },
    { packagedOn: "2025-09-30", bblDrawn: 0, qtyActual: 0, inProcess: 1, packaged: 0 },
  ])("allows historically available backdating and zero draws: $packagedOn / $bblDrawn", async ({ packagedOn, bblDrawn, qtyActual, inProcess, packaged }) => {
    const f = await historicalPackaging();
    const input = { ...await f.startRun(), packagedOn, bblDrawn, outputs: [{ skuId: f.catalog.skuId, qtyActual }] };
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const closed = await runCommand("close_packaging_run", input, f.owner, execution);
    expect(await runCommand("close_packaging_run", input, f.owner, execution)).toEqual(closed);
    const filed = await runCommand("file_compliance_report", SEPTEMBER, f.owner) as Filing;
    expect(filed.figures).toMatchObject({ inProcess, packaged, balances: true });
  });

  it("rejects an earlier close that would overdraw a later draw before replenishment", async () => {
    const f = await historicalPackaging(5, 5, "2025-10-05");
    const later = await f.startRun();
    await runCommand("close_packaging_run", { ...later, packagedOn: "2025-10-02", bblDrawn: 4, outputs: [{ skuId: f.catalog.skuId, qtyActual: 8 }] }, f.owner);
    const earlier = await f.startRun();
    await expect(runCommand("close_packaging_run", earlier, f.owner)).rejects.toThrow("negative tank volume");
    expect(sql(`select bbl from occupancy_volumes where occupancy_id='${f.occupancyId}'`, true)).toEqual(["6.000"]);
    expect(sql(`select closed_at is null from packaging_runs where id='${earlier.runId}'`, true)).toEqual(["t"]);
  });

  it.each([false, true])("rejects historical draw corrections atomically, including later affected draws: %s", async (laterDraw) => {
    const f = laterDraw ? await historicalPackaging(5, 5, "2025-10-05") : await historicalPackaging();
    const input = await f.startRun();
    await runCommand("close_packaging_run", { ...input, bblDrawn: 1, outputs: [{ skuId: f.catalog.skuId, qtyActual: 2 }] }, f.owner);
    if (laterDraw) {
      await runCommand("close_packaging_run", { ...await f.startRun(), packagedOn: "2025-10-02", bblDrawn: 4, outputs: [{ skuId: f.catalog.skuId, qtyActual: 8 }] }, f.owner);
    }
    const before = await runCommand("get_packaging_run", { runId: input.runId }, f.owner);
    const ledger = sql(`select to_jsonb(m) from inventory_movements m where ref='${input.runId}' order by id`, true);
    await expect(runCommand("correct_packaging_run_outputs", {
      runId: input.runId, previousCorrectionId: null, reason: "Recount draw", bblDrawn: 2,
      outputs: [{ skuId: f.catalog.skuId, qtyActual: 4 }], locationId: f.location.id, binId: f.location.binId,
    }, f.owner)).rejects.toThrow("negative tank volume");
    expect(await runCommand("get_packaging_run", { runId: input.runId }, f.owner)).toEqual(before);
    expect(sql(`select to_jsonb(m) from inventory_movements m where ref='${input.runId}' order by id`, true)).toEqual(ledger);
    expect(await runCommand("get_packaging_output_corrections", { runId: input.runId }, f.owner)).toEqual({ corrections: [] });
  });

  it("lets a draw correction put beer back into a tank that older data already left negative", async () => {
    const f = await historicalPackaging();
    const input = await f.startRun();
    await runCommand("close_packaging_run", { ...input, bblDrawn: 1, outputs: [{ skuId: f.catalog.skuId, qtyActual: 2 }] }, f.owner);
    // Legacy data can predate the close guard: this draw leaves the tank at -2 bbl on Sep 30.
    const legacy = await ins("packaging_runs", { brewery_id: f.brewery.id, brand_id: f.catalog.brandId, occupancy_id: f.occupancyId, planned_on: "2025-09-30", started_at: "2025-10-03T12:00:00Z", closed_at: "2025-10-03T12:00:00Z", bbl_drawn: 2, created_by: f.owner.userId });
    await ins("lots", { brewery_id: f.brewery.id, packaging_run_id: legacy.id, brand_id: f.catalog.brandId, code: "LEGACY-NEGATIVE", packaged_on: "2025-09-30" });
    const correction = { runId: input.runId, previousCorrectionId: null, reason: "Recount draw", locationId: f.location.id, binId: f.location.binId };
    await expect(runCommand("correct_packaging_run_outputs", { ...correction, bblDrawn: 1.5, outputs: [{ skuId: f.catalog.skuId, qtyActual: 3 }] }, f.owner)).rejects.toThrow("negative tank volume");
    await runCommand("correct_packaging_run_outputs", { ...correction, bblDrawn: 0.5, outputs: [{ skuId: f.catalog.skuId, qtyActual: 1 }] }, f.owner);
    expect(sql(`select bbl_drawn from packaging_runs where id='${input.runId}'`, true)).toEqual(["0.500"]);
  });

  it("allows a draw correction that exactly exhausts historical volume and preserves its filing and replay", async () => {
    const f = await historicalPackaging();
    const input = await f.startRun();
    await runCommand("close_packaging_run", { ...input, bblDrawn: 0.5, outputs: [{ skuId: f.catalog.skuId, qtyActual: 1 }] }, f.owner);
    const correction = {
      runId: input.runId, previousCorrectionId: null, reason: "Correct draw to two kegs", bblDrawn: 1,
      outputs: [{ skuId: f.catalog.skuId, qtyActual: 2 }], locationId: f.location.id, binId: f.location.binId,
    };
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const corrected = await runCommand("correct_packaging_run_outputs", correction, f.owner, execution);
    const filed = await runCommand("file_compliance_report", SEPTEMBER, f.owner) as Filing;
    expect(filed.figures).toMatchObject({ inProcess: 0, packaged: 1, balances: true });
    expect(await runCommand("correct_packaging_run_outputs", correction, f.owner, execution)).toEqual(corrected);
    expect((await runCommand("generate_compliance_report", SEPTEMBER, f.owner) as Report).figures).toEqual(filed.figures);
  });

  it.each([
    { otherBbl: 0, draw: 2, inProcess: -1 },
    { otherBbl: 4, draw: 2, inProcess: 3 },
    { otherBbl: 4, draw: 1.001, inProcess: 4 },
  ])("blocks filing an individual negative tank even if masked or rounded away: $otherBbl / $draw", async ({ otherBbl, draw, inProcess }) => {
    const f = await historicalPackaging();
    // Legacy data can predate the close guard. The report must still refuse it.
    const run = await ins("packaging_runs", { brewery_id: f.brewery.id, brand_id: f.catalog.brandId, occupancy_id: f.occupancyId, planned_on: "2025-09-30", started_at: "2025-10-03T12:00:00Z", closed_at: "2025-10-03T12:00:00Z", bbl_drawn: draw, created_by: f.owner.userId });
    await ins("lots", { brewery_id: f.brewery.id, packaging_run_id: run.id, brand_id: f.catalog.brandId, code: "LEGACY-NEGATIVE", packaged_on: "2025-09-30" });
    if (otherBbl > 0) {
      const vessel = await ins("vessels", { brewery_id: f.brewery.id, name: "Positive tank", kind: "fermenter", capacity_bbl: 20 });
      const batch = await runCommand("schedule_batch", { plannedOn: "2025-09-29", plannedBbl: otherBbl }, f.owner) as { id: string };
      await runCommand("record_brew_day", { batchId: batch.id, vesselId: vessel.id, brewedOn: "2025-09-29", initialBbl: otherBbl, actuals: [], confirmEmpty: true }, f.owner);
    }
    const report = await runCommand("generate_compliance_report", SEPTEMBER, f.owner) as Report;
    expect(report.figures.inProcess).toBe(inProcess);
    expect(report.figures.balances).toBe(false);
    expect(report.warnings).toContainEqual(expect.stringMatching(/Historical source.*negative tank volume/));
    await expect(runCommand("file_compliance_report", SEPTEMBER, f.owner)).rejects.toThrow("negative tank volume");
    expect((await runCommand("list_compliance_reports", SEPTEMBER, f.owner) as { filings: Filing[] }).filings).toEqual([]);
  });

  it("keeps current and upcoming periods live to date, without claiming a future period-end balance", async () => {
    const brewery = await makeBrewery();
    const owner = await makeStaffCtx(brewery.id);
    const [today, tomorrow] = sql(`select (now() at time zone timezone)::date, (now() at time zone timezone)::date + 1 from breweries where id='${brewery.id}'`, true)[0].split("|");
    const year = Number(today.slice(0, 4));
    const vessel = await ins("vessels", { brewery_id: brewery.id, name: "Live tank", kind: "fermenter", capacity_bbl: 20 });
    const batch = await runCommand("schedule_batch", { plannedOn: today, plannedBbl: 15 }, owner) as { id: string };
    await runCommand("record_brew_day", { batchId: batch.id, vesselId: vessel.id, brewedOn: today, initialBbl: 10, actuals: [], confirmEmpty: true }, owner);
    const later = await runCommand("record_brew_day", { batchId: batch.id, vesselId: vessel.id, brewedOn: today, initialBbl: 5, actuals: [], confirmEmpty: true }, owner) as { record: { id: string } };
    // Legacy future turns remain readable, though new brews cannot be dated ahead.
    sql(`update brew_records set brewed_on='${tomorrow}' where id='${later.record.id}'`);
    for (const reportYear of [year, year + 1]) {
      const report = await runCommand("generate_compliance_report", { jurisdiction: "TTB", periodStart: `${reportYear}-01-01`, periodEnd: `${reportYear}-12-31` }, owner) as Report;
      expect(report.figures.inProcess).toBe(10);
      expect(report.figures).not.toHaveProperty("inProcessAsOf");
    }
  });

  it("replays tank history at brewery-local midnight, including tanks emptied later and excluding later turns", async () => {
    const brewery = await makeBrewery();
    const owner = await makeStaffCtx(brewery.id);
    const catalog = await seedCatalog(brewery.id);
    const vessel = await ins("vessels", { brewery_id: brewery.id, name: "Source", kind: "fermenter", capacity_bbl: 30 });
    const targetVessel = await ins("vessels", { brewery_id: brewery.id, name: "Target", kind: "fermenter", capacity_bbl: 30 });
    const batch = await runCommand("schedule_batch", { plannedOn: "2025-09-01", plannedBbl: 15, intendedBrandId: catalog.brandId }, owner) as { id: string };
    const brewed = await runCommand("record_brew_day", { batchId: batch.id, vesselId: vessel.id, brewedOn: "2025-09-01", initialBbl: 10, actuals: [], confirmEmpty: true }, owner) as { occupancy: { id: string } };
    await runCommand("record_brew_day", { batchId: batch.id, vesselId: vessel.id, brewedOn: "2025-10-05", initialBbl: 5, actuals: [], confirmEmpty: true }, owner);
    const source = brewed.occupancy.id;
    const target = await ins("vessel_occupancies", { brewery_id: brewery.id, vessel_id: targetVessel.id, batch_id: batch.id, initial_bbl: 0, started_at: "2025-09-20T12:00:00Z" });
    await ins("transfers", { brewery_id: brewery.id, from_occupancy_id: source, to_occupancy_id: target.id, bbl: 4, at: "2025-09-20T12:00:00Z", created_by: owner.userId });
    await ins("transfers", { brewery_id: brewery.id, from_occupancy_id: source, to_occupancy_id: target.id, bbl: 2, at: "2025-10-05T12:00:00Z", created_by: owner.userId });
    insertFixture("volume_adjustments", [
      { brewery_id: brewery.id, occupancy_id: source, bbl: -1, reason: "loss", at: "2025-10-01T03:59:59Z", created_by: owner.userId },
      { brewery_id: brewery.id, occupancy_id: source, bbl: -2, reason: "loss", at: "2025-10-01T04:00:00Z", created_by: owner.userId },
      { brewery_id: brewery.id, occupancy_id: target.id, bbl: -0.5, reason: "loss", at: "2025-09-21T12:00:00Z", created_by: owner.userId },
    ]);
    const packaging = await ins("packaging_runs", { brewery_id: brewery.id, brand_id: catalog.brandId, occupancy_id: source, planned_on: "2025-09-25", started_at: "2025-09-25T12:00:00Z", closed_at: "2025-10-10T12:00:00Z", bbl_drawn: 3, created_by: owner.userId });
    await ins("lots", { brewery_id: brewery.id, packaging_run_id: packaging.id, brand_id: catalog.brandId, code: "PERIOD-END", packaged_on: "2025-09-25" });
    sql(`update vessel_occupancies set ended_at='2025-10-12T12:00:00Z' where id='${source}'`);
    // Reused vessels must not count either an occupancy already ended or one not started yet.
    await ins("vessel_occupancies", { brewery_id: brewery.id, vessel_id: vessel.id, batch_id: batch.id, initial_bbl: 9, started_at: "2025-08-01T12:00:00Z", ended_at: "2025-08-31T12:00:00Z" });
    await ins("vessel_occupancies", { brewery_id: brewery.id, vessel_id: vessel.id, batch_id: batch.id, initial_bbl: 7, started_at: "2025-10-12T12:00:00Z" });
    const report = await runCommand("generate_compliance_report", SEPTEMBER, owner) as Report;
    // Source: 10 knockout - 4 transfer - 1 loss - 3 packaged = 2; target: 4 - 0.5 = 3.5.
    expect(report.figures.inProcess).toBe(5.5);
    expect(report.figures.inProcessAsOf).toBe("2025-09-30");
    expect(report.figures.balances).toBe(true);
  });

  it("files the period-end quantity, not today's tank balance, and preserves the saved snapshot", async () => {
    const brewery = await makeBrewery();
    const owner = await makeStaffCtx(brewery.id);
    const catalog = await seedCatalog(brewery.id, { bblPerUnit: 0.5 });
    const location = await seedLocation(brewery.id);
    const vessel = await ins("vessels", { brewery_id: brewery.id, name: "Filing tank", kind: "fermenter", capacity_bbl: 20 });
    const batch = await runCommand("schedule_batch", { plannedOn: "2025-09-01", plannedBbl: 10, intendedBrandId: catalog.brandId }, owner) as { id: string };
    const brewed = await runCommand("record_brew_day", { batchId: batch.id, vesselId: vessel.id, brewedOn: "2025-09-01", initialBbl: 10, actuals: [], confirmEmpty: true }, owner) as { occupancy: { id: string } };
    const run = await runCommand("schedule_packaging_run", { brandId: catalog.brandId, occupancyId: brewed.occupancy.id, plannedOn: "2025-09-25", outputs: [{ skuId: catalog.skuId, qtyPlanned: 6 }] }, owner) as { id: string };
    await runCommand("update_packaging_run", { runId: run.id, startedAt: "2025-09-25T12:00:00Z" }, owner);
    const plan = await runCommand("get_packaging_close_plan", { runId: run.id }, owner) as { revision: string };
    await runCommand("close_packaging_run", { runId: run.id, bblDrawn: 3, outputs: [{ skuId: catalog.skuId, qtyActual: 6 }], lotCode: "LATE-ENTRY", packagedOn: "2025-09-25", locationId: location.id, binId: location.binId, actuals: [], planRevision: plan.revision }, owner);
    insertFixture("volume_adjustments", { brewery_id: brewery.id, occupancy_id: brewed.occupancy.id, bbl: -2, reason: "loss", created_by: owner.userId });
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const filed = await runCommand("file_compliance_report", SEPTEMBER, owner, execution) as Filing;
    expect(filed.figures.inProcess).toBe(7);
    expect(filed.figures.inProcessAsOf).toBe("2025-09-30");
    expect(filed.figures.packaged).toBe(3);
    insertFixture("volume_adjustments", { brewery_id: brewery.id, occupancy_id: brewed.occupancy.id, bbl: -1, reason: "loss", created_by: owner.userId });
    const regenerated = await runCommand("generate_compliance_report", SEPTEMBER, owner) as Report;
    expect(regenerated.figures).toEqual(filed.figures);
    expect(await runCommand("file_compliance_report", SEPTEMBER, owner, execution)).toEqual(filed);
    const listed = await runCommand("list_compliance_reports", SEPTEMBER, owner) as { filings: Filing[] };
    expect(listed.filings[0].figures).toEqual(filed.figures);
    const emptyOwner = await makeStaffCtx((await makeBrewery()).id);
    const empty = await runCommand("generate_compliance_report", SEPTEMBER, emptyOwner) as Report;
    expect(empty.figures.inProcess).toBe(0);
  });
});
