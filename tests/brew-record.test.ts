import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { admin, ins, makeBrewery, makeStaffCtx, seedLocation, seedMaterial, seedMovement, sql } from "./helpers";
import type { Report } from "@/lib/commands/compliance";
import { breweryToday, runCommand } from "@/lib/commands/registry";
import "@/lib/commands/all";
import type { BrewMaterialSource, BrewPlan, BrewPull } from "@/lib/mgr/brew-day-view";
import { brewIngredients, timelineRecordPayload, waterAdditionRows } from "@/lib/mgr/brew-prep-view";
import { currentFigures, fermentationState, type BatchListRow } from "@/lib/mgr/batches-view";

async function plannedBrew(stock = 200) {
  const brewery = await makeBrewery();
  const brewer = await makeStaffCtx(brewery.id, "brewer");
  const owner = await makeStaffCtx(brewery.id, "admin");
  const location = await seedLocation(brewery.id);
  const materialId = await seedMaterial(brewery.id, { name: "Pale malt", category: "malt", lotTracked: true });
  const lot = await ins("material_lots", { brewery_id: brewery.id, material_id: materialId, lot_code: "MALT-ORIGINAL", received_on: "2026-09-01" });
  await seedMovement(brewery.id, { materialId, locationId: location.id, binId: location.binId, lotId: lot.id, qty: stock, createdBy: brewer.userId });
  const recipe = await runCommand("create_recipe", { name: "Brew record pale" }, brewer) as { id: string };
  const version = await runCommand("create_recipe_version", { recipeId: recipe.id, brewhouseEfficiency: 0.75, yeastAttenuation: 0.78, mashSchedule: [{ name: "Rest", kind: "infusion", tempF: 152, minutes: 60 }], ingredients: [{ materialId, perBblQty: 60, stage: "mash" }] }, brewer) as { id: string };
  const batch = await runCommand("schedule_batch", { plannedOn: "2026-10-01", plannedBbl: 2, recipeVersionId: version.id }, brewer) as { id: string };
  const vessel = await runCommand("upsert_vessel", { name: "FV actuals", kind: "fermenter", capacityBbl: 10 }, owner) as { id: string };
  const ingredient = await admin.from("recipe_ingredients").select("id").eq("recipe_version_id", version.id).single().throwOnError();
  const actual = { materialId, recipeIngredientId: ingredient.data!.id, stage: "mash", locationId: location.id, binId: location.binId, lotId: lot.id, qty: 115 };
  const input = { batchId: batch.id, vesselId: vessel.id, initialBbl: 2, brewedOn: "2026-10-01", actuals: [actual], process: { knockoutTempF: 68, preBoilBbl: 2.4 } };
  return { brewery, brewer, owner, materialId, location, lot, recipe, version, batch, vessel, input };
}

describe("authoritative brew dates", () => {
  it("rejects future first and later turns without writing brew, tank, reading, stock or request history", async () => {
    const f = await plannedBrew(400);
    const tomorrow = sql(`select private.brewery_today('${f.brewery.id}') + 1`, true)[0];
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const future = { ...f.input, brewedOn: tomorrow, startingGravityPlato: 12 };
    await expect(runCommand("record_brew_day", future, f.brewer, execution)).rejects.toThrow("a brew cannot be dated in the future");
    expect(sql(`select
      (select count(*) from vessel_occupancies where batch_id='${f.batch.id}'),
      (select count(*) from brew_records where batch_id='${f.batch.id}'),
      (select count(*) from fermentation_readings where batch_id='${f.batch.id}'),
      (select count(*) from material_movements where brewery_id='${f.brewery.id}' and type='consumption'),
      (select count(*) from private.command_requests where request_id='${execution.requestId}'),
      (select brewed_on is null from batches where id='${f.batch.id}')`, true)).toEqual(["0|0|0|0|0|t"]);
    await runCommand("record_brew_day", f.input, f.brewer);
    const before = sql(`select to_jsonb(o) from vessel_occupancies o where batch_id='${f.batch.id}'`, true);
    await expect(runCommand("record_brew_day", { ...future, startingGravityPlato: undefined }, f.brewer, execution)).rejects.toThrow("a brew cannot be dated in the future");
    expect(sql(`select to_jsonb(o) from vessel_occupancies o where batch_id='${f.batch.id}'`, true)).toEqual(before);
    expect(sql(`select
      (select count(*) from brew_records where batch_id='${f.batch.id}'),
      (select count(*) from material_movements where brewery_id='${f.brewery.id}' and type='consumption'),
      (select count(*) from private.command_requests where request_id='${execution.requestId}')`, true)).toEqual(["1|1|0"]);
  });

  it.each(["Etc/GMT+12", "Pacific/Kiritimati"])("accepts the brewery's today and previous day in %s", async timezone => {
    const f = await plannedBrew(400);
    sql(`update breweries set timezone='${timezone}' where id='${f.brewery.id}'`);
    const [today, yesterday] = sql(`select private.brewery_today('${f.brewery.id}'), private.brewery_today('${f.brewery.id}') - 1`, true)[0].split("|");
    const first = await runCommand("record_brew_day", { ...f.input, brewedOn: yesterday }, f.brewer) as { record: { brewed_on: string } };
    expect(first.record.brewed_on).toBe(yesterday);
    const second = await runCommand("record_brew_day", { ...f.input, brewedOn: today }, f.brewer) as { record: { brewed_on: string } };
    expect(second.record.brewed_on).toBe(today);
  });

  it("replays an accepted legacy future date before applying the new date guard", async () => {
    const f = await plannedBrew();
    const tomorrow = sql(`select private.brewery_today('${f.brewery.id}') + 1`, true)[0];
    const requestId = crypto.randomUUID();
    sql(`insert into private.command_requests(actor_id,brewery_id,request_id,command_name,payload_hash,result)
      values('${f.brewer.userId}','${f.brewery.id}','${requestId}','record_brew_day',
      digest(jsonb_build_object('brewery','${f.brewery.id}'::uuid,'batch','${f.batch.id}'::uuid,'vessel','${f.vessel.id}'::uuid,'initial_bbl',2,'brewed_on','${tomorrow}'::date)::text,'sha256'),'{"legacy":true}')`);
    expect(await runCommand("record_brew_day", { batchId: f.batch.id, vesselId: f.vessel.id, initialBbl: 2, brewedOn: tomorrow }, f.brewer, { requestId, correlationId: requestId })).toEqual({ legacy: true });
  });

  it("repairs linked legacy corrections on their own turn day only outside dependent filed periods", async () => {
    const unfiled = await plannedBrew();
    const filed = await plannedBrew();
    const ids: string[] = [];
    for (const f of [unfiled, filed]) {
      sql(`update breweries set timezone='Pacific/Kiritimati' where id='${f.brewery.id}'`);
      await runCommand("record_brew_day", { ...f.input, brewedOn: "2025-10-01", actuals: [], confirmEmpty: true }, f.brewer);
      const turn = await runCommand("record_brew_day", { ...f.input, brewedOn: "2025-11-20", actuals: [], confirmEmpty: true }, f.brewer) as { record: { id: string } };
      const corrected = await runCommand("correct_brew_record", { recordId: turn.record.id, reason: "Second turn sheet", initialBbl: 3, actuals: [], confirmEmpty: true }, f.brewer) as { record: { volume_adjustment_id: string } };
      ids.push(corrected.record.volume_adjustment_id);
      sql(`update volume_adjustments set at=now() where id='${corrected.record.volume_adjustment_id}'`);
    }
    await ins("report_filings", { brewery_id: filed.brewery.id, jurisdiction: "TTB", period_start: "2025-12-01", period_end: "2025-12-31", figures: {}, filed_at: "2026-01-01T12:00:00Z", filed_by: filed.brewer.userId });
    const before = sql(`select to_jsonb(a)-'at' from volume_adjustments a where id in ('${ids.join("','")}') order by id`, true);
    const migration = readFileSync(new URL("../supabase/migrations/20261230050809_authoritative_brew_dates.sql", import.meta.url), "utf8");
    const repaired = sql(`begin;
      create temporary table original_adjustments as select * from volume_adjustments where id in ('${ids.join("','")}');
      ${migration}
      select a.id='${ids[0]}', (a.at at time zone 'Pacific/Kiritimati')::date='2025-11-20',
        a.at=old.at, (to_jsonb(a)-'at')=(to_jsonb(old)-'at')
      from volume_adjustments a join original_adjustments old on old.id=a.id order by a.id='${ids[0]}' desc;
      rollback;`, true);
    expect(repaired).toEqual(["t|t|f|t", "f|f|t|t"]);
    expect(sql(`select to_jsonb(a)-'at' from volume_adjustments a where id in ('${ids.join("','")}') order by id`, true)).toEqual(before);
  });

  it.each(["complete", "transfer", "loss", "release"])("counts a past-month correction on its brew day and allows a later dated %s", async action => {
    const f = await plannedBrew();
    await runCommand("upsert_vessel", { id: f.vessel.id, name: "FV actuals", kind: "fermenter", capacityBbl: 20 }, f.owner);
    const brewedOn = "2025-11-20";
    const brew = await runCommand("record_brew_day", { ...f.input, brewedOn, initialBbl: 10, actuals: [], confirmEmpty: true }, f.brewer) as { record: { id: string }; occupancy: { id: string } };
    const period = { jurisdiction: "TTB", periodStart: "2025-11-01", periodEnd: "2025-11-30" };
    const report = async () => (await runCommand("generate_compliance_report", period, f.owner) as Report).figures;
    expect(await report()).toMatchObject({ beerProduced: 10, inProcess: 10 });
    await runCommand("correct_brew_record", { recordId: brew.record.id, reason: "Knockout sheet", initialBbl: 15, actuals: [], confirmEmpty: true }, f.brewer);
    expect(await report()).toMatchObject({ beerProduced: 15, inProcess: 15 });
    expect(sql(`select (a.at at time zone b.timezone)::date, a.created_at > a.at
      from volume_adjustments a join breweries b on b.id=a.brewery_id where a.occupancy_id='${brew.occupancy.id}'`, true)).toEqual([`${brewedOn}|t`]);
    if (action === "complete") {
      await runCommand("complete_batch", { batchId: f.batch.id, completedOn: "2025-12-10", confirmInTankBbl: 15 }, f.brewer);
      expect(sql(`select (closed_at at time zone 'America/New_York')::date from batches where id='${f.batch.id}'`, true)).toEqual(["2025-12-10"]);
    } else if (action === "transfer") {
      const target = await runCommand("upsert_vessel", { name: "Correction target", kind: "brite", capacityBbl: 20 }, f.owner) as { id: string };
      await runCommand("record_cellar_transfer", { fromOccupancyId: brew.occupancy.id, toVesselId: target.id, volumeBbl: 15, transferredOn: "2025-12-10" }, f.brewer);
      expect(sql(`select bbl from transfers where from_occupancy_id='${brew.occupancy.id}'`, true)).toEqual(["15.000"]);
    } else if (action === "loss") {
      const target = await runCommand("upsert_vessel", { name: "Loss target", kind: "brite", capacityBbl: 20 }, f.owner) as { id: string };
      await runCommand("record_cellar_transfer", { fromOccupancyId: brew.occupancy.id, toVesselId: target.id, volumeBbl: 1, transferredOn: "2025-12-09" }, f.brewer);
      await runCommand("record_cellar_loss", { occupancyId: brew.occupancy.id, confirmInTankBbl: 14, lostOn: "2025-12-10" }, f.brewer);
      expect(sql(`select bbl from volume_adjustments where occupancy_id='${brew.occupancy.id}' and reason='loss'`, true)).toEqual(["-14.000"]);
    } else {
      await runCommand("release_tank_for_packaging", { occupancyId: brew.occupancy.id, emptiedOn: "2025-12-10", confirmInTankBbl: 15 }, f.brewer);
      expect(sql(`select (ended_at at time zone 'America/New_York')::date from vessel_occupancies where id='${brew.occupancy.id}'`, true)).toEqual(["2025-12-10"]);
    }
    expect(await report()).toMatchObject({ beerProduced: 15, inProcess: 15 });
  });
});

describe("starting gravity", () => {
  it("times today's reading at recording so a steady check 16 hours later is not Finished", async () => {
    const f = await plannedBrew();
    const brewedOn = await breweryToday(f.brewer);
    const brew = await runCommand("record_brew_day", { ...f.input, brewedOn, startingGravityPlato: 12.5 }, f.brewer) as {
      occupancy: { id: string }; record: { created_at: string };
    };
    const occupancyId = brew.occupancy.id;
    const at = new Date(Date.parse(brew.record.created_at) + 16 * 3_600_000).toISOString();
    // Written as a row: the command takes no reading from tomorrow.
    await ins("fermentation_readings", { brewery_id: f.brewer.breweryId, batch_id: f.input.batchId, occupancy_id: occupancyId, at, gravity_plato: 12.4, created_by: f.brewer.userId });
    const [batch] = await runCommand("list_batches", { readings: true }, f.brewer) as BatchListRow[];
    const recent = batch.active_occupancies[0].recent_gravity;
    expect(recent).toMatchObject([{ gravity_plato: 12.4 }, { at: brew.record.created_at, gravity_plato: 12.5 }]);
    expect(fermentationState(recent)).toBe("Fermenting");
  });

  it("records one tank reading at knockout, keeps it on top-up and measures ABV from it", async () => {
    const f = await plannedBrew();
    const input = { ...f.input, startingGravityPlato: 20 };
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const brew = await runCommand("record_brew_day", input, f.brewer, execution) as { occupancy: { id: string } };
    expect(await runCommand("record_brew_day", input, f.brewer, execution)).toEqual(brew);
    await expect(runCommand("record_brew_day", f.input, f.brewer, execution)).rejects.toThrow(/different payload/);
    const turn = { ...f.input, actuals: undefined, ingredientsPending: true };
    await expect(runCommand("record_brew_day", { ...turn, startingGravityPlato: 15 }, f.brewer)).rejects.toThrow(/first brew turn/);
    await runCommand("record_brew_day", turn, f.brewer);
    const occupancyId = brew.occupancy.id;
    expect(await runCommand("list_fermentation_readings", { occupancyId }, f.brewer)).toMatchObject([
      { gravity_plato: 20 },
    ]);
    await runCommand("record_fermentation_reading", { occupancyId, at: "2026-10-05T18:00:00Z", gravityPlato: 5 }, f.brewer);
    const [batch] = await runCommand("list_batches", { readings: true }, f.brewer) as BatchListRow[];
    expect(currentFigures(batch.og_reading, batch.active_occupancies[0].current_gravity)).toEqual({ abv: "8.9%", attenuation: "76%" });
  });

  it("leaves the tank without readings when gravity is blank", async () => {
    const f = await plannedBrew();
    const brew = await runCommand("record_brew_day", f.input, f.brewer) as { occupancy: { id: string } };
    expect(await runCommand("list_fermentation_readings", { occupancyId: brew.occupancy.id }, f.brewer)).toEqual([]);
  });
});

describe("correcting a turn's process readings (#2715)", () => {
  it("keeps the recorded readings when a correction leaves process out, clears them for {} and replaces them with a sent set", async () => {
    const f = await plannedBrew();
    const brewed = await runCommand("record_brew_day", { ...f.input, process: { targetMashPh: 5.35, boilMinutes: 60, mashWaterGal: 120 } }, f.brewer) as { record: { id: string } };
    const request = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const correct = async (recordId: string, extra: object = {}, execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() }) =>
      (await runCommand("correct_brew_record", { recordId, reason: "Dipped the tank", initialBbl: 1.9, actuals: f.input.actuals, ...extra }, f.brewer, execution) as { record: { id: string; process: object } }).record;
    const kept = await correct(brewed.record.id, {}, request);
    expect(kept.process).toEqual({ targetMashPh: 5.35, boilMinutes: 60, mashWaterGal: 120 });
    expect(await correct(brewed.record.id, {}, request)).toEqual(kept);
    const replaced = await correct(kept.id, { process: { boilMinutes: 75 } });
    expect(replaced.process).toEqual({ boilMinutes: 75 });
    expect((await correct(replaced.id, { process: {} })).process).toEqual({});
  });
});

describe("ingredients pending", () => {
  it("fills the tank and accepts readings without using stock, then reconciles the same turn once after completion", async () => {
    const f = await plannedBrew();
    const { actuals, ...turn } = f.input;
    const input = { ...turn, ingredientsPending: true };
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const brew = await runCommand("record_brew_day", input, f.brewer, execution) as { record: { id: string }; occupancy: { id: string } };
    expect(brew).toMatchObject({ record: { ingredients_pending: true, initial_bbl: 2, process: turn.process } });
    expect(await runCommand("record_brew_day", input, f.brewer, execution)).toEqual(brew);
    await expect(runCommand("record_brew_day", turn, f.brewer, execution)).rejects.toThrow(/different payload/);
    const occupancyId = brew.occupancy.id;
    await runCommand("record_fermentation_reading", { occupancyId, at: "2026-10-01T18:00:00Z", gravityPlato: 19.6, ph: 5.04 }, f.brewer);
    const todayItem = expect.objectContaining({
      reason: "ingredients_pending", subjectType: "brew_record", subjectId: brew.record.id, href: `/batches/${f.batch.id}`,
    });
    expect(await runCommand("get_today", {}, f.brewer)).toContainEqual(todayItem);

    await runCommand("complete_batch", { batchId: f.batch.id, completedOn: "2026-10-03", confirmInTankBbl: 2 }, f.owner);
    const reconcile = { recordId: brew.record.id, reason: "Malt sheet arrived", initialBbl: 2, actuals, process: turn.process };
    await expect(runCommand("correct_brew_record", { ...reconcile, actuals: [{ ...actuals[0], qty: 201 }] }, f.brewer)).rejects.toThrow(/stock/i);
    expect(await runCommand("get_today", {}, f.owner)).toContainEqual(todayItem);
    expect(sql(`select count(*) from material_movements where brewery_id='${f.brewery.id}' and type='consumption'`)).toEqual(["0"]);
    const request = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const saved = await runCommand("correct_brew_record", reconcile, f.brewer, request);
    expect(await runCommand("correct_brew_record", reconcile, f.brewer, request)).toEqual(saved);
    await expect(runCommand("correct_brew_record", reconcile, f.brewer)).rejects.toThrow(/already corrected/);
    expect(await runCommand("get_today", {}, f.owner)).not.toContainEqual(todayItem);
    expect(await runCommand("get_brew_record", { batchId: f.batch.id }, f.brewer)).toMatchObject({ records: expect.arrayContaining([
      expect.objectContaining({ id: brew.record.id, ingredients_pending: true, additions: [] }),
      expect.objectContaining({ corrects_id: brew.record.id, ingredients_pending: false, turn: 1, process: turn.process,
        additions: [expect.objectContaining({ confirmed_qty: 115 })] }),
    ]) });
    expect(sql(`select qty from material_movements where brewery_id='${f.brewery.id}' and type='consumption'`).map(Number)).toEqual([-115]);
    expect(await runCommand("list_fermentation_readings", { occupancyId }, f.brewer)).toMatchObject([{ gravity_plato: 19.6, ph: 5.04 }]);
  });

  it("keeps pending turns distinct and requires confirmation to reconcile one as zero", async () => {
    const f = await plannedBrew();
    const pending = { ...f.input, actuals: undefined, ingredientsPending: true };
    const first = await runCommand("record_brew_day", pending, f.brewer) as { record: { id: string } };
    const second = await runCommand("record_brew_day", { ...pending, brewedOn: "2026-10-02" }, f.brewer) as { record: { id: string } };
    const correction = { recordId: first.record.id, reason: "Confirmed no material usage", initialBbl: 2, actuals: [] };
    await expect(runCommand("correct_brew_record", correction, f.brewer)).rejects.toThrow(/no ingredients/);
    await runCommand("correct_brew_record", { ...correction, confirmEmpty: true }, f.brewer);
    const items = await runCommand("get_today", {}, f.brewer) as { reason: string; subjectId: string }[];
    expect(items.filter(item => item.reason === "ingredients_pending")).toMatchObject([{ subjectId: second.record.id }]);
    expect(await runCommand("list_occupancies", {}, f.brewer)).toMatchObject([{ bbl: 4 }]);
  });

  it("keeps a pending turn's brew-day ingredients required in Planning until it is reconciled", async () => {
    const f = await plannedBrew(1000);
    const warehouse = await makeStaffCtx(f.brewery.id, "warehouse");
    const vendor = await runCommand("upsert_vendor", { name: "Planning supply", leadTimeDays: 0 }, warehouse) as { id: string };
    const material = async (name: string, category: string) =>
      (await runCommand("upsert_material", { name, category, baseUom: "lb", purchaseUom: "lb", defaultVendorId: vendor.id }, warehouse) as { id: string }).id;
    const malt = await material("Planning malt", "malt"), hop = await material("Planning hop", "hop");
    const version = await runCommand("create_recipe_version", { recipeId: f.recipe.id, brewhouseEfficiency: 0.75, yeastAttenuation: 0.78, mashSchedule: [{ name: "Rest", kind: "infusion", tempF: 152, minutes: 60 }],
      ingredients: [{ materialId: malt, perBblQty: 60, stage: "mash" }, { materialId: hop, perBblQty: 1, stage: "whirlpool" }, { materialId: hop, perBblQty: 3, stage: "dry_hop" }] }, f.brewer) as { id: string };
    // The fixture's batch follows the recipe to this version; only the two batches below are planned.
    await runCommand("cancel_batch", { batchId: f.batch.id }, f.brewer);
    const nextWeek = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
    const batch = await runCommand("schedule_batch", { plannedOn: "2026-10-01", plannedBbl: 6, recipeVersionId: version.id }, f.brewer) as { id: string };
    await runCommand("schedule_batch", { plannedOn: nextWeek, plannedBbl: 2, recipeVersionId: version.id }, f.brewer);
    const required = async (ctx = f.brewer) => {
      const rows = await runCommand("get_material_requirements", {}, ctx) as { material_id: string; required: number; needed_by: string; out_of_reach: boolean }[];
      return Object.fromEntries(rows.map(row => [row.material_id, row]));
    };
    expect(await required()).toMatchObject({ [malt]: { required: 480 }, [hop]: { required: 32 } });

    // Two of the six barrels: this turn's own knockout counts, and its later dry hop does not.
    const pending = { batchId: batch.id, vesselId: f.vessel.id, initialBbl: 2, brewedOn: "2026-10-01", ingredientsPending: true };
    const first = await runCommand("record_brew_day", pending, f.brewer) as { record: { id: string } };
    // The brew is past, so the next batch dates the need and the shortage can still be drafted.
    const outstanding = { [malt]: { required: 240, needed_by: nextWeek, out_of_reach: false }, [hop]: { required: 10 } };
    for (const ctx of [f.brewer, warehouse, f.owner]) expect(await required(ctx)).toMatchObject(outstanding);
    const drafted = await runCommand("draft_purchase_order_from_requirements", { materialIds: [malt] }, warehouse);
    expect(drafted).toMatchObject({ purchaseOrderIds: [expect.any(String)], skipped: [] });

    // A second turn with its use confirmed adds nothing; reconciling the first leaves only the next batch.
    await runCommand("record_brew_day", { ...pending, brewedOn: "2026-10-02", ingredientsPending: undefined, actuals: [], confirmEmpty: true }, f.brewer);
    expect(await required()).toMatchObject(outstanding);
    await runCommand("correct_brew_record", { recordId: first.record.id, reason: "Sheet arrived", initialBbl: 2, actuals: [], confirmEmpty: true }, f.brewer);
    expect(await required()).toMatchObject({ [malt]: { required: 120 }, [hop]: { required: 8 } });
  });

  it("rejects contradictory pending requests even at the direct RPC and preserves capacity guards", async () => {
    const f = await plannedBrew();
    const pending = { ...f.input, actuals: undefined, ingredientsPending: true };
    for (const conflict of [{ actuals: f.input.actuals }, { actuals: [] }, { confirmEmpty: true }]) {
      await expect(runCommand("record_brew_day", { ...pending, ...conflict }, f.brewer)).rejects.toMatchObject({ status: 400 });
    }
    const rpc = { p_brewery: f.brewery.id, p_batch: f.batch.id, p_vessel: f.vessel.id, p_brewed_on: pending.brewedOn,
      p_initial_bbl: 2, p_ingredients_pending: true, p_request_id: crypto.randomUUID() };
    for (const conflict of [{ p_actuals: [] }, { p_confirm_empty: true }]) {
      const { error } = await f.brewer.db.rpc("record_brew_day", { ...rpc, ...conflict });
      expect(error?.message).toMatch(/ingredients pending/i);
    }
    await expect(runCommand("record_brew_day", { ...pending, initialBbl: 11 }, f.brewer)).rejects.toThrow(/will not fit/);
    expect(await runCommand("list_occupancies", {}, f.brewer)).toEqual([]);
  });
});

describe("brew turn record revisions (#807)", () => {
  it("reports the stored decimal precision when adding fractional turns", async () => {
    const f = await plannedBrew(400);
    for (const initialBbl of [1.1, 2.2]) await runCommand("record_brew_day", { ...f.input, initialBbl }, f.brewer);
    expect(await runCommand("list_batches", { open: true }, f.brewer)).toContainEqual(
      expect.objectContaining({ id: f.batch.id, knockout_bbl: 3.3 }),
    );
  });
  it("keeps each turn's materials and correction identity independent", async () => {
    const f = await plannedBrew(400);
    const first = await runCommand("record_brew_day", f.input, f.brewer) as { record: { id: string }; occupancy: { id: string } };
    const second = await runCommand("record_brew_day", { ...f.input, brewedOn: "2026-10-02" }, f.brewer) as { record: { id: string } };
    const corrected = await runCommand("correct_brew_record", { recordId: first.record.id, reason: "Reweighed first turn", initialBbl: 1.8, actuals: [{ ...f.input.actuals[0], qty: 100 }] }, f.brewer) as { record: { turn: number; corrects_id: string } };
    expect(corrected.record).toMatchObject({ turn: 1, corrects_id: first.record.id });
    expect(await runCommand("list_batches", { open: true }, f.brewer)).toContainEqual(
      expect.objectContaining({ id: f.batch.id, knockout_bbl: 3.8 }),
    );
    const records = await runCommand("get_brew_record", { batchId: f.batch.id }, f.brewer) as { records: { id: string; turn: number; corrects_id: string | null }[] };
    expect(records.records).toContainEqual(expect.objectContaining({ id: second.record.id, turn: 2, corrects_id: null }));
    const stock = await admin.from("material_movements").select("qty").eq("brewery_id", f.brewery.id).throwOnError();
    expect(stock.data!.reduce((sum, movement) => sum + Number(movement.qty), 0)).toBe(185);
    const volume = await admin.from("occupancy_volumes").select("bbl").eq("occupancy_id", first.occupancy.id).single().throwOnError();
    expect(Number(volume.data!.bbl)).toBe(3.8);
  });
});

describe("actual brew-day record (#622)", () => {
  it("replays a completed legacy request with the originally accepted quantity precision", async () => {
    const f = await plannedBrew();
    const requestId = crypto.randomUUID();
    sql(`insert into private.command_requests(actor_id,brewery_id,request_id,command_name,payload_hash,result)
      values('${f.brewer.userId}','${f.brewery.id}','${requestId}','record_brew_day',
      digest(jsonb_build_object('brewery','${f.brewery.id}'::uuid,'batch','${f.batch.id}'::uuid,'vessel','${f.vessel.id}'::uuid,'initial_bbl',1.2345,'brewed_on','2026-10-01'::date)::text,'sha256'),'{"legacy":true}')`);
    const input = { batchId: f.batch.id, vesselId: f.vessel.id, initialBbl: 1.2345, brewedOn: "2026-10-01" };
    expect(await runCommand("record_brew_day", input, f.brewer, { requestId, correlationId: requestId })).toEqual({ legacy: true });
    await expect(runCommand("record_brew_day", { ...input, actuals: [], confirmEmpty: true }, f.brewer)).rejects.toThrow(/three decimals/i);
  });

  it("refuses knockout and whirlpool temperatures outside 25 to 212 °F before recording (#1476)", async () => {
    const f = await plannedBrew();
    for (const process of [{ knockoutTempF: -500 }, { knockoutTempF: 9999 }, { whirlpoolTempF: 300 }]) {
      await expect(runCommand("record_brew_day", { ...f.input, actuals: [], confirmEmpty: true, process }, f.brewer)).rejects.toMatchObject({ status: 400 });
    }
    await runCommand("record_brew_day", { ...f.input, actuals: [], confirmEmpty: true, process: { knockoutTempF: 66, whirlpoolTempF: 180 } }, f.brewer);
  });

  it("requires deliberate empty use and leaves omitted usage unrecorded", async () => {
    const f = await plannedBrew();
    await expect(runCommand("record_brew_day", { ...f.input, actuals: [] }, f.brewer)).rejects.toThrow(/confirm.*no ingredients/i);
    await runCommand("record_brew_day", { ...f.input, actuals: [], confirmEmpty: true }, f.brewer);
    expect((await runCommand("get_brew_record", { batchId: f.batch.id }, f.brewer) as { records: { additions: unknown[] }[] }).records[0].additions).toEqual([]);
  });

  it("aggregates duplicate buckets and rejects foreign recipe and lot identities atomically", async () => {
    const f = await plannedBrew();
    const actual = f.input.actuals[0];
    await expect(runCommand("record_brew_day", { ...f.input, actuals: [actual, { ...actual, materialId: actual.materialId.toUpperCase(), binId: actual.binId.toUpperCase(), lotId: actual.lotId.toUpperCase() }] }, f.brewer)).rejects.toThrow(/stock/i);
    await expect(runCommand("record_brew_day", { ...f.input, actuals: [{ ...actual, recipeIngredientId: crypto.randomUUID() }] }, f.brewer)).rejects.toThrow(/pinned recipe/i);
    await expect(runCommand("record_brew_day", { ...f.input, actuals: [{ ...actual, lotId: null }] }, f.brewer)).rejects.toThrow(/lot/i);
    expect((await admin.from("vessel_occupancies").select("id").eq("batch_id", f.batch.id).throwOnError()).data).toEqual([]);
  });

  it("requires an exact source-bound material compensation and permits only one", async () => {
    const f = await plannedBrew();
    await runCommand("record_brew_day", f.input, f.brewer);
    const original = (await admin.from("material_movements").select("id").eq("brewery_id", f.brewery.id).eq("type", "consumption").single().throwOnError()).data!;
    const row = { brewery_id: f.brewery.id, material_id: f.materialId, location_id: f.location.id, bin_id: f.location.binId, lot_id: f.lot.id, qty: 115, type: "adjustment", compensates_id: original.id, created_by: f.brewer.userId };
    await expect(ins("material_movements", { ...row, qty: 114 })).rejects.toThrow(/exact opposite|compensation/i);
    const reversal = await ins("material_movements", row);
    await expect(ins("material_movements", row)).rejects.toThrow(/duplicate|unique/i);
    await expect(ins("material_movements", { ...row, qty: -115, compensates_id: reversal.id })).rejects.toThrow(/compensation/i);
  });

  it("appends an unused-record correction and exact material compensation once", async () => {
    const f = await plannedBrew();
    const original = await runCommand("record_brew_day", f.input, f.brewer) as { record: { id: string }; occupancy: { id: string } };
    const requestId = crypto.randomUUID();
    const input = { recordId: original.record.id, reason: "Weighed malt again", initialBbl: 1.8, actuals: [{ ...f.input.actuals[0], qty: 100 }], process: { knockoutTempF: 67 } };
    const corrected = await runCommand("correct_brew_record", input, f.brewer, { requestId, correlationId: requestId });
    expect(await runCommand("correct_brew_record", input, f.brewer, { requestId, correlationId: requestId })).toEqual(corrected);
    await expect(runCommand("correct_brew_record", input, f.brewer)).rejects.toThrow(/corrected|reload/i);
    const movements = (await admin.from("material_movements").select("qty,type,compensates_id").eq("brewery_id", f.brewery.id).throwOnError()).data!;
    expect(movements.filter(m => m.compensates_id)).toEqual([expect.objectContaining({ qty: 115, type: "adjustment" })]);
    expect(movements.reduce((n,m) => n+Number(m.qty),0)).toBe(100);
    const records = await runCommand("get_brew_record", { batchId: f.batch.id }, f.brewer) as { records: { initial_bbl: number; corrects_id: string | null }[] };
    expect(records.records).toHaveLength(2);
    expect(records.records).toContainEqual(expect.objectContaining({ initial_bbl: 2, corrects_id: null }));
    expect(records.records).toContainEqual(expect.objectContaining({ initial_bbl: 1.8, corrects_id: original.record.id }));
    expect((await admin.from("vessel_occupancies").select("initial_bbl").eq("id", original.occupancy.id).single().throwOnError()).data?.initial_bbl).toBe(2);
    expect((await admin.from("volume_adjustments").select("bbl,reason").eq("occupancy_id", original.occupancy.id).throwOnError()).data).toEqual([{ bbl: -0.2, reason: "measurement" }]);
  });

  it("corrects brew actuals after a later addition without reversing that addition", async () => {
    const f = await plannedBrew();
    const original = await runCommand("record_brew_day", f.input, f.brewer) as { record: { id: string }; occupancy: { id: string } };
    await runCommand("record_batch_addition", { occupancyId: original.occupancy.id, materialId: f.materialId, stage: "dry_hop", lotId: f.lot.id, qty: 1 }, f.brewer);
    await runCommand("correct_brew_record", { recordId: original.record.id, reason: "Wrong amount", initialBbl: 2, actuals: [{ ...f.input.actuals[0], qty: 100 }] }, f.brewer);
    expect((await admin.from("material_movements").select("qty").eq("brewery_id", f.brewery.id).eq("type", "consumption").throwOnError()).data)
      .toEqual(expect.arrayContaining([{ qty: -115 }, { qty: -1 }, { qty: -100 }]));
    expect(sql(`select sum(qty) from public.material_movements where brewery_id='${f.brewery.id}'`)).toEqual(["99.0000"]);
  });

  it("rolls back correction compensation when replacement stock or vessel capacity fails", async () => {
    const f = await plannedBrew();
    const original = await runCommand("record_brew_day", f.input, f.brewer) as { record: { id: string } };
    const input = { recordId: original.record.id, reason: "Recount", initialBbl: 2, actuals: [{ ...f.input.actuals[0], qty: 201 }] };
    await expect(runCommand("correct_brew_record", input, f.brewer)).rejects.toThrow(/stock/i);
    await expect(runCommand("correct_brew_record", { ...input, initialBbl: 11, actuals: f.input.actuals }, f.brewer)).rejects.toThrow(/capacity|holds|fit/i);
    expect((await admin.from("brew_records").select("id").eq("batch_id", f.batch.id).throwOnError()).data).toHaveLength(1);
    expect((await admin.from("material_movements").select("id").eq("brewery_id", f.brewery.id).not("compensates_id", "is", null).throwOnError()).data).toEqual([]);
  });

  it.each(["transfer", "packaging", "closed occupancy", "filed report"])("corrects ingredients and process without rewriting beer after %s", async dependency => {
    const f = await plannedBrew();
    const original = await runCommand("record_brew_day", f.input, f.brewer) as { record: { id: string }; occupancy: { id: string } };
    if (dependency === "transfer") {
      const target = await runCommand("upsert_vessel", { name: "Target", kind: "brite", capacityBbl: 10 }, f.owner) as { id: string };
      await runCommand("record_cellar_transfer", { fromOccupancyId: original.occupancy.id, toVesselId: target.id, volumeBbl: 1 }, f.brewer);
    } else if (dependency === "packaging") {
      const brand = await ins("brands", { brewery_id: f.brewery.id, name: "Test brand" });
      await ins("packaging_runs", { brewery_id: f.brewery.id, brand_id: brand.id, occupancy_id: original.occupancy.id, planned_on: "2026-10-01", started_at: "2026-10-01T12:00:00Z", created_by: f.brewer.userId });
    } else if (dependency === "closed occupancy") {
      await admin.from("vessel_occupancies").update({ ended_at: "2026-10-02T12:00:00Z" }).eq("id", original.occupancy.id).throwOnError();
    } else {
      await ins("report_filings", { brewery_id: f.brewery.id, jurisdiction: "TTB", period_start: "2026-10-01", period_end: "2026-10-31", figures: {}, filed_at: "2026-11-01T12:00:00Z", filed_by: f.brewer.userId });
    }
    if (dependency === "closed occupancy" || dependency === "filed report") {
      await expect(runCommand("correct_brew_record", { recordId: original.record.id, reason: "Changed volume", initialBbl: 1.8, actuals: f.input.actuals }, f.brewer)).rejects.toThrow(/open batch|filed report/i);
    }
    await runCommand("correct_brew_record", { recordId: original.record.id, reason: "Recount", initialBbl: 2, actuals: [{ ...f.input.actuals[0], qty: 100 }], process: { knockoutTempF: 67 } }, f.brewer);
    expect((await admin.from("brew_records").select("id").eq("batch_id", f.batch.id).throwOnError()).data).toHaveLength(2);
    expect((await admin.from("volume_adjustments").select("id").eq("occupancy_id", original.occupancy.id).throwOnError()).data).toEqual([]);
  });

  it("keeps brew records and corrections within the authorized brewery", async () => {
    const f = await plannedBrew();
    const original = await runCommand("record_brew_day", f.input, f.brewer) as { record: { id: string } };
    const foreign = await makeStaffCtx((await makeBrewery()).id, "brewer");
    await expect(runCommand("get_brew_record", { batchId: f.batch.id }, foreign)).rejects.toThrow(/not found/i);
    await expect(runCommand("correct_brew_record", { recordId: original.record.id, reason: "Recount", initialBbl: 2, actuals: f.input.actuals }, foreign)).rejects.toThrow(/not found/i);
    const sales = await makeStaffCtx(f.brewery.id, "sales");
    await expect(runCommand("correct_brew_record", { recordId: original.record.id, reason: "Recount", initialBbl: 2, actuals: f.input.actuals }, sales)).rejects.toThrow(/role|permission|allowed|forbidden/i);
  });

  it("takes only the planned batch's share of a confirmed salt from stock", async () => {
    const f = await plannedBrew();
    const gypsum = await seedMaterial(f.brewery.id, { name: "Gypsum", category: "other", uom: "g" });
    await seedMovement(f.brewery.id, { materialId: gypsum, locationId: f.location.id, binId: f.location.binId, qty: 200, createdBy: f.brewer.userId });
    await runCommand("create_recipe_version", {
      brewhouseEfficiency: 0.75, yeastAttenuation: 0.78, mashSchedule: [{ name: "Rest", kind: "infusion", tempF: 152, minutes: 60 }],
      recipeId: f.recipe.id, process: { batchBbl: 3 }, ingredients: [{ materialId: f.materialId, perBblQty: 60, stage: "mash" }],
      water: { additions: [{ materialId: gypsum, qty: 120, unit: "g", stage: "mash" }] },
    }, f.brewer);
    const { plan, sources, batch } = await runCommand("get_brew_day_plan", { batchId: f.batch.id }, f.brewer) as {
      plan: BrewPlan; sources: BrewMaterialSource[]; batch: { planned_bbl: number };
    };
    const { rows } = waterAdditionRows(plan, sources, batch.planned_bbl);
    const [command, input] = timelineRecordPayload({
      title: "Pale", vesselId: f.vessel.id, vessels: [], brewedOn: f.input.brewedOn, initialBbl: "2",
      startingGravity: { text: "", unit: "plato" },
      sources, targets: {}, later: [], process: {}, ingredients: rows.map(row => ({ ...row, confirmed: true })),
    }, f.batch.id);
    await runCommand(command, input, f.brewer);
    const movements = await admin.from("material_movements").select("qty").eq("material_id", gypsum).eq("type", "consumption").throwOnError();
    expect(movements.data).toEqual([{ qty: -80 }]);
  });

  it("records one recipe line from two lots, taking each from stock and into its own lot trace (#2731)", async () => {
    const f = await plannedBrew(48.5);
    const next = await ins("material_lots", { brewery_id: f.brewery.id, material_id: f.materialId, lot_code: "MALT-NEXT", received_on: "2026-09-02" });
    await seedMovement(f.brewery.id, { materialId: f.materialId, locationId: f.location.id, binId: f.location.binId, lotId: next.id, qty: 100, createdBy: f.brewer.userId });
    const pull = { ...f.input.actuals[0], stage: undefined };
    await runCommand("save_batch_pulls", { batchId: f.batch.id, vesselId: f.vessel.id, lines: [{ ...pull, qty: 48.5 }, { ...pull, lotId: next.id, qty: 66.5 }] }, f.brewer);
    const { plan, sources, pulls } = await runCommand("get_brew_day_plan", { batchId: f.batch.id }, f.brewer) as { plan: BrewPlan; sources: BrewMaterialSource[]; pulls: BrewPull[] };
    const [command, input] = timelineRecordPayload({
      title: "Pale", vesselId: f.vessel.id, vessels: [], brewedOn: f.input.brewedOn, initialBbl: "2", startingGravity: { text: "", unit: "plato" },
      sources, targets: {}, later: [], process: {}, ingredients: brewIngredients(plan, pulls, sources, 2),
    }, f.batch.id);
    await runCommand(command, input, f.brewer);

    const used = await admin.from("material_movements").select("lot_id, qty").eq("brewery_id", f.brewery.id).eq("type", "consumption").order("qty", { ascending: false }).throwOnError();
    expect(used.data).toEqual([{ lot_id: f.lot.id, qty: -48.5 }, { lot_id: next.id, qty: -66.5 }]);
    const { records } = await runCommand("get_brew_record", { batchId: f.batch.id }, f.brewer) as { records: { additions: { lot_code: string; confirmed_qty: number }[] }[] };
    expect(records[0].additions.map(row => [row.lot_code, row.confirmed_qty]).sort()).toEqual([["MALT-NEXT", 66.5], ["MALT-ORIGINAL", 48.5]]);
    for (const lot of [f.lot, next]) {
      expect(JSON.stringify(await runCommand("trace_material_lot", { materialLotId: lot.id }, f.owner))).toContain(f.batch.id);
    }
  });

  it("consumes confirmed quantities from the exact lot once, independent of recipe theory", async () => {
    const f = await plannedBrew();
    const requestId = crypto.randomUUID();
    const first = await runCommand("record_brew_day", f.input, f.brewer, { requestId, correlationId: requestId });
    expect(await runCommand("record_brew_day", f.input, f.brewer, { requestId, correlationId: requestId })).toEqual(first);
    const movements = await admin.from("material_movements").select("id,qty,lot_id,bin_id").eq("brewery_id", f.brewery.id).eq("type", "consumption").throwOnError();
    expect(movements.data).toEqual([expect.objectContaining({ qty: -115, lot_id: f.lot.id, bin_id: f.location.binId })]);
    const additions = await admin.from("batch_additions").select("movement_id").eq("batch_id", f.batch.id).throwOnError();
    expect(additions.data).toEqual([{ movement_id: movements.data![0].id }]);
  });

  it("refuses insufficient actual stock without stamping a batch or opening an occupancy", async () => {
    const f = await plannedBrew(100);
    await expect(runCommand("record_brew_day", f.input, f.brewer)).rejects.toThrow(/stock|on hand|available/i);
    expect((await admin.from("batches").select("brewed_on").eq("id", f.batch.id).single().throwOnError()).data?.brewed_on).toBeNull();
    expect((await admin.from("vessel_occupancies").select("id").eq("batch_id", f.batch.id).throwOnError()).data).toEqual([]);
    expect((await admin.from("material_movements").select("id").eq("brewery_id", f.brewery.id).eq("type", "consumption").throwOnError()).data).toEqual([]);
  });

  it("retains the confirmed process and material identity after master-data edits", async () => {
    const f = await plannedBrew();
    await runCommand("record_brew_day", f.input, f.brewer);
    await admin.from("materials").update({ name: "Renamed malt" }).eq("id", f.materialId).throwOnError();
    await admin.from("material_lots").update({ lot_code: "RENAMED-LOT" }).eq("id", f.lot.id).throwOnError();
    await admin.from("recipes").update({ name: "Renamed recipe" }).eq("id", f.recipe.id).throwOnError();
    const record = await runCommand("get_brew_record", { batchId: f.batch.id }, f.brewer);
    expect(JSON.stringify(record)).toContain("Pale malt");
    expect(JSON.stringify(record)).toContain("MALT-ORIGINAL");
    expect(JSON.stringify(record)).toContain("Brew record pale");
    expect(JSON.stringify(record)).toContain('"knockoutTempF":68');
    expect(JSON.stringify(record)).toContain('"preBoilBbl":2.4');
  });
});
