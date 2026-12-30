import { closeWithConfirmedMaterials } from "./packaging-fixture";
// tests/packaging.test.ts — a packaging run is planned against a *brand*, not
// a tank: brewers decide "600 cans of Stout on Friday" long before they know
// which fermenter it comes out of. So `packaging_runs.occupancy_id` is
// nullable, `brand_id` is not, and a check constraint stops a run from
// starting until a tank is picked. When one is picked, a trigger refuses a
// tank whose batch is already promised to a different brand — a batch with no
// intended brand yet is fair game. `product_volume_requirements` reads the
// open runs as demand and the unbrewed/in-tank batches as supply, so the
// brewhouse can see what still has to be brewed.
//
// Also here: `record_repack`, repacking finished goods — breaking a composed
// format (a case) into the atomic one it is made of (six four-packs). The two
// FG ledger rows share one `ref` and must net to zero volume, so a repack can
// never invent or destroy beer; the parent format's BOM decides what happens
// to the packaging material that came off (a tray returns to stock, glue is
// consumed). One level only — `format_components` is one deep by design, and
// the call only ever breaks down: the components lookup is directional.
import { beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { admin, DB, ins, makeBrewery, makeStaffCtx, seedCatalog, seedLocation, seedMaterial, seedMovement, sql } from "./helpers";
import { fixture as labelFixture, labelledCases } from "./label-fixture";
import { runCommand } from "@/lib/commands/registry";
import { shiftDays } from "@/lib/mgr/release-view";
import type { BinMoveStock } from "@/lib/commands/inventory";
import type { Report } from "@/lib/commands/compliance";
import "@/lib/commands/all";

let b: { id: string };
let fixtureDate: string;
let ctx: Awaited<ReturnType<typeof makeStaffCtx>>;
let owner: Awaited<ReturnType<typeof makeStaffCtx>>;
let stout: { brandId: string; skuId: string; formatId: string };
let pils: { brandId: string; skuId: string };

// A fermenter with `bbl` of beer in it, carrying a batch that intends `brand`
// (null for a batch that has not been promised to anything yet). Returns the
// occupancy id — the handle every packaging run points at once it starts.
async function brewInto(vesselName: string, brand: string | null, bbl: number, on: string) {
  const vessel = (await runCommand("upsert_vessel",
    { name: vesselName, kind: "fermenter", capacityBbl: 60 }, owner)) as { id: string };
  const batch = (await runCommand("schedule_batch",
    { plannedOn: on, plannedBbl: bbl, ...(brand ? { intendedBrandId: brand } : {}) }, ctx)) as { id: string };
  const day = (await runCommand("record_brew_day",
    { actuals: [], confirmEmpty: true, batchId: batch.id, vesselId: vessel.id, initialBbl: bbl, brewedOn: on }, ctx)) as {
      occupancy: { id: string };
    };
  return { occupancyId: day.occupancy.id, batchId: batch.id, vesselId: vessel.id };
}

let repackLocationId: string;
let repackBinId: string;
let caseSkuId: string;
let fourPackSkuId: string;
let looseSkuId: string;
let trayId: string;
let caseFormatId: string;

const FOUR_PACK_BBL = 0.0645;
const PER_CASE = 6;

const insert = async (table: string, row: Record<string, unknown>) => (await ins(table, row)).id;

beforeAll(async () => {
  b = await makeBrewery();
  fixtureDate = sql(`select ((now() at time zone timezone)::date - 2)::text from breweries where id='${b.id}'`, true)[0];
  ctx = await makeStaffCtx(b.id, "brewer");
  owner = await makeStaffCtx(b.id, "admin");
  stout = await seedCatalog(b.id, { product: "Stout", sku: "Stout case", bblPerUnit: 0.0645 });
  pils = await seedCatalog(b.id, { product: "Pils", sku: "Pils case", bblPerUnit: 0.0645 });

  // Fixtures for record_repack: a warehouse role can write inventory
  // movements, so a second ctx is used for those calls below.
  const warehouseCtx = await makeStaffCtx(b.id, "warehouse");
  ({ id: repackLocationId, binId: repackBinId } = await seedLocation(b.id, { name: "Repack warehouse" }));

  const repackBrandId = await insert("brands", { brewery_id: b.id, name: "Repack IPA" });
  // The atomic child carries the typed volume; the composed parent derives it.
  const fourPackFormatId = await insert("formats", {
    brewery_id: b.id, name: "4-pack 16oz", basis: "packaged", package_type: "can", bbl_per_unit: FOUR_PACK_BBL,
  });
  caseFormatId = await insert("formats", {
    brewery_id: b.id, name: "case of 6 4-packs", basis: "packaged", package_type: "can",
  });
  const { error: ce } = await admin.from("format_components").insert({
    brewery_id: b.id, parent_format_id: caseFormatId, child_format_id: fourPackFormatId, qty: PER_CASE,
  });
  if (ce) throw ce;

  caseSkuId = await insert("skus", { brewery_id: b.id, brand_id: repackBrandId, format_id: caseFormatId, name: "Repack IPA case" });
  fourPackSkuId = await insert("skus", { brewery_id: b.id, brand_id: repackBrandId, format_id: fourPackFormatId, name: "Repack IPA 4-pack" });

  // An unrelated packaged format under the same brand: not a component of the case.
  const looseFormatId = await insert("formats", {
    brewery_id: b.id, name: "single 16oz", basis: "packaged", package_type: "can", bbl_per_unit: FOUR_PACK_BBL / 4,
  });
  looseSkuId = await insert("skus", { brewery_id: b.id, brand_id: repackBrandId, format_id: looseFormatId, name: "Repack IPA single" });

  // The tray comes off whole when the case is broken, so it goes back on the shelf.
  trayId = await seedMaterial(b.id, { name: "case tray", category: "packaging", uom: "each" });
  const { error: be } = await admin.from("format_bom").insert({
    brewery_id: b.id, format_id: caseFormatId, material_id: trayId, qty_per_unit: 1, on_break: "return_to_stock",
  });
  if (be) throw be;

  await runCommand("record_movement", {
    skuId: caseSkuId, locationId: repackLocationId, binId: repackBinId, qty: 10, type: "opening_balance",
  }, warehouseCtx);
});

describe("planning a packaging run before a tank exists", () => {
  it("rejects fractional planned kegs at command and authenticated RPC boundaries, without moving inventory (#1380)", async () => {
    const formatId = await insert("formats", { brewery_id: b.id, name: "Unlabelled draft format", basis: "packaged", package_type: "keg", keg_size: "half_bbl", bbl_per_unit: 0.5 });
    const skuId = await insert("skus", { brewery_id: b.id, brand_id: stout.brandId, format_id: formatId, name: "Draft package" });
    const before = sql(`select id from inventory_movements where brewery_id='${b.id}' order by id`, true);
    const input = { brandId: stout.brandId, plannedOn: "2026-11-20", outputs: [{ skuId, qtyPlanned: 1.5 }] };
    for (const name of ["schedule_packaging_run", "update_packaging_run"]) {
      const requestId = crypto.randomUUID();
      const runId = crypto.randomUUID();
      const payload = name === "schedule_packaging_run"
        ? { brewery: b.id, brand: stout.brandId, planned_on: input.plannedOn, occupancy: null, outputs: [{ sku_id: skuId, qty_planned: 1.5 }] }
        : { brewery: b.id, run: runId, occupancy: null, outputs: [{ sku_id: skuId, qty_planned: 1.5 }], started_at: null };
      sql(`insert into private.command_requests(actor_id,brewery_id,request_id,command_name,payload_hash,result)
        values('${ctx.userId}','${b.id}','${requestId}','${name}',extensions.digest('${JSON.stringify(payload)}'::jsonb::text,'sha256'),'{"legacy":true}'::jsonb)`);
      const legacyInput = name === "schedule_packaging_run" ? input : { runId, outputs: input.outputs };
      const execution = { requestId, correlationId: requestId };
      expect(await runCommand(name, legacyInput, ctx, execution)).toEqual({ legacy: true });
      await expect(runCommand(name, { ...legacyInput, outputs: [{ skuId, qtyPlanned: 1.6 }] }, ctx, execution)).rejects.toMatchObject({ code: "conflict" });
    }
    await expect(runCommand("schedule_packaging_run", input, ctx)).rejects.toThrow(/whole number of kegs/i);
    const raw = { p_brewery: b.id, p_brand: stout.brandId, p_planned_on: input.plannedOn, p_occupancy: null, p_outputs: [{ sku_id: skuId, qty_planned: 1.5 }], p_request_id: crypto.randomUUID() };
    const rejected = await ctx.db.rpc("schedule_packaging_run", raw);
    expect(rejected.error?.message).toMatch(/whole number of kegs/i);
    expect(sql(`select count(*) from private.command_requests where request_id='${raw.p_request_id}'`, true)).toEqual(["0"]);
    const rounded = await ctx.db.rpc("schedule_packaging_run", { ...raw, p_outputs: [{ sku_id: skuId, qty_planned: 1.0001 }], p_request_id: crypto.randomUUID() });
    expect(rounded.error?.message).toMatch(/whole number of kegs/i);
    const run = await runCommand("schedule_packaging_run", { ...input, outputs: [{ skuId, qtyPlanned: 2 }] }, ctx) as { id: string };
    const update = { runId: run.id, outputs: input.outputs };
    await expect(runCommand("update_packaging_run", update, ctx)).rejects.toThrow(/whole number of kegs/i);
    const rawUpdate = await ctx.db.rpc("update_packaging_run", { p_brewery: b.id, p_run: run.id, p_occupancy: null, p_started_at: null, p_outputs: raw.p_outputs, p_request_id: crypto.randomUUID() });
    expect(rawUpdate.error?.message).toMatch(/whole number of kegs/i);
    const saved = await runCommand("get_packaging_run", { runId: run.id }, ctx) as { outputs: { qty_planned: number }[] };
    expect(saved.outputs[0].qty_planned).toBe(2);
    const fractionalCase = await runCommand("schedule_packaging_run", { ...input, outputs: [{ skuId: stout.skuId, qtyPlanned: 1.5 }] }, ctx) as { id: string; occupancy_id: string | null };
    expect(fractionalCase.occupancy_id).toBeNull();
    expect(sql(`select qty_planned from packaging_run_outputs where run_id='${fractionalCase.id}'`, true)).toEqual(["1.50"]);
    expect(sql(`select id from inventory_movements where brewery_id='${b.id}' order by id`, true)).toEqual(before);
  });
  it("schedules a run with a brand and no occupancy, and lists it with no vessel", async () => {
    const run = (await runCommand("schedule_packaging_run", {
      brandId: stout.brandId, plannedOn: "2026-11-20",
      outputs: [{ skuId: stout.skuId, qtyPlanned: 400 }],
    }, ctx)) as { id: string; occupancy_id: string | null; brand_id: string };
    expect(run.occupancy_id).toBeNull();
    expect(run.brand_id).toBe(stout.brandId);

    const listed = (await runCommand("list_packaging_runs", {}, ctx)) as {
      id: string; brand_name: string; vessel_name: string | null;
      planned_on: string; started_at: string | null; closed_at: string | null; qty_planned: number;
    }[];
    expect(listed.find((r) => r.id === run.id)).toMatchObject({
      brand_name: "Stout", vessel_name: null, planned_on: "2026-11-20",
      started_at: null, closed_at: null, qty_planned: 400,
    });

    const got = (await runCommand("get_packaging_run", { runId: run.id }, ctx)) as {
      run: { id: string; brand_name: string };
      outputs: { sku_id: string; sku_name: string; qty_planned: number; bbl_per_unit: number | null }[];
    };
    expect(got.run).toMatchObject({ id: run.id, brand_name: "Stout" });
    // bbl_per_unit lets Close packaging run start Barrels drawn from the plan (#1508).
    expect(got.outputs).toEqual([
      expect.objectContaining({ sku_id: stout.skuId, sku_name: "Stout case", qty_planned: 400, bbl_per_unit: 0.0645 }),
    ]);
  });

  it("schedules a run with no outputs at all — the tank and the counts can come later", async () => {
    const run = (await runCommand("schedule_packaging_run",
      { brandId: pils.brandId, plannedOn: "2026-11-21", outputs: [] }, ctx)) as { id: string };
    const got = (await runCommand("get_packaging_run", { runId: run.id }, ctx)) as { outputs: unknown[] };
    expect(got.outputs).toEqual([]);
  });

  it("refuses the same package listed twice instead of leaking a constraint name", async () => {
    await expect(runCommand("schedule_packaging_run", {
      brandId: stout.brandId, plannedOn: "2026-11-29",
      outputs: [{ skuId: stout.skuId, qtyPlanned: 10 }, { skuId: stout.skuId, qtyPlanned: 5 }],
    }, ctx)).rejects.toThrow(/listed twice; give it one line with the total/);
  });

  it("refuses an output whose sku belongs to another brand", async () => {
    await expect(runCommand("schedule_packaging_run", {
      brandId: stout.brandId, plannedOn: "2026-11-22",
      outputs: [{ skuId: pils.skuId, qtyPlanned: 10 }],
    }, ctx)).rejects.toThrow(/brand/i);
  });
});

describe("picking the tank", () => {
  it("refuses to start a run that has no tank, then starts once one is picked", async () => {
    const run = (await runCommand("schedule_packaging_run", {
      brandId: stout.brandId, plannedOn: "2026-11-23",
      outputs: [{ skuId: stout.skuId, qtyPlanned: 100 }],
    }, ctx)) as { id: string };

    await expect(runCommand("update_packaging_run",
      { runId: run.id, startedAt: "2026-11-23T14:00:00Z" }, ctx)).rejects.toThrow(/tank|occupancy/i);

    const { occupancyId } = await brewInto("FV-STOUT", stout.brandId, 20, "2026-11-01");
    const started = (await runCommand("update_packaging_run", {
      runId: run.id, occupancyId, startedAt: "2026-11-23T14:00:00Z",
    }, ctx)) as { occupancy_id: string; started_at: string };
    expect(started.occupancy_id).toBe(occupancyId);
    expect(started.started_at).toBeTruthy();

    const listed = (await runCommand("list_packaging_runs", {}, ctx)) as
      { id: string; vessel_name: string | null }[];
    expect(listed.find((r) => r.id === run.id)?.vessel_name).toBe("FV-STOUT");
  });

  it("checks the brand on the way in too, not only on a later update", async () => {
    // Every other test attaches the tank by update; this one hands it to
    // schedule_packaging_run, which is the trigger's insert path.
    const mismatch = await brewInto("FV-PILS-IN", pils.brandId, 12, "2026-11-05");
    await expect(runCommand("schedule_packaging_run", {
      brandId: stout.brandId, plannedOn: "2026-11-27",
      occupancyId: mismatch.occupancyId, outputs: [],
    }, ctx)).rejects.toThrow(/does not match the tank's batch brand/);

    const match = await brewInto("FV-STOUT-IN", stout.brandId, 12, "2026-11-06");
    const run = (await runCommand("schedule_packaging_run", {
      brandId: stout.brandId, plannedOn: "2026-11-27",
      occupancyId: match.occupancyId, outputs: [{ skuId: stout.skuId, qtyPlanned: 30 }],
    }, ctx)) as { id: string; occupancy_id: string };
    expect(run.occupancy_id).toBe(match.occupancyId);
  });

  it("refuses to start a run whose picked tank has since been emptied", async () => {
    const run = (await runCommand("schedule_packaging_run", {
      brandId: stout.brandId, plannedOn: "2026-11-28", outputs: [],
    }, ctx)) as { id: string };
    const { occupancyId } = await brewInto("FV-GONE", stout.brandId, 8, "2026-11-07");
    await runCommand("update_packaging_run", { runId: run.id, occupancyId }, ctx);

    // The tank is emptied after the run picked it. Neither the trigger (which
    // fires only when occupancy_id is written) nor the check constraint (which
    // only asks that it be non-null) would notice.
    // ended_at = started_at, not now(): the brew day is dated ahead of today,
    // and the occupancy's tstzrange rejects an end below its own start.
    sql(`update vessel_occupancies set ended_at = started_at where id = '${occupancyId}'`, true);

    await expect(runCommand("update_packaging_run",
      { runId: run.id, startedAt: "2026-11-28T14:00:00Z" }, ctx)).rejects.toThrow(/occupancy is closed/);
  });

  it("keeps a started run on its tank and its start time", async () => {
    // The page offers no way to change either once started; the command must refuse it too,
    // or an API caller or a stale second tab re-points the draw or rewrites the start.
    const run = (await runCommand("schedule_packaging_run", {
      brandId: stout.brandId, plannedOn: "2026-11-29", outputs: [],
    }, ctx)) as { id: string };
    const first = await brewInto("FV-STARTED-A", stout.brandId, 10, "2026-11-08");
    const second = await brewInto("FV-STARTED-B", stout.brandId, 10, "2026-11-09");
    await runCommand("update_packaging_run", { runId: run.id, occupancyId: first.occupancyId, startedAt: "2026-11-29T14:00:00Z" }, ctx);

    await expect(runCommand("update_packaging_run", { runId: run.id, occupancyId: second.occupancyId }, ctx))
      .rejects.toThrow(/already started/);
    await expect(runCommand("update_packaging_run", { runId: run.id, startedAt: "2026-11-30T09:00:00Z" }, ctx))
      .rejects.toThrow(/already started/);
    const kept = await admin.from("packaging_runs").select("occupancy_id, started_at").eq("id", run.id).single();
    expect(kept.data?.occupancy_id).toBe(first.occupancyId);
    expect(new Date(kept.data!.started_at!).toISOString()).toBe("2026-11-29T14:00:00.000Z");
  });

  it("refuses a tank whose batch is promised to a different brand", async () => {
    const run = (await runCommand("schedule_packaging_run", {
      brandId: stout.brandId, plannedOn: "2026-11-24", outputs: [],
    }, ctx)) as { id: string };
    const { occupancyId } = await brewInto("FV-PILS", pils.brandId, 20, "2026-11-02");

    await expect(runCommand("update_packaging_run", { runId: run.id, occupancyId }, ctx))
      .rejects.toThrow(/does not match the tank's batch brand/);
  });

  it("accepts a tank whose batch has no intended brand yet, and never writes that brand back", async () => {
    const run = (await runCommand("schedule_packaging_run", {
      brandId: pils.brandId, plannedOn: "2026-11-25", outputs: [],
    }, ctx)) as { id: string };
    const { occupancyId, batchId } = await brewInto("FV-BLANK", null, 15, "2026-11-03");

    const updated = (await runCommand("update_packaging_run", { runId: run.id, occupancyId }, ctx)) as
      { occupancy_id: string };
    expect(updated.occupancy_id).toBe(occupancyId);

    // The run naming a brand must not retro-brand the batch: identity stays
    // where the brewer put it (or did not).
    const batch = await admin.from("batches").select("intended_brand_id").eq("id", batchId).single();
    expect(batch.data?.intended_brand_id).toBeNull();
  });

  it("replaces the outputs of a run that has not started, and refuses any edit after close", async () => {
    const run = (await runCommand("schedule_packaging_run", {
      brandId: stout.brandId, plannedOn: "2026-11-26",
      outputs: [{ skuId: stout.skuId, qtyPlanned: 50 }],
    }, ctx)) as { id: string };

    await runCommand("update_packaging_run",
      { runId: run.id, outputs: [{ skuId: stout.skuId, qtyPlanned: 75 }] }, ctx);
    const got = (await runCommand("get_packaging_run", { runId: run.id }, ctx)) as
      { outputs: { qty_planned: number }[] };
    expect(got.outputs).toEqual([expect.objectContaining({ qty_planned: 75 })]);

    // Closing needs a tank (the check constraint), so pick one, then close.
    const { occupancyId } = await brewInto("FV-STOUT-2", stout.brandId, 10, "2026-11-04");
    await runCommand("update_packaging_run", { runId: run.id, occupancyId }, ctx);
    const closed = await admin.from("packaging_runs")
      .update({ closed_at: "2026-11-26T20:00:00Z" }).eq("id", run.id).select("closed_at").single();
    expect(closed.data?.closed_at).toBeTruthy();

    await expect(runCommand("update_packaging_run",
      { runId: run.id, outputs: [] }, ctx)).rejects.toThrow(/closed/);
  });
});

describe("what the brewhouse still has to brew", () => {
  it("lists open occupancies and reports demand, supply and the gap per brand", async () => {
    const fresh = await makeBrewery();
    const freshCtx = await makeStaffCtx(fresh.id, "brewer");
    const freshOwner = await makeStaffCtx(fresh.id, "admin");
    const cat = await seedCatalog(fresh.id, { product: "Amber", sku: "Amber case", bblPerUnit: 0.5 });

    // Demand: 100 units × 0.5 bbl = 50 bbl, on an open run planned today.
    const today = sql(`select private.brewery_today('${fresh.id}')`, true)[0];
    await runCommand("schedule_packaging_run", {
      brandId: cat.brandId, plannedOn: today, outputs: [{ skuId: cat.skuId, qtyPlanned: 100 }],
    }, freshCtx);

    // Supply: one unbrewed batch of 20 bbl promised to Amber.
    await runCommand("schedule_batch",
      { plannedOn: today, plannedBbl: 20, intendedBrandId: cat.brandId }, freshCtx);

    const rows = sql(
      `select round(demand_bbl,3), round(supply_bbl,3), round(brew_bbl,3)
       from product_volume_requirements where brand_id = '${cat.brandId}'`,
      true,
    );
    expect(rows.map((r) => r.split("|").map((c) => c.trim()))).toEqual([["50.000", "20.000", "30.000"]]);

    // In-tank beer counts as supply too, through its batch's brand.
    const vessel = (await runCommand("upsert_vessel",
      { name: "FV-AMBER", kind: "fermenter", capacityBbl: 60 }, freshOwner)) as { id: string };
    const batch = (await runCommand("schedule_batch",
      { plannedOn: today, plannedBbl: 25, intendedBrandId: cat.brandId }, freshCtx)) as { id: string };
    await runCommand("record_brew_day",
      { actuals: [], confirmEmpty: true, batchId: batch.id, vesselId: vessel.id, initialBbl: 25, brewedOn: today }, freshCtx);

    const after = sql(
      `select round(supply_bbl,3), round(brew_bbl,3)
       from product_volume_requirements where brand_id = '${cat.brandId}'`,
      true,
    );
    // 20 unbrewed + 25 in the tank = 45; demand 50 leaves 5 to brew.
    expect(after.map((r) => r.split("|").map((c) => c.trim()))).toEqual([["45.000", "5.000"]]);

    const occs = (await runCommand("list_occupancies", {}, freshCtx)) as {
      occupancy_id: string; vessel_name: string; batch_no: number;
      brand_name: string | null; bbl: number;
    }[];
    expect(occs).toEqual([expect.objectContaining({ vessel_name: "FV-AMBER", brand_name: "Amber", bbl: 25 })]);
  });
});

// Closing is the moment beer becomes stock: one lot, one production_in
// movement per package actually filled, the packaging materials consumed off
// the shelf, and bbl_drawn subtracted from the tank by `occupancy_volumes`.
// Vessels have no location, so the close names the location and bin the
// finished goods land in — the movements have to go somewhere real.
describe("closing the run", () => {
  let wh: { id: string; binId: string };
  let kegSkuId: string;
  let tray: string;
  let lid: string;

  const material = (name: string, lotTracked = false) =>
    seedMaterial(b.id, { name, category: "packaging", uom: "each", lotTracked });

  beforeAll(async () => {
    const adminCtx = await makeStaffCtx(b.id, "admin");
    wh = await seedLocation(b.id, { name: "Packaging WH" });
    // A second package of the same brand, on its own format with no BOM, so a
    // planned-but-unfilled line has something to be.
    const kegFormat = (await runCommand("upsert_format", {
      name: "½ bbl keg", basis: "packaged", packageType: "keg", kegSize: "half_bbl", bblPerUnit: 0.5,
    }, adminCtx)) as { id: string };
    kegSkuId = ((await runCommand("create_sku",
      { brandId: stout.brandId, formatId: kegFormat.id, name: "Stout keg" }, adminCtx)) as { id: string }).id;
    tray = await material("Case tray");
    lid = await material("Can lid");
    await runCommand("replace_format_bom", {
      formatId: stout.formatId,
      lines: [{ materialId: tray, qtyPerUnit: 1 }, { materialId: lid, qtyPerUnit: 24 }],
    }, adminCtx);
    // A close draws its BOM off the finished-goods bin and refuses one the bin
    // cannot cover (#436), so the shelf starts stocked for every close below.
    await seedMovement(b.id, { materialId: tray, locationId: wh.id, binId: wh.binId, qty: 10_000, createdBy: adminCtx.userId });
    await seedMovement(b.id, { materialId: lid, locationId: wh.id, binId: wh.binId, qty: 100_000, createdBy: adminCtx.userId });
  });

  // A run of its own brand and format, started in a fresh tank, whose format's
  // BOM is `lines` — for the consumption rules, away from the shared Stout BOM.
  async function bomRun(label: string, lines: { materialId: string; qtyPerUnit: number }[]) {
    const adminCtx = await makeStaffCtx(b.id, "admin");
    // Its own format name: seedCatalog shares a format by name, and the Stout BOM must not move.
    const cat = await seedCatalog(b.id, { product: label, sku: `${label} case`, format: `${label} can`, bblPerUnit: 0.0645 });
    await runCommand("replace_format_bom", { formatId: cat.formatId, lines }, adminCtx);
    const { occupancyId } = await brewInto(`FV-${label}`, cat.brandId, 10, "2026-11-10");
    const run = (await runCommand("schedule_packaging_run", {
      brandId: cat.brandId, plannedOn: "2026-12-10", occupancyId, outputs: [{ skuId: cat.skuId, qtyPlanned: 10 }],
    }, ctx)) as { id: string };
    await runCommand("update_packaging_run", { runId: run.id, startedAt: "2026-12-10T14:00:00Z" }, ctx);
    const close = (qtyActual: number) => closeWithConfirmedMaterials({
      runId: run.id, bblDrawn: 1, outputs: [{ skuId: cat.skuId, qtyActual }],
      lotCode: `L-${label}`, packagedOn: fixtureDate, locationId: wh.id, binId: wh.binId,
    }, ctx);
    return { runId: run.id, close, adminCtx };
  }

  it("rounds a discrete material up to whole units and leaves a weighed one exact (#436)", async () => {
    const carrier = await material("Half carrier");
    const shrink = await seedMaterial(b.id, { name: "Shrink film", category: "packaging", uom: "lb" });
    const { runId, close, adminCtx } = await bomRun("ROUNDUP", [
      { materialId: carrier, qtyPerUnit: 0.5 }, { materialId: shrink, qtyPerUnit: 0.5 },
    ]);
    await seedMovement(b.id, { materialId: carrier, locationId: wh.id, binId: wh.binId, qty: 10, createdBy: adminCtx.userId });
    await seedMovement(b.id, { materialId: shrink, locationId: wh.id, binId: wh.binId, qty: 10, createdBy: adminCtx.userId });

    await close(3);

    const cons = (await admin.from("packaging_run_consumptions").select("movement_id").eq("run_id", runId)).data!;
    const mm = (await admin.from("material_movements").select("material_id, qty").in("id", cons.map((c) => c.movement_id))).data!;
    const qtyByMaterial = new Map(mm.map((m) => [m.material_id as string, Number(m.qty)]));
    // Three units at half a carrier each is 1.5 carriers: nobody uses half a one.
    expect(qtyByMaterial.get(carrier)).toBe(-2);
    expect(qtyByMaterial.get(shrink)).toBe(-1.5);
  });

  it("refuses a close that needs more material than the finished-goods bin holds (#436)", async () => {
    const can = await material("Short can");
    const { runId, close, adminCtx } = await bomRun("SHORTCAN", [{ materialId: can, qtyPerUnit: 1 }]);
    await seedMovement(b.id, { materialId: can, locationId: wh.id, binId: wh.binId, qty: 5, createdBy: adminCtx.userId });

    await expect(close(10)).rejects.toThrow(/insufficient material stock for Short can: 5.*available; 10 used plus loss/);

    // Nothing of the refused close survives, and the bin is not driven negative.
    const run = (await admin.from("packaging_runs").select("closed_at").eq("id", runId).single()).data!;
    expect(run.closed_at).toBeNull();
    const [onHand] = sql(`select qty from material_bin_on_hand where material_id = '${can}' and bin_id = '${wh.binId}'`);
    expect(Number(onHand)).toBe(5);

    await close(5);
    const [after] = sql(`select coalesce(sum(qty), 0) from material_movements where material_id = '${can}' and bin_id = '${wh.binId}'`);
    expect(Number(after)).toBe(0);
  });

  // A run standing in a tank with `bbl` in it, started and ready to close.
  async function startedRun(vessel: string, bbl: number, plannedOn: string, on = fixtureDate) {
    const { occupancyId } = await brewInto(vessel, stout.brandId, bbl, on);
    const run = (await runCommand("schedule_packaging_run", {
      brandId: stout.brandId, plannedOn, occupancyId,
      outputs: [{ skuId: stout.skuId, qtyPlanned: 400 }, { skuId: kegSkuId, qtyPlanned: 10 }],
    }, ctx)) as { id: string };
    await runCommand("update_packaging_run", { runId: run.id, startedAt: `${plannedOn}T14:00:00Z` }, ctx);
    return { runId: run.id, occupancyId };
  }

  it("rejects packaged volume above draw below tank and batch capacity without any close effects (#723)", async () => {
    const { runId, occupancyId } = await startedRun("FV-DRAW-GUARD", 10, "2026-12-01");
    const requestId = crypto.randomUUID();
    const materialsBefore = sql(`select id::text from material_movements where brewery_id='${b.id}' order by id`, true);
    await expect(closeWithConfirmedMaterials({
      runId, bblDrawn: 1, outputs: [{ skuId: stout.skuId, qtyActual: 10 }, { skuId: kegSkuId, qtyActual: 3 }],
      lotCode: "DRAW-GUARD", packagedOn: fixtureDate, locationId: wh.id, binId: wh.binId,
    }, ctx, { requestId, correlationId: crypto.randomUUID() })).rejects.toThrow(/packaged .* bbl but .* drawn/i);
    expect(sql(`select (closed_at is null and bbl_drawn is null)::text from packaging_runs where id='${runId}'`, true)).toEqual(["true"]);
    expect(sql(`select count(*) from lots where packaging_run_id='${runId}'`, true)).toEqual(["0"]);
    expect(sql(`select count(*) from inventory_movements where ref='${runId}'`, true)).toEqual(["0"]);
    expect(sql(`select count(*) from packaging_run_outputs where run_id='${runId}' and (qty_actual is not null or movement_id is not null)`, true)).toEqual(["0"]);
    expect(sql(`select count(*) from packaging_material_records where run_id='${runId}'`, true)).toEqual(["0"]);
    expect(sql(`select count(*) from packaging_run_consumptions where run_id='${runId}'`, true)).toEqual(["0"]);
    expect(sql(`select id::text from material_movements where brewery_id='${b.id}' order by id`, true)).toEqual(materialsBefore);
    expect(sql(`select count(*) from private.command_requests where request_id='${requestId}'`, true)).toEqual(["0"]);
    expect(sql(`select bbl from occupancy_volumes where occupancy_id='${occupancyId}'`, true)).toEqual(["10.000"]);
    await expect(closeWithConfirmedMaterials({
      runId, bblDrawn: 3, outputs: [{ skuId: stout.skuId, qtyActual: 10 }, { skuId: kegSkuId, qtyActual: 3 }],
      lotCode: "DRAW-GUARD", packagedOn: fixtureDate, locationId: wh.id, binId: wh.binId,
    }, ctx, { requestId, correlationId: crypto.randomUUID() })).resolves.toMatchObject({ bbl_drawn: 3 });
  });

  it.each([
    ...[1, 1.001].flatMap(available => [1, 1.0004, 1.00049999, 1.0005, 1.00050001, 1.0006].map(draw => ({
      available, draw, accepted: available > 1 || draw < 1.0005, stored: draw < 1.0005 ? 1 : 1.001,
    }))),
    { available: 1.0005, draw: 1.0005, accepted: false, stored: 1.001 },
  ])("checks raw and rounded first-close draw $draw against $available bbl", async ({ available, draw, accepted, stored }) => {
    const { occupancyId, batchId } = await brewInto(`FV-TANK-LIMIT-${crypto.randomUUID()}`, stout.brandId, 1, fixtureDate);
    if (available > 1) await insert("volume_adjustments", {
      brewery_id: b.id, occupancy_id: occupancyId, bbl: Number((available - 1).toFixed(8)), reason: "measurement", at: `${fixtureDate}T12:00:00Z`, created_by: ctx.userId,
    });
    const run = await runCommand("schedule_packaging_run", {
      brandId: stout.brandId, plannedOn: fixtureDate, occupancyId, outputs: [{ skuId: kegSkuId, qtyPlanned: 2 }],
    }, ctx) as { id: string };
    await runCommand("update_packaging_run", { runId: run.id, startedAt: `${fixtureDate}T14:00:00Z` }, ctx);
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const input = {
      runId: run.id, bblDrawn: draw, outputs: [{ skuId: kegSkuId, qtyActual: 2 }],
      lotCode: `TANK-LIMIT-${crypto.randomUUID()}`, packagedOn: fixtureDate, locationId: wh.id, binId: wh.binId,
    };
    if (!accepted) {
      await expect(closeWithConfirmedMaterials(input, ctx, execution)).rejects.toThrow(/only .* bbl in that tank; asked to draw/);
      expect(sql(`select (closed_at is null and bbl_drawn is null)::text from packaging_runs where id='${run.id}'`, true)).toEqual(["true"]);
      expect(sql(`select count(*) from lots where packaging_run_id='${run.id}'`, true)).toEqual(["0"]);
      expect(sql(`select count(*) from inventory_movements where ref='${run.id}'`, true)).toEqual(["0"]);
      expect(sql(`select count(*) from packaging_run_outputs where run_id='${run.id}' and (qty_actual is not null or movement_id is not null)`, true)).toEqual(["0"]);
      expect(sql(`select count(*) from packaging_material_records where run_id='${run.id}'`, true)).toEqual(["0"]);
      expect(sql(`select count(*) from packaging_run_consumptions where run_id='${run.id}'`, true)).toEqual(["0"]);
      expect(sql(`select count(*) from private.command_requests where request_id='${execution.requestId}'`, true)).toEqual(["0"]);
      expect(sql(`select bbl from occupancy_volumes where occupancy_id='${occupancyId}'`, true).map(Number)).toEqual([available]);
      // A rejected request can be corrected without a poisoned request claim.
      await expect(closeWithConfirmedMaterials({ ...input, bblDrawn: 1 }, ctx, execution)).resolves.toMatchObject({ bbl_drawn: 1 });
      return;
    }
    const saved = await closeWithConfirmedMaterials(input, ctx, execution);
    expect(saved).toMatchObject({ bbl_drawn: stored });
    expect(await closeWithConfirmedMaterials(input, ctx, execution)).toEqual(saved);
    await expect(closeWithConfirmedMaterials({ ...input, bblDrawn: draw + 0.00001 }, ctx, execution)).rejects.toMatchObject({ code: "conflict" });
    expect(Number(sql(`select bbl from occupancy_volumes where occupancy_id='${occupancyId}'`, true)[0])).toBeCloseTo(available - stored, 8);
    expect(sql(`select sum(bbl) from inventory_movements where ref='${run.id}'`, true).map(Number)).toEqual([1]);
    const balance = await runCommand("get_batch_completion_preview", { batchId }, ctx) as { residualBbl: number; inTankBbl: number; inTankRequiresConfirmation: boolean };
    expect(Number(balance.residualBbl)).toBeCloseTo(available - 1, 8);
    expect(Number(balance.inTankBbl)).toBeCloseTo(available - stored, 8);
    const completed = await runCommand("complete_batch", {
      batchId, ...(balance.inTankRequiresConfirmation ? { confirmInTankBbl: Number(balance.inTankBbl) } : {}),
    }, ctx) as { closedAt: string };
    expect(completed.closedAt).toBeTruthy();
  });

  it.each([0, 0.0005, 0.00050001])("checks each run's frozen output against draw with excess %s bbl (#723)", async (excess) => {
    const cat = await seedCatalog(b.id, { product: `Precision ${excess}`, format: `Precision ${excess}`, bblPerUnit: 1 + excess });
    const { occupancyId } = await brewInto(`FV-PRECISION-${excess}`, cat.brandId, 10, "2026-11-10");
    for (let index = 0; index < 2; index++) {
      const run = await runCommand("schedule_packaging_run", {
        brandId: cat.brandId, plannedOn: "2026-12-01", occupancyId, outputs: [{ skuId: cat.skuId, qtyPlanned: 1 }],
      }, ctx) as { id: string };
      await runCommand("update_packaging_run", { runId: run.id, startedAt: "2026-12-01T14:00:00Z" }, ctx);
      const close = closeWithConfirmedMaterials({
        runId: run.id, bblDrawn: 1, outputs: [{ skuId: cat.skuId, qtyActual: 1 }],
        lotCode: `PRECISION-${excess}-${index}`, packagedOn: fixtureDate, locationId: wh.id, binId: wh.binId,
      }, ctx);
      if (excess > 0.0005) await expect(close).rejects.toThrow(/packaged .* bbl but .* drawn/i);
      else await expect(close).resolves.toMatchObject({ bbl_drawn: 1 });
    }
    expect(sql(`select bbl from occupancy_volumes where occupancy_id='${occupancyId}'`, true)).toEqual([excess > 0.0005 ? "10.000" : "8.000"]);
  });

  it.each([
    [1.0004, 1.0009, false, 1],
    [1.0004, 1.0005, true, 1],
    [1.0006, 1.0015, true, 1.001],
    [1.0006, 1.00150001, false, 1.001],
  ])("compares output with stored draw precision: draw %s, output %s (#723)", async (draw, output, accepted, stored) => {
    const cat = await seedCatalog(b.id, { product: `Canonical ${output}`, format: `Canonical ${output}`, bblPerUnit: output });
    const { occupancyId } = await brewInto(`FV-CANONICAL-${output}`, cat.brandId, 10, "2026-11-10");
    const run = await runCommand("schedule_packaging_run", {
      brandId: cat.brandId, plannedOn: "2026-12-01", occupancyId, outputs: [{ skuId: cat.skuId, qtyPlanned: 1 }],
    }, ctx) as { id: string };
    await runCommand("update_packaging_run", { runId: run.id, startedAt: "2026-12-01T14:00:00Z" }, ctx);
    const input = { runId: run.id, bblDrawn: draw, outputs: [{ skuId: cat.skuId, qtyActual: 1 }],
      lotCode: `CANONICAL-${output}`, packagedOn: fixtureDate, locationId: wh.id, binId: wh.binId };
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    if (accepted) {
      const closed = await closeWithConfirmedMaterials(input, ctx, execution);
      expect(closed).toMatchObject({ bbl_drawn: stored });
      expect(await closeWithConfirmedMaterials(input, ctx, execution)).toEqual(closed);
      await expect(closeWithConfirmedMaterials({ ...input, bblDrawn: draw + 0.00001 }, ctx, execution))
        .rejects.toMatchObject({ code: "conflict" });
    } else {
      await expect(closeWithConfirmedMaterials(input, ctx, execution)).rejects.toThrow(/packaged .* bbl but .* drawn/i);
      expect(sql(`select count(*) from private.command_requests where request_id='${execution.requestId}'`, true)).toEqual(["0"]);
    }
  });

  it.each([null, "NaN", "Infinity", "-Infinity", -1])("rejects invalid direct RPC draw %s without effects (#723)", async (draw) => {
    const { runId, occupancyId } = await startedRun(`FV-INVALID-DRAW-${draw}`, 10, "2026-12-01");
    const plan = await runCommand("get_packaging_close_plan", { runId }, ctx) as { revision: string; planned: { materialId: string }[] };
    const requestId = crypto.randomUUID();
    const result = await ctx.db.rpc("close_packaging_run", {
      p_brewery: b.id, p_run: runId, p_bbl_drawn: draw as unknown as number,
      p_outputs: [{ sku_id: kegSkuId, qty_actual: 1 }], p_lot_code: `INVALID-${draw}`,
      p_packaged_on: fixtureDate, p_best_by: null as unknown as string, p_location: wh.id, p_bin: wh.binId,
      p_request_id: requestId, p_plan_revision: plan.revision, p_actuals: plan.planned.map(row => ({
        material_id: row.materialId, location_id: wh.id, bin_id: wh.binId, lot_id: null, used: 0, loss: 0, unused: 0,
      })),
    });
    expect(result.error?.message).toMatch(/barrels drawn must be nonnegative and finite/i);
    expect(sql(`select (closed_at is null and bbl_drawn is null)::text from packaging_runs where id='${runId}'`, true)).toEqual(["true"]);
    expect(sql(`select count(*) from lots where packaging_run_id='${runId}'`, true)).toEqual(["0"]);
    expect(sql(`select count(*) from inventory_movements where ref='${runId}'`, true)).toEqual(["0"]);
    expect(sql(`select count(*) from packaging_material_records where run_id='${runId}'`, true)).toEqual(["0"]);
    expect(sql(`select count(*) from packaging_run_consumptions where run_id='${runId}'`, true)).toEqual(["0"]);
    expect(sql(`select count(*) from private.command_requests where request_id='${requestId}'`, true)).toEqual(["0"]);
    expect(sql(`select bbl from occupancy_volumes where occupancy_id='${occupancyId}'`, true)).toEqual(["10.000"]);
  });

  it("lists runs with their plan and output by unit, an unfinished run's material shortages, and unfinished runs soonest first", async () => {
    const catalog = await seedCatalog(b.id, { product: "Listed", sku: "Listed case", bblPerUnit: 0.1, format: "Listed case" });
    await admin.from("formats").update({ units_per_case: 24 }).eq("id", catalog.formatId).throwOnError();
    const kegFormatId = await insert("formats", { brewery_id: b.id, name: "Listed half", basis: "packaged", package_type: "keg", keg_size: "half_bbl", bbl_per_unit: 0.5 });
    const kegSkuId = await insert("skus", { brewery_id: b.id, brand_id: catalog.brandId, format_id: kegFormatId, name: "Listed half" });
    const { occupancyId, batchId } = await brewInto("FV-LISTED", catalog.brandId, 10, "2026-11-10");
    const run = await runCommand("schedule_packaging_run", { brandId: catalog.brandId, plannedOn: "2026-12-01", occupancyId, outputs: [{ skuId: catalog.skuId, qtyPlanned: 10 }, { skuId: kegSkuId, qtyPlanned: 2 }] }, ctx) as { id: string };
    await runCommand("update_packaging_run", { runId: run.id, startedAt: "2026-12-01T14:00:00Z" }, ctx);
    await closeWithConfirmedMaterials({ runId: run.id, bblDrawn: 2.5, outputs: [{ skuId: catalog.skuId, qtyActual: 10 }, { skuId: kegSkuId, qtyActual: 2 }], lotCode: "LISTED", packagedOn: fixtureDate, locationId: wh.id, binId: wh.binId }, ctx);

    type ByUnit = { unit: string; qty: number; bbl: number | null }[];
    type Listed = { id: string; planned: ByUnit; outputs: ByUnit; shortages?: { name: string; short: number; unit: string }[] };
    const history = await runCommand("list_packaging_history", {}, ctx) as { rows: Listed[] };
    const closed = history.rows.find(row => row.id === run.id)!;
    expect(closed.planned).toHaveLength(2);
    expect(closed.planned).toEqual(expect.arrayContaining([{ unit: "case", qty: 10, bbl: 1 }, { unit: "keg", qty: 2, bbl: 1 }]));
    // Shortages are for work still to do, so history carries none.
    expect(closed.shortages).toBeUndefined();
    expect(closed.outputs).toHaveLength(2);
    expect(closed.outputs).toEqual(expect.arrayContaining([{ unit: "case", qty: 10, bbl: 1 }, { unit: "keg", qty: 2, bbl: 1 }]));

    // The case format now needs one lid per case, and none is in stock or on order.
    const lid = await material("Listed lid");
    await runCommand("replace_format_bom", { formatId: catalog.formatId, lines: [{ materialId: lid, qtyPerUnit: 1 }] }, await makeStaffCtx(b.id, "admin"));
    const later = await runCommand("schedule_packaging_run", { brandId: catalog.brandId, plannedOn: "2027-03-05", outputs: [{ skuId: catalog.skuId, qtyPlanned: 3 }] }, ctx) as { id: string };
    const sooner = await runCommand("schedule_packaging_run", { brandId: catalog.brandId, plannedOn: "2027-03-03", outputs: [] }, ctx) as { id: string };
    const upcoming = await runCommand("list_packaging_runs", {}, ctx) as Listed[];
    const position = (id: string) => upcoming.findIndex(row => row.id === id);
    expect(position(sooner.id)).toBeLessThan(position(later.id));
    // A plan is not output: an unfinished run has packaged nothing yet.
    expect(upcoming[position(later.id)].outputs).toEqual([]);
    expect(upcoming[position(later.id)].planned).toEqual([{ unit: "case", qty: 3, bbl: expect.closeTo(0.3) }]);
    expect(upcoming[position(later.id)].shortages).toEqual([{ name: "Listed lid", short: 3, unit: "each" }]);
    expect(upcoming[position(sooner.id)]).toMatchObject({ planned: [], shortages: [] });
    // Same brand is not enough: neither tankless plan belongs to this batch.
    const plannedOn = shiftDays(fixtureDate, 1);
    const scheduled = await runCommand("schedule_packaging_run", { brandId: catalog.brandId, plannedOn, occupancyId, outputs: [{ skuId: kegSkuId, qtyPlanned: 4 }] }, ctx) as { id: string };
    const cancelled = await runCommand("schedule_packaging_run", { brandId: catalog.brandId, plannedOn, occupancyId, outputs: [] }, ctx) as { id: string };
    await runCommand("cancel_packaging_run", { runId: cancelled.id }, ctx);
    expect(await runCommand("list_batch_packaging_runs", { batchId, includeCancelled: false }, ctx)).toMatchObject([
      { id: run.id, lot_code: "LISTED", packaged_on: fixtureDate, formats: expect.arrayContaining([
        { format: "Listed case", qty_planned: 10, qty_actual: 10, bbl: 1 },
        { format: "Listed half", qty_planned: 2, qty_actual: 2, bbl: 1 },
      ]) },
      { id: scheduled.id, planned_on: plannedOn, lot_code: null, formats: [{ format: "Listed half", qty_planned: 4, qty_actual: null, bbl: null }] },
    ]);
    // A planned format with no volume leaves the plan's barrels unknown, not zero.
    const noVolumeFormatId = await insert("formats", { brewery_id: b.id, name: "Listed no volume", basis: "packaged", package_type: "can" });
    const noVolumeSkuId = await insert("skus", { brewery_id: b.id, brand_id: catalog.brandId, format_id: noVolumeFormatId, name: "Listed no volume" });
    const unknown = await runCommand("schedule_packaging_run", { brandId: catalog.brandId, plannedOn: "2027-03-07", outputs: [{ skuId: catalog.skuId, qtyPlanned: 3 }, { skuId: noVolumeSkuId, qtyPlanned: 1 }] }, ctx) as { id: string };
    const relisted = await runCommand("list_packaging_runs", {}, ctx) as Listed[];
    expect(relisted.find(row => row.id === unknown.id)!.planned).toEqual(expect.arrayContaining([{ unit: "each", qty: 1, bbl: null }]));
  });

  it("list_occupancies can name only the brite tanks no unfinished run draws from", async () => {
    const catalog = await seedCatalog(b.id, { product: "Ready", sku: "Ready case", format: "Ready case" });
    const brite = await runCommand("upsert_vessel", { name: "BT-READY", kind: "brite", capacityBbl: 60 }, owner) as { id: string };
    const batch = await runCommand("schedule_batch", { plannedOn: "2026-11-10", plannedBbl: 8, intendedBrandId: catalog.brandId }, ctx) as { id: string };
    const day = await runCommand("record_brew_day", { actuals: [], confirmEmpty: true, batchId: batch.id, vesselId: brite.id, initialBbl: 8, brewedOn: "2026-11-10" }, ctx) as { occupancy: { id: string } };
    const fermenter = await brewInto("FV-NOT-READY", catalog.brandId, 8, "2026-11-10");

    type Tank = { occupancy_id: string; vessel_name: string; brand_id: string | null };
    const ready = async () => (await runCommand("list_occupancies", { readyToPackage: true }, ctx)) as Tank[];
    expect((await ready()).find(tank => tank.occupancy_id === day.occupancy.id)).toMatchObject({ vessel_name: "BT-READY", brand_id: catalog.brandId });
    // Beer still in a fermenter is not ready, though the full list has it.
    expect((await ready()).some(tank => tank.occupancy_id === fermenter.occupancyId)).toBe(false);
    expect(((await runCommand("list_occupancies", {}, ctx)) as Tank[]).some(tank => tank.occupancy_id === fermenter.occupancyId)).toBe(true);
    // Once a run is planned from the tank, it is no longer waiting.
    const run = await runCommand("schedule_packaging_run", { brandId: catalog.brandId, plannedOn: "2026-12-01", occupancyId: day.occupancy.id, outputs: [] }, ctx) as { id: string };
    expect((await ready()).some(tank => tank.occupancy_id === day.occupancy.id)).toBe(false);
    const tanks = await runCommand("get_packaging_tanks", {}, ctx) as { occupancies: Tank[]; ready: Tank[]; planned: { occupancy_id: string | null }[] };
    expect(tanks.occupancies).toContainEqual(expect.objectContaining({ occupancy_id: day.occupancy.id }));
    expect(tanks.occupancies).toContainEqual(expect.objectContaining({ occupancy_id: fermenter.occupancyId }));
    expect(tanks.ready.some(tank => tank.occupancy_id === day.occupancy.id)).toBe(false);
    expect(tanks.planned).toContainEqual({ occupancy_id: day.occupancy.id });
    await runCommand("cancel_packaging_run", { runId: run.id }, ctx);
    expect((await ready()).some(tank => tank.occupancy_id === day.occupancy.id)).toBe(true);
    const after = await runCommand("get_packaging_tanks", {}, ctx) as typeof tanks;
    expect(after.ready).toContainEqual(expect.objectContaining({ occupancy_id: day.occupancy.id }));
    expect(after.planned).not.toContainEqual({ occupancy_id: day.occupancy.id });
  });

  it("keeps a tank ready to package while beer is left in it, and drops it once a run empties it", async () => {
    const catalog = await seedCatalog(b.id, { product: "Emptied", sku: "Emptied case", format: "Emptied case", bblPerUnit: 0.1 });
    const brite = await runCommand("upsert_vessel", { name: "BT-EMPTIED", kind: "brite", capacityBbl: 60 }, owner) as { id: string };
    const batch = await runCommand("schedule_batch", { plannedOn: "2026-11-10", plannedBbl: 8, intendedBrandId: catalog.brandId }, ctx) as { id: string };
    const { occupancy } = await runCommand("record_brew_day", { actuals: [], confirmEmpty: true, batchId: batch.id, vesselId: brite.id, initialBbl: 8, brewedOn: "2026-11-10" }, ctx) as { occupancy: { id: string } };
    const packageBbl = async (bbl: number) => {
      const run = await runCommand("schedule_packaging_run", { brandId: catalog.brandId, plannedOn: fixtureDate, occupancyId: occupancy.id, outputs: [{ skuId: catalog.skuId, qtyPlanned: bbl * 10 }] }, ctx) as { id: string };
      await runCommand("update_packaging_run", { runId: run.id, startedAt: `${fixtureDate}T14:00:00Z` }, ctx);
      await closeWithConfirmedMaterials({ runId: run.id, bblDrawn: bbl, outputs: [{ skuId: catalog.skuId, qtyActual: bbl * 10 }], lotCode: `EMPTIED-${bbl}`, packagedOn: fixtureDate, locationId: wh.id, binId: wh.binId }, ctx);
    };
    type Tank = { occupancy_id: string; bbl: number };
    const listed = async () => {
      const tanks = await runCommand("get_packaging_tanks", {}, ctx) as { occupancies: Tank[]; ready: Tank[] };
      const bblIn = (rows: Tank[]) => rows.find(tank => tank.occupancy_id === occupancy.id)?.bbl;
      return { ready: bblIn(tanks.ready), occupied: bblIn(tanks.occupancies) };
    };
    await packageBbl(7);
    expect(await listed()).toEqual({ ready: 1, occupied: 1 });
    // The empty tank stays in the full list, where the closed run finds it to offer Complete batch.
    await packageBbl(1);
    expect(await listed()).toEqual({ ready: undefined, occupied: 0 });
  });

  it("gives a closed run in history the day it was packaged, not the day it was planned", async () => {
    const catalog = await seedCatalog(b.id, { product: "Late close", sku: "Late close case", format: "Late close case", bblPerUnit: 0.1 });
    const plannedOn = shiftDays(fixtureDate, -3);
    const { occupancyId } = await brewInto("FV-LATE-CLOSE", catalog.brandId, 8, plannedOn);
    const plan = () => runCommand("schedule_packaging_run", { brandId: catalog.brandId, plannedOn, occupancyId, outputs: [{ skuId: catalog.skuId, qtyPlanned: 10 }] }, ctx) as Promise<{ id: string }>;
    const [closed, cancelled] = [await plan(), await plan()];
    await runCommand("cancel_packaging_run", { runId: cancelled.id }, ctx);
    await runCommand("update_packaging_run", { runId: closed.id, startedAt: `${plannedOn}T14:00:00Z` }, ctx);
    await closeWithConfirmedMaterials({ runId: closed.id, bblDrawn: 1, outputs: [{ skuId: catalog.skuId, qtyActual: 10 }], lotCode: "LATE-CLOSE", packagedOn: fixtureDate, locationId: wh.id, binId: wh.binId }, ctx);
    const { rows } = await runCommand("list_packaging_history", {}, ctx) as { rows: { id: string }[] };
    expect(rows.find(run => run.id === closed.id)).toMatchObject({ planned_on: plannedOn, packaged_on: fixtureDate });
    expect(rows.find(run => run.id === cancelled.id)).toMatchObject({ planned_on: plannedOn, packaged_on: null });
  });

  it("keeps closed yield and consumed materials frozen after a format correction", async () => {
    const catalog = await seedCatalog(b.id, { product: "Correction", sku: "Correction case", bblPerUnit: 0.1 });
    const editor = await makeStaffCtx(b.id, "admin");
    const { occupancyId } = await brewInto("FV-CORRECTION", catalog.brandId, 10, "2026-11-10");
    const run = await runCommand("schedule_packaging_run", { brandId: catalog.brandId, plannedOn: "2026-12-01", occupancyId, outputs: [{ skuId: catalog.skuId, qtyPlanned: 10 }] }, ctx) as { id: string };
    await runCommand("update_packaging_run", { runId: run.id, startedAt: "2026-12-01T14:00:00Z" }, ctx);
    await runCommand("replace_format_bom", { formatId: catalog.formatId, lines: [{ materialId: tray, qtyPerUnit: 1 }] }, editor);
    await closeWithConfirmedMaterials({ runId: run.id, bblDrawn: 2, outputs: [{ skuId: catalog.skuId, qtyActual: 10 }], lotCode: "CORRECTION", packagedOn: fixtureDate, locationId: wh.id, binId: wh.binId }, ctx);
    const yieldBefore = await admin.from("packaging_run_yields").select("*").eq("run_id", run.id).single();
    expect(yieldBefore.data).toMatchObject({ bbl_packaged: 1, loss_bbl: 1 });
    const links = await ctx.db.from("packaging_run_consumptions").select("movement_id").eq("run_id", run.id);
    expect(links.error).toBeNull();
    const movementIds = links.data!.map(row => row.movement_id);
    const materialsBefore = await ctx.db.from("material_movements").select("id,qty").in("id", movementIds);
    expect(materialsBefore.error).toBeNull();
    expect(materialsBefore.data).toHaveLength(1);
    expect(Number(materialsBefore.data![0].qty)).toBe(-10);
    // #632: upsert_format refuses a volume edit on an in-use format; a direct write still proves the freeze
    expect((await admin.from("formats").update({ name: "Corrected case", bbl_per_unit: 0.2 }).eq("id", catalog.formatId)).error).toBeNull();
    await runCommand("replace_format_bom", { formatId: catalog.formatId, lines: [{ materialId: tray, qtyPerUnit: 2 }] }, editor);
    expect((await admin.from("packaging_run_yields").select("*").eq("run_id", run.id).single()).data).toEqual(yieldBefore.data);
    expect(await runCommand("get_packaging_run", { runId: run.id }, ctx)).toMatchObject({
      outputs: [{ qty_actual: 10, bbl_per_unit: 0.2, bbl: 1 }],
    });
    expect((await ctx.db.from("material_movements").select("id,qty").in("id", movementIds)).data).toEqual(materialsBefore.data);
    const next = await runCommand("record_movement", { skuId: catalog.skuId, locationId: wh.id, binId: wh.binId, qty: 10, type: "opening_balance" }, editor) as { bbl: number };
    expect(Number(next.bbl)).toBe(2);
  });

  it("writes the lot, a production_in per package filled, the BOM consumptions, and draws the tank down", async () => {
    const { runId, occupancyId } = await startedRun("FV-CLOSE", 30, "2026-12-01");

    const closed = (await closeWithConfirmedMaterials({
      runId, bblDrawn: 26, outputs: [{ skuId: stout.skuId, qtyActual: 396 }],
      lotCode: "L2026-336", packagedOn: fixtureDate, bestBy: "2027-06-01",
      locationId: wh.id, binId: wh.binId,
    }, ctx)) as { closed_at: string; bbl_drawn: string };
    expect(closed.closed_at).toBeTruthy();
    expect(Number(closed.bbl_drawn)).toBe(26);

    const lot = (await admin.from("lots").select("id, code, brand_id, packaged_on, best_by")
      .eq("packaging_run_id", runId).single()).data!;
    expect(lot).toMatchObject({
      code: "L2026-336", brand_id: stout.brandId, packaged_on: fixtureDate, best_by: "2027-06-01",
    });

    const moves = (await admin.from("inventory_movements")
      .select("id, sku_id, qty, type, lot_id, location_id, bin_id, ref").eq("ref", runId)).data!;
    expect(moves).toEqual([expect.objectContaining({
      sku_id: stout.skuId, type: "production_in", lot_id: lot.id,
      location_id: wh.id, bin_id: wh.binId,
    })]);
    expect(Number(moves[0].qty)).toBe(396);

    // The filled line carries its movement; the planned-but-unfilled keg line
    // is settled at zero rather than left ambiguous.
    const outs = (await admin.from("packaging_run_outputs")
      .select("sku_id, qty_actual, movement_id").eq("run_id", runId)).data!;
    const bySku = new Map(outs.map((o) => [o.sku_id as string, o]));
    expect(Number(bySku.get(stout.skuId)!.qty_actual)).toBe(396);
    expect(bySku.get(stout.skuId)!.movement_id).toBe(moves[0].id);
    expect(Number(bySku.get(kegSkuId)!.qty_actual)).toBe(0);
    expect(bySku.get(kegSkuId)!.movement_id).toBeNull();

    const cons = (await admin.from("packaging_run_consumptions").select("movement_id").eq("run_id", runId)).data!;
    expect(cons).toHaveLength(2);
    const mm = (await admin.from("material_movements")
      .select("material_id, qty, type, location_id, bin_id")
      .in("id", cons.map((c) => c.movement_id))).data!;
    expect(mm.every((m) => m.type === "consumption" && m.location_id === wh.id && m.bin_id === wh.binId)).toBe(true);
    const qtyByMaterial = new Map(mm.map((m) => [m.material_id as string, Number(m.qty)]));
    expect(qtyByMaterial.get(tray)).toBe(-396);
    expect(qtyByMaterial.get(lid)).toBe(-396 * 24);

    const [vol] = sql(`select round(bbl,3) from occupancy_volumes where occupancy_id = '${occupancyId}'`, true);
    expect(vol.trim()).toBe("4.000");
  });

  it("refuses fractional actual kegs before rounding, and still takes a fractional case count (#1477)", async () => {
    const { runId } = await startedRun("FV-WHOLE-KEG", 20, "2026-12-04");
    const close = (kegs: number) => closeWithConfirmedMaterials({
      runId, bblDrawn: 10, outputs: [{ skuId: stout.skuId, qtyActual: 10.5 }, { skuId: kegSkuId, qtyActual: kegs }],
      lotCode: `WK-${Math.random().toString(36).slice(2, 8)}`, packagedOn: fixtureDate, locationId: wh.id, binId: wh.binId,
    }, ctx);
    const run = await runCommand("get_packaging_run", { runId }, ctx) as { outputs: { sku_id: string; whole: boolean }[] };
    expect(Object.fromEntries(run.outputs.map((o) => [o.sku_id, o.whole]))).toEqual({ [stout.skuId]: false, [kegSkuId]: true });
    await expect(close(1.5)).rejects.toThrow("Enter a whole number of kegs.");
    await expect(close(1.99)).rejects.toThrow("Enter a whole number of kegs.");
    expect(sql(`select count(*) from inventory_movements where ref='${runId}'`, true)).toEqual(["0"]);
    await close(2);
  });

  it("refuses a second close, an unknown package, and more beer than the tank holds", async () => {
    const { runId } = await startedRun("FV-CLOSE-2", 20, "2026-12-02");
    const close = (over: Record<string, unknown> = {}) => closeWithConfirmedMaterials({
      runId, bblDrawn: 10, outputs: [{ skuId: stout.skuId, qtyActual: 100 }],
      lotCode: `L-${Math.random().toString(36).slice(2, 8)}`, packagedOn: fixtureDate,
      locationId: wh.id, binId: wh.binId, ...over,
    }, ctx);

    await expect(close({ outputs: [{ skuId: pils.skuId, qtyActual: 1 }] }))
      .rejects.toThrow(/not one of this run's planned outputs/);
    await expect(close({ bblDrawn: 20.5 })).rejects.toThrow(/more than the tank holds|only .* bbl/i);
    // 1000 cases is 64.5 bbl out of a 20 bbl tank: a typo, not beer (#432).
    await expect(close({ outputs: [{ skuId: stout.skuId, qtyActual: 1000 }] })).rejects.toThrow(/packaged .* bbl but the tank held/i);

    await close();
    await expect(close()).rejects.toThrow(/closed/);
  });

  it("refuses to close a run with no tank, or one that never started", async () => {
    const noTank = (await runCommand("schedule_packaging_run",
      { brandId: stout.brandId, plannedOn: "2026-12-03", outputs: [] }, ctx)) as { id: string };
    const args = {
      bblDrawn: 1, outputs: [], lotCode: "L-notank", packagedOn: fixtureDate,
      locationId: wh.id, binId: wh.binId,
    };
    await expect(closeWithConfirmedMaterials({ runId: noTank.id, ...args }, ctx))
      .rejects.toThrow(/tank|occupancy/i);

    const { occupancyId } = await brewInto("FV-NOSTART", stout.brandId, 10, "2026-11-11");
    const unstarted = (await runCommand("schedule_packaging_run",
      { brandId: stout.brandId, plannedOn: "2026-12-04", occupancyId, outputs: [] }, ctx)) as { id: string };
    await expect(closeWithConfirmedMaterials(
      { runId: unstarted.id, ...args, lotCode: "L-nostart", packagedOn: fixtureDate }, ctx))
      .rejects.toThrow(/start the run before closing it/);
  });

  it("draws a lot-tracked material first-expiring-first across the bin's lots (#436)", async () => {
    const crown = await material("Tracked crown", true);
    const { runId, close, adminCtx } = await bomRun("FEFO", [{ materialId: crown, qtyPerUnit: 1 }]);
    const lot = (code: string, best_by: string | null, received_on: string) =>
      insert("material_lots", { brewery_id: b.id, material_id: crown, lot_code: code, best_by, received_on });
    const late = await lot("CR-LATE", "2027-06-01", "2026-10-01");
    const early = await lot("CR-EARLY", "2027-01-01", "2026-11-01");
    const undated = await lot("CR-NONE", null, "2026-09-01");
    for (const lotId of [late, early, undated]) {
      await seedMovement(b.id, { materialId: crown, locationId: wh.id, binId: wh.binId, qty: 4, lotId, createdBy: adminCtx.userId });
    }

    await close(7);

    const cons = (await admin.from("packaging_run_consumptions").select("movement_id").eq("run_id", runId)).data!;
    const mm = (await admin.from("material_movements").select("lot_id, qty").in("id", cons.map((c) => c.movement_id))).data!;
    // Earliest best-by first, then the next; a lot with no best-by goes last.
    expect(new Map(mm.map((m) => [m.lot_id as string, Number(m.qty)]))).toEqual(new Map([[early, -4], [late, -3]]));
  });

  it("refuses a lot-tracked draw that only stock outside a lot could cover (#436)", async () => {
    const crown = await material("Half-lotted crown", true);
    const { close, adminCtx } = await bomRun("LOTLESS", [{ materialId: crown, qtyPerUnit: 1 }]);
    const lotId = await insert("material_lots", { brewery_id: b.id, material_id: crown, lot_code: "HL-1", best_by: "2027-01-01" });
    await seedMovement(b.id, { materialId: crown, locationId: wh.id, binId: wh.binId, qty: 2, lotId, createdBy: adminCtx.userId });
    await seedMovement(b.id, { materialId: crown, locationId: wh.id, binId: wh.binId, qty: 20, createdBy: adminCtx.userId });

    await expect(close(5)).rejects.toThrow(/insufficient material stock for Half-lotted crown: 2.*available; 5 used plus loss/);
  });

  it("plans a counted material in whole units, the way a close draws it (#588)", async () => {
    const carrier = await material("Quarter carrier");
    const { runId } = await bomRun("PLANROUND", [{ materialId: carrier, qtyPerUnit: 0.25 }]);
    // Ten planned units at a quarter carrier each is 2.5; the close will draw 3.
    expect(sql(`select required from packaging_run_requirements where run_id = '${runId}' and material_id = '${carrier}'`)).toEqual(["3"]);
    expect(sql(`select required from material_requirements where material_id = '${carrier}'`)).toEqual(["3"]);
  });

  it("refuses to empty a tank a started run draws from, and the run still closes (#466)", async () => {
    // Emptying the tank would end the occupancy under the run, which could
    // then not be closed. The transfer that would
    // empty it is refused; a partial one is not.
    const { runId, occupancyId } = await startedRun("FV-KEEPS-RUN", 12, "2026-12-06");
    const brite = (await runCommand("upsert_vessel",
      { name: "BT-KEEPS-RUN", kind: "brite", capacityBbl: 60 }, owner)) as { id: string };
    await expect(runCommand("record_cellar_transfer",
      { fromOccupancyId: occupancyId, toVesselId: brite.id, volumeBbl: 12 }, ctx))
      .rejects.toThrow(/a started packaging run still draws from this tank; close or cancel the run before transferring the heel out/);
    const open = await admin.from("vessel_occupancies").select("ended_at").eq("id", occupancyId).single();
    expect(open.data?.ended_at).toBeNull();

    await runCommand("record_cellar_transfer",
      { fromOccupancyId: occupancyId, toVesselId: brite.id, volumeBbl: 2 }, ctx);
    await closeWithConfirmedMaterials({
      runId, bblDrawn: 5, outputs: [{ skuId: stout.skuId, qtyActual: 10 }],
      lotCode: "L-keeps-run", packagedOn: fixtureDate, locationId: wh.id, binId: wh.binId,
    }, ctx);

    // With the run closed, the heel goes out and the tank is freed.
    await runCommand("record_cellar_transfer",
      { fromOccupancyId: occupancyId, toVesselId: brite.id, volumeBbl: 5 }, ctx);
    const ended = await admin.from("vessel_occupancies").select("ended_at").eq("id", occupancyId).single();
    expect(ended.data?.ended_at).toBeTruthy();
  });

  it("explains an emptied tank instead of blaming the volume", async () => {
    // record_cellar_transfer now refuses to empty a tank under a started run
    // (#466), but an occupancy ended some other way (here a direct
    // write) must still get this message. The over-draw check would refuse any real draw anyway, but
    // it would talk about barrels; this says what actually happened and in
    // what order the two steps belong.
    const { runId, occupancyId } = await startedRun("FV-EMPTIED", 12, "2026-12-06");
    const { error: endError } = await admin.from("vessel_occupancies")
      // Late on the brew day (fixtureDate): a fixed date fell before the brew once the clock passed it.
      .update({ ended_at: `${fixtureDate}T23:00:00Z` }).eq("id", occupancyId);
    if (endError) throw endError;

    await expect(closeWithConfirmedMaterials({
      runId, bblDrawn: 0, outputs: [], lotCode: "L-emptied", packagedOn: fixtureDate,
      locationId: wh.id, binId: wh.binId,
    }, ctx)).rejects.toThrow(/the tank was emptied before this run closed; close runs before transferring the heel out/);
  });

  it("refuses the same package listed twice, leaving the run open and lotless", async () => {
    const { runId } = await startedRun("FV-DUPE", 20, "2026-12-07");
    await expect(closeWithConfirmedMaterials({
      runId, bblDrawn: 5,
      outputs: [{ skuId: stout.skuId, qtyActual: 100 }, { skuId: stout.skuId, qtyActual: 50 }],
      lotCode: "L-dupe", packagedOn: fixtureDate, locationId: wh.id, binId: wh.binId,
    }, ctx)).rejects.toThrow(/listed twice; give it one line with the total/);

    // The whole close is one transaction: nothing of it may survive the refusal.
    const run = (await admin.from("packaging_runs").select("closed_at, bbl_drawn").eq("id", runId).single()).data!;
    expect(run.closed_at).toBeNull();
    expect(run.bbl_drawn).toBeNull();
    expect((await admin.from("lots").select("id").eq("packaging_run_id", runId)).data).toEqual([]);
  });

  it("names a lot code that is already used rather than leaking the unique constraint", async () => {
    const first = await startedRun("FV-LOT-1", 20, "2026-12-08");
    await closeWithConfirmedMaterials({
      runId: first.runId, bblDrawn: 5, outputs: [{ skuId: stout.skuId, qtyActual: 10 }],
      lotCode: "L-taken", packagedOn: fixtureDate, locationId: wh.id, binId: wh.binId,
    }, ctx);

    const second = await startedRun("FV-LOT-2", 20, "2026-12-09");
    await expect(closeWithConfirmedMaterials({
      runId: second.runId, bblDrawn: 5, outputs: [{ skuId: stout.skuId, qtyActual: 10 }],
      lotCode: "L-taken", packagedOn: fixtureDate, locationId: wh.id, binId: wh.binId,
    }, ctx)).rejects.toThrow(/lot code "L-taken" is already used/);
  });
});

describe("list_repack_parents", () => {
  it("returns each composed SKU with the one child it breaks into, and nothing atomic", async () => {
    const warehouseCtx = await makeStaffCtx(b.id, "warehouse");
    const rows = (await runCommand("list_repack_parents", {}, warehouseCtx)) as {
      id: string; label: string; unit: string; bblPerUnit: number;
      child: { skuId: string; unit: string; quantity: number } | null;
    }[];
    expect(rows.map((r) => r.id)).toEqual([caseSkuId]);
    expect(rows[0]).toMatchObject({ label: "Repack IPA case", unit: "case of 6 4-packs" });
    expect(rows[0].bblPerUnit).toBeCloseTo(FOUR_PACK_BBL * PER_CASE, 6);
    expect(rows[0].child).toEqual({ skuId: fourPackSkuId, unit: "4-pack 16oz", quantity: PER_CASE });
  });
});

describe("record_repack", () => {
  it("breaks one case into six four-packs, volume-neutral, and returns the tray to stock", async () => {
    const warehouseCtx = await makeStaffCtx(b.id, "warehouse");
    await runCommand("record_repack", {
      locationId: repackLocationId, binId: repackBinId, parentSkuId: caseSkuId, parentQty: 1,
      childSkuId: fourPackSkuId, childQty: PER_CASE,
    }, warehouseCtx);

    const { data: moves, error } = await admin.from("inventory_movements")
      .select("sku_id, qty, bbl, type, ref").eq("brewery_id", b.id).eq("type", "repack");
    if (error) throw error;
    expect(moves).toHaveLength(2);
    const refs = new Set((moves as { ref: string }[]).map((m) => m.ref));
    expect(refs.size).toBe(1);
    expect([...refs][0]).toBeTruthy();

    const rows = moves as { sku_id: string; qty: number; bbl: number }[];
    const parent = rows.find((m) => m.sku_id === caseSkuId)!;
    const child = rows.find((m) => m.sku_id === fourPackSkuId)!;
    expect(Number(parent.qty)).toBe(-1);
    expect(Number(child.qty)).toBe(PER_CASE);
    expect(Math.abs(Number(parent.bbl) + Number(child.bbl))).toBeLessThan(0.000001);

    const { data: mats, error: me } = await admin.from("material_movements")
      .select("material_id, qty, type, location_id, bin_id").eq("brewery_id", b.id).eq("material_id", trayId);
    if (me) throw me;
    expect(mats).toEqual([
      { material_id: trayId, qty: 1, type: "return_to_stock", location_id: repackLocationId, bin_id: repackBinId },
    ]);
  });

  it("refuses unrepresentable repack quantities before writing stock, BOM or request history", async () => {
    const warehouseCtx = await makeStaffCtx(b.id, "warehouse");
    const material = await seedMaterial(b.id, { name: "precision carrier", category: "packaging", uom: "each" });
    await ins("format_bom", { brewery_id: b.id, format_id: caseFormatId, material_id: material, qty_per_unit: 1, on_break: "consumed" });
    await seedMovement(b.id, { materialId: material, locationId: repackLocationId, binId: repackBinId, qty: 10, createdBy: warehouseCtx.userId });
    const beforeStock = sql(`select id from inventory_movements where brewery_id='${b.id}' order by id`, true);
    const beforeMaterials = sql(`select id from material_movements where brewery_id='${b.id}' order by id`, true);
    for (const [parentQty, childQty] of [[1.0001, 6.0006], [0.0001, 0.0006], [1, 6.0001], [1, 10000000000], [10000000000, 60000000000], [0, 0], [-1, -6]]) {
      const requestId = crypto.randomUUID();
      const rejected = await warehouseCtx.db.rpc("record_repack", {
        p_brewery: b.id, p_location: repackLocationId, p_bin: repackBinId,
        p_parent_sku: caseSkuId, p_parent_qty: parentQty, p_child_sku: fourPackSkuId,
        p_child_qty: childQty, p_lot: null, p_request_id: requestId,
      });
      expect(rejected.error?.message).toMatch(/at most two decimal places|no greater than/i);
      await expect(runCommand("record_repack", {
        locationId: repackLocationId, binId: repackBinId, parentSkuId: caseSkuId,
        parentQty, childSkuId: fourPackSkuId, childQty,
      }, warehouseCtx)).rejects.toThrow(/two decimal places|no greater than|greater than/i);
      expect(sql(`select count(*) from private.command_requests where request_id='${requestId}'`, true)).toEqual(["0"]);
    }
    expect(sql(`select id from inventory_movements where brewery_id='${b.id}' order by id`, true)).toEqual(beforeStock);
    expect(sql(`select id from material_movements where brewery_id='${b.id}' order by id`, true)).toEqual(beforeMaterials);
    await admin.from("format_bom").delete().eq("format_id", caseFormatId).eq("material_id", material);
  });

  it("replays already completed repacks without applying new precision rules", async () => {
    const warehouseCtx = await makeStaffCtx(b.id, "warehouse");
    const requestId = crypto.randomUUID();
    const payload = {
      brewery: b.id, location: repackLocationId, bin: repackBinId, parent_sku: caseSkuId,
      parent_qty: 1.0001, child_sku: fourPackSkuId, child_qty: 6.0006, lot: null,
    };
    sql(`insert into private.command_requests(actor_id,brewery_id,request_id,command_name,payload_hash,result)
      values('${warehouseCtx.userId}','${b.id}','${requestId}','record_repack',
      extensions.digest('${JSON.stringify(payload)}'::jsonb::text,'sha256'),
      '{"ref":"${requestId}","parent_qty":1.0001,"child_qty":6.0006}'::jsonb)`);
    const input = { locationId: repackLocationId, binId: repackBinId, parentSkuId: caseSkuId,
      parentQty: 1.0001, childSkuId: fourPackSkuId, childQty: 6.0006 };
    const execution = { requestId, correlationId: requestId };
    expect(await runCommand("record_repack", input, warehouseCtx, execution))
      .toEqual({ ref: requestId, parentQty: 1.0001, childQty: 6.0006 });
    await expect(runCommand("record_repack", { ...input, parentQty: 1 }, warehouseCtx, execution))
      .rejects.toMatchObject({ code: "conflict" });
    expect(sql(`select id from inventory_movements where ref='${requestId}'`, true)).toEqual([]);
  });

  it("stores a fractional case and exact children with matching BOM quantities and replay", async () => {
    const warehouseCtx = await makeStaffCtx(b.id, "warehouse");
    const material = await seedMaterial(b.id, { name: "precision seal", category: "packaging", uom: "each" });
    await ins("format_bom", { brewery_id: b.id, format_id: caseFormatId, material_id: material, qty_per_unit: 1, on_break: "consumed" });
    await seedMovement(b.id, { materialId: material, locationId: repackLocationId, binId: repackBinId, qty: 1, createdBy: warehouseCtx.userId });
    const input = {
      locationId: repackLocationId, binId: repackBinId, parentSkuId: caseSkuId, parentQty: 0.1,
      childSkuId: fourPackSkuId, childQty: 0.6,
    };
    const requestId = crypto.randomUUID();
    const execution = { requestId, correlationId: requestId };
    const result = await runCommand("record_repack", input, warehouseCtx, execution) as { ref: string; parentQty: number; childQty: number };
    expect(result).toMatchObject({ parentQty: 0.1, childQty: 0.6 });
    expect(await runCommand("record_repack", input, warehouseCtx, execution)).toEqual(result);
    expect(sql(`select qty from inventory_movements where ref='${result.ref}' order by qty`, true)).toEqual(["-0.10", "0.60"]);
    expect(sql(`select qty from material_movements where material_id='${material}' and type='consumption'`, true)).toEqual(["-1.0000"]);
    expect(sql(`select qty from material_movements where material_id='${trayId}' and note='repack ${result.ref}'`, true)).toEqual([]);
    await admin.from("format_bom").delete().eq("format_id", caseFormatId).eq("material_id", material);
  });

  it("rounds counted packaging to whole units and refuses a draw the bin cannot cover (#588)", async () => {
    const warehouseCtx = await makeStaffCtx(b.id, "warehouse");
    const divider = await seedMaterial(b.id, { name: "half divider", category: "packaging", uom: "each" });
    const pad = await seedMaterial(b.id, { name: "half insert", category: "packaging", uom: "each" });
    await ins("format_bom", { brewery_id: b.id, format_id: caseFormatId, material_id: divider, qty_per_unit: 0.5, on_break: "consumed" });
    await ins("format_bom", { brewery_id: b.id, format_id: caseFormatId, material_id: pad, qty_per_unit: 0.5, on_break: "return_to_stock" });
    const userId = warehouseCtx.userId;
    await seedMovement(b.id, { materialId: divider, locationId: repackLocationId, binId: repackBinId, qty: 1, createdBy: userId });
    const repack = () => runCommand("record_repack", {
      locationId: repackLocationId, binId: repackBinId, parentSkuId: caseSkuId, parentQty: 3,
      childSkuId: fourPackSkuId, childQty: 3 * PER_CASE,
    }, warehouseCtx);

    // Three cases at half a divider each is 1.5: a whole two come off the shelf, and it holds one.
    await expect(repack()).rejects.toMatchObject({ code: "bad_request", status: 400 });
    await seedMovement(b.id, { materialId: divider, locationId: repackLocationId, binId: repackBinId, qty: 1, createdBy: userId });
    await repack();

    const moved = sql(`select material_id || ':' || trim_scale(qty) from material_movements where note like 'repack %' and material_id in ('${divider}', '${pad}') order by qty`);
    // Consumed rounds up, returned rounds down: neither books a part of a counted thing.
    expect(moved).toEqual([`${divider}:-2`, `${pad}:1`]);
    await admin.from("format_bom").delete().eq("format_id", caseFormatId).in("material_id", [divider, pad]);
  });

  it("consumes a BOM material marked consumed on break", async () => {
    const warehouseCtx = await makeStaffCtx(b.id, "warehouse");
    // Glue is destroyed when the case is opened; the tray is not. Same call,
    // opposite signs, so on_break is what decides the direction.
    const glueId = await insert("materials", {
      brewery_id: b.id, name: "case glue", category: "packaging", base_uom: "each", purchase_uom: "each",
    });
    const { error } = await admin.from("format_bom").insert({
      brewery_id: b.id, format_id: caseFormatId, material_id: glueId, qty_per_unit: 2, on_break: "consumed",
    });
    if (error) throw error;
    // A repack checks the shelf holds what it consumes (#588).
    await seedMovement(b.id, { materialId: glueId, locationId: repackLocationId, binId: repackBinId, qty: 2, createdBy: warehouseCtx.userId });

    await runCommand("record_repack", {
      locationId: repackLocationId, binId: repackBinId, parentSkuId: caseSkuId, parentQty: 1,
      childSkuId: fourPackSkuId, childQty: PER_CASE,
    }, warehouseCtx);

    const { data, error: me } = await admin.from("material_movements")
      .select("qty, type").eq("brewery_id", b.id).eq("material_id", glueId).eq("type", "consumption");
    if (me) throw me;
    expect(data).toEqual([{ qty: -2, type: "consumption" }]);
  });

  it("refuses, by name, a BOM material that is lot-tracked", async () => {
    const warehouseCtx = await makeStaffCtx(b.id, "warehouse");
    // enforce_material_lot demands a lot_id on a consumption/return_to_stock
    // row, and a repack has nowhere to name a lot; the impl must say so up
    // front instead of failing deep in the trigger with a bare uuid.
    const shrinkId = await insert("materials", {
      brewery_id: b.id, name: "shrink wrap", category: "packaging", base_uom: "each",
      purchase_uom: "each", lot_tracked: true,
    });
    const { error } = await admin.from("format_bom").insert({
      brewery_id: b.id, format_id: caseFormatId, material_id: shrinkId, qty_per_unit: 1, on_break: "consumed",
    });
    if (error) throw error;

    const repackRows = async () => (await admin.from("inventory_movements")
      .select("id", { count: "exact", head: true }).eq("brewery_id", b.id).eq("type", "repack")).count;
    const before = await repackRows();
    await expect(runCommand("record_repack", {
      locationId: repackLocationId, binId: repackBinId, parentSkuId: caseSkuId, parentQty: 1,
      childSkuId: fourPackSkuId, childQty: PER_CASE,
    }, warehouseCtx)).rejects.toThrow(/lot-tracked material "shrink wrap"/);

    // Nothing was written: the refusal comes before the FG rows.
    expect(await repackRows()).toBe(before);

    await admin.from("format_bom").delete().eq("format_id", caseFormatId).eq("material_id", shrinkId);
  });

  it("rejects a child quantity that is not parentQty × the component quantity", async () => {
    const warehouseCtx = await makeStaffCtx(b.id, "warehouse");
    await expect(runCommand("record_repack", {
      locationId: repackLocationId, binId: repackBinId, parentSkuId: caseSkuId, parentQty: 1,
      childSkuId: fourPackSkuId, childQty: 5,
    }, warehouseCtx)).rejects.toThrow(/volume-neutral|expected 6/i);
  });

  it("rejects a pair of SKUs whose formats are not one-level components", async () => {
    const warehouseCtx = await makeStaffCtx(b.id, "warehouse");
    await expect(runCommand("record_repack", {
      locationId: repackLocationId, binId: repackBinId, parentSkuId: caseSkuId, parentQty: 1,
      childSkuId: looseSkuId, childQty: PER_CASE,
    }, warehouseCtx)).rejects.toThrow(/not a component/i);
  });

  it("rejects a repack the bin does not have the stock for", async () => {
    const warehouseCtx = await makeStaffCtx(b.id, "warehouse");
    await expect(runCommand("record_repack", {
      locationId: repackLocationId, binId: repackBinId, parentSkuId: caseSkuId, parentQty: 999,
      childSkuId: fourPackSkuId, childQty: 999 * PER_CASE,
    }, warehouseCtx)).rejects.toThrow(/on hand/i);
  });

  it("breaks cases out of the chosen lot and keeps that lot on the four-packs (#613)", async () => {
    const warehouseCtx = await makeStaffCtx(b.id, "warehouse");
    const adminCtx = await makeStaffCtx(b.id, "admin");
    const brand = await insert("brands", { brewery_id: b.id, name: "Lot IPA" });
    const packFormat = await insert("formats", { brewery_id: b.id, name: "Lot 4-pack", basis: "packaged", package_type: "can", bbl_per_unit: FOUR_PACK_BBL });
    const caseFormat = await insert("formats", { brewery_id: b.id, name: "Lot case", basis: "packaged", package_type: "can" });
    await ins("format_components", { brewery_id: b.id, parent_format_id: caseFormat, child_format_id: packFormat, qty: PER_CASE });
    const caseSku = await insert("skus", { brewery_id: b.id, brand_id: brand, format_id: caseFormat, name: "Lot IPA case" });
    const packSku = await insert("skus", { brewery_id: b.id, brand_id: brand, format_id: packFormat, name: "Lot IPA 4-pack" });
    const wh = await seedLocation(b.id, { name: "Lot repack WH" });

    // Package 10 cases into lot AUDIT-LOT at that bin.
    const { occupancyId } = await brewInto("FV-LOT", brand, 10, "2026-11-20");
    const run = (await runCommand("schedule_packaging_run", {
      brandId: brand, plannedOn: "2026-12-20", occupancyId, outputs: [{ skuId: caseSku, qtyPlanned: 10 }],
    }, ctx)) as { id: string };
    await runCommand("update_packaging_run", { runId: run.id, startedAt: "2026-12-20T14:00:00Z" }, ctx);
    await closeWithConfirmedMaterials({
      runId: run.id, bblDrawn: 4, outputs: [{ skuId: caseSku, qtyActual: 10 }],
      lotCode: "AUDIT-LOT", packagedOn: fixtureDate, locationId: wh.id, binId: wh.binId,
    }, ctx);
    const [lotId] = sql(`select id from lots where brewery_id = '${b.id}' and code = 'AUDIT-LOT'`);

    const repack = (qty: number, lot?: string) => runCommand("record_repack", {
      locationId: wh.id, binId: wh.binId, parentSkuId: caseSku, parentQty: qty,
      childSkuId: packSku, childQty: qty * PER_CASE, ...(lot ? { lotId: lot } : {}),
    }, warehouseCtx);

    // The bin holds only lotted cases, so a repack must say which lot.
    await expect(repack(1)).rejects.toMatchObject({ code: "bad_request", status: 400 });
    // The lot holds 10; 11 is refused.
    await expect(repack(11, lotId)).rejects.toMatchObject({ code: "bad_request", status: 400 });

    await repack(1, lotId);
    const lotBalance = (sku: string) => sql(`select trim_scale(qty) from lot_on_hand where lot_id = '${lotId}' and sku_id = '${sku}'`);
    expect(lotBalance(caseSku)).toEqual(["9"]);
    expect(lotBalance(packSku)).toEqual([String(PER_CASE)]);

    // The ship picker offers what the bin holds of the lot, no more.
    const stock = (await runCommand("get_bin_move_stock", { locationId: wh.id }, warehouseCtx)) as BinMoveStock[];
    expect(stock.filter((s) => s.kind === "sku").map((s) => [s.stock_id, s.lot_id, Number(s.qty)]).sort())
      .toEqual([[caseSku, lotId, 9], [packSku, lotId, PER_CASE]].sort());

    // Recall trace from the lot reaches the four-packs.
    const trace = (await runCommand("trace_lot", { lotId }, adminCtx)) as { balances: { sku_id: string; qty: number }[] };
    expect(trace.balances.find((x) => x.sku_id === packSku)?.qty).toBe(PER_CASE);
  });

  it("waits for a concurrent reversal before reading stock, then rolls back the losing repack", async () => {
    const brewery = await makeBrewery();
    const warehouse = await makeStaffCtx(brewery.id, "warehouse");
    const location = await seedLocation(brewery.id, { name: "Concurrent repack" });
    const brand = await insert("brands", { brewery_id: brewery.id, name: `Concurrent ${crypto.randomUUID()}` });
    const childFormat = await insert("formats", { brewery_id: brewery.id, name: `Child ${crypto.randomUUID()}`, basis: "packaged", package_type: "can", bbl_per_unit: .01 });
    const parentFormat = await insert("formats", { brewery_id: brewery.id, name: `Parent ${crypto.randomUUID()}`, basis: "packaged", package_type: "can" });
    await ins("format_components", { brewery_id: brewery.id, parent_format_id: parentFormat, child_format_id: childFormat, qty: 5 });
    const material = await seedMaterial(brewery.id, { name: "Concurrent tray", category: "packaging", uom: "each" });
    await ins("format_bom", { brewery_id: brewery.id, format_id: parentFormat, material_id: material, qty_per_unit: 1, on_break: "return_to_stock" });
    const parentSku = await insert("skus", { brewery_id: brewery.id, brand_id: brand, format_id: parentFormat, name: "Concurrent parent" });
    const childSku = await insert("skus", { brewery_id: brewery.id, brand_id: brand, format_id: childFormat, name: "Concurrent child" });
    const original = await runCommand("record_movement", { skuId: parentSku, locationId: location.id, binId: location.binId, qty: 1, type: "adjustment" }, warehouse) as { id: string };
    const winnerRequest = crypto.randomUUID(), loserRequest = crypto.randomUUID();
    const a = new Client({ connectionString: DB }), b = new Client({ connectionString: DB });
    let pending: Promise<unknown> | undefined;
    try {
      await Promise.all([a.connect(), b.connect()]);
      await a.query("begin");
      await a.query("select private.lock_ledger($1, 'inventory_movements')", [brewery.id]);
      await b.query("select set_config('request.jwt.claim.sub',$1,false)", [warehouse.userId]);
      await b.query("set role authenticated");
      const pid = (await b.query("select pg_backend_pid() pid")).rows[0].pid;
      pending = b.query("select public.record_repack($1,$2,$3,$4,1,$5,5,$6) result",
        [brewery.id, location.id, location.binId, parentSku, childSku, loserRequest]);
      pending.catch(() => {});
      await expect.poll(async () => (await a.query(
        "select wait_event_type from pg_stat_activity where pid=$1 and query like 'select public.record_repack%'", [pid]
      )).rows[0]?.wait_event_type).toBe("Lock");
      await a.query("select set_config('request.jwt.claim.sub',$1,true)", [warehouse.userId]);
      await a.query("set local role authenticated");
      const winner = await a.query("select public.reverse_inventory_movement($1,$2,'Concurrent correction',$3) result",
        [brewery.id, original.id, winnerRequest]);
      await a.query("commit");
      await expect(pending).rejects.toMatchObject({ code: "P0001" });
      const replay = await warehouse.db.rpc("reverse_inventory_movement", {
        p_brewery: brewery.id, p_movement: original.id, p_note: "Concurrent correction", p_request_id: winnerRequest,
      });
      expect(replay.error).toBeNull();
      expect(replay.data).toEqual(winner.rows[0].result);
      expect(sql(`select (coalesce(sum(qty),0)=0)::text from inventory_movements where brewery_id='${brewery.id}' and sku_id='${parentSku}' and bin_id='${location.binId}'`)).toEqual(["true"]);
      expect(sql(`select count(*) from inventory_movements where brewery_id='${brewery.id}' and type='repack'`)).toEqual(["0"]);
      expect(sql(`select count(*) from material_movements where brewery_id='${brewery.id}' and note like 'repack %'`)).toEqual(["0"]);
      expect(sql(`select count(*) from private.command_requests where request_id='${loserRequest}'`)).toEqual(["0"]);
    } finally {
      await a.query("rollback").catch(() => {});
      if (pending) await pending.catch(() => {});
      await Promise.allSettled([a.end(), b.end()]);
    }
  });
});

// Tenancy and roles for packaging, mirroring the vessels/batches block in
// tests/production.test.ts. Every id these RPCs take is matched against
// p_brewery, so another brewery's tank or SKU reads as missing (or fails the
// composite FK) rather than being packaged into this brewery's ledger.
describe("packaging refuses other tenants and other roles", () => {
  let other: { id: string };
  let otherCtx: Awaited<ReturnType<typeof makeStaffCtx>>;
  let otherOccupancyId: string;
  let otherSkuId: string;
  let otherBrandId: string;

  const runCount = async () => {
    const { count, error } = await admin.from("packaging_runs")
      .select("id", { count: "exact", head: true }).eq("brewery_id", b.id);
    if (error) throw error;
    return count ?? 0;
  };
  const repackCount = async () => {
    const { count, error } = await admin.from("inventory_movements")
      .select("id", { count: "exact", head: true }).eq("brewery_id", b.id).eq("type", "repack");
    if (error) throw error;
    return count ?? 0;
  };

  beforeAll(async () => {
    other = await makeBrewery();
    otherCtx = await makeStaffCtx(other.id, "brewer");
    const otherOwner = await makeStaffCtx(other.id, "admin");
    const cat = await seedCatalog(other.id, { product: "Their IPA", sku: "Their IPA case" });
    otherBrandId = cat.brandId;
    otherSkuId = cat.skuId;

    const vessel = (await runCommand("upsert_vessel",
      { name: "Their FV", kind: "fermenter", capacityBbl: 40 }, otherOwner)) as { id: string };
    const batch = (await runCommand("schedule_batch",
      { intendedBrandId: otherBrandId, plannedOn: "2026-11-02", plannedBbl: 20 }, otherCtx)) as { id: string };
    otherOccupancyId = ((await runCommand("record_brew_day",
      { actuals: [], confirmEmpty: true, batchId: batch.id, vesselId: vessel.id, initialBbl: 20, brewedOn: "2026-11-02" }, otherCtx)) as {
        occupancy: { id: string };
      }).occupancy.id;
  });

  it("refuses another brewery's tank and another brewery's SKU when scheduling", async () => {
    const before = await runCount();

    await expect(runCommand("schedule_packaging_run", {
      brandId: stout.brandId, plannedOn: "2026-11-03", occupancyId: otherOccupancyId,
      outputs: [{ skuId: stout.skuId, qtyPlanned: 10 }],
    }, ctx)).rejects.toThrow();

    await expect(runCommand("schedule_packaging_run", {
      brandId: stout.brandId, plannedOn: "2026-11-03",
      outputs: [{ skuId: otherSkuId, qtyPlanned: 10 }],
    }, ctx)).rejects.toThrow();

    await expect(runCommand("schedule_packaging_run", {
      brandId: otherBrandId, plannedOn: "2026-11-03",
      outputs: [{ skuId: stout.skuId, qtyPlanned: 10 }],
    }, ctx)).rejects.toThrow();

    // Nothing was written: each call rolled back whole.
    expect(await runCount()).toBe(before);
  });

  it("refuses another brewery's tank and SKU when revising a run", async () => {
    const run = (await runCommand("schedule_packaging_run", {
      brandId: stout.brandId, plannedOn: "2026-11-04",
      outputs: [{ skuId: stout.skuId, qtyPlanned: 12 }],
    }, ctx)) as { id: string };

    await expect(runCommand("update_packaging_run",
      { runId: run.id, occupancyId: otherOccupancyId }, ctx)).rejects.toThrow();
    await expect(runCommand("update_packaging_run",
      { runId: run.id, outputs: [{ skuId: otherSkuId, qtyPlanned: 3 }] }, ctx)).rejects.toThrow();

    // The run kept its own plan and never picked up the foreign tank.
    const { data, error } = await admin.from("packaging_runs")
      .select("occupancy_id, packaging_run_outputs(sku_id, qty_planned)").eq("id", run.id).single();
    if (error) throw error;
    expect(data.occupancy_id).toBeNull();
    expect(data.packaging_run_outputs).toEqual([{ sku_id: stout.skuId, qty_planned: 12 }]);

    // The other brewery cannot reach into this run either.
    await expect(runCommand("update_packaging_run",
      { runId: run.id, outputs: [{ skuId: otherSkuId, qtyPlanned: 1 }] }, otherCtx)).rejects.toThrow();
  });

  it("refuses another brewery's SKU in a repack", async () => {
    const warehouseCtx = await makeStaffCtx(b.id, "warehouse");
    const before = await repackCount();

    await expect(runCommand("record_repack", {
      locationId: repackLocationId, binId: repackBinId, parentSkuId: caseSkuId, parentQty: 1,
      childSkuId: otherSkuId, childQty: PER_CASE,
    }, warehouseCtx)).rejects.toThrow(/sku not found|not a component|brand/i);

    await expect(runCommand("record_repack", {
      locationId: repackLocationId, binId: repackBinId, parentSkuId: otherSkuId, parentQty: 1,
      childSkuId: fourPackSkuId, childQty: PER_CASE,
    }, warehouseCtx)).rejects.toThrow(/sku not found|not a component|brand/i);

    expect(await repackCount()).toBe(before);
  });

  it("refuses sales, which packages nothing", async () => {
    const sales = await makeStaffCtx(b.id, "sales");
    await expect(runCommand("schedule_packaging_run", {
      brandId: stout.brandId, plannedOn: "2026-11-05", outputs: [{ skuId: stout.skuId, qtyPlanned: 5 }],
    }, sales)).rejects.toThrow(/permission denied/);
    await expect(closeWithConfirmedMaterials({
      runId: crypto.randomUUID(), bblDrawn: 1, outputs: [], lotCode: "L-SALES",
      packagedOn: fixtureDate, locationId: repackLocationId, binId: repackBinId,
    }, sales)).rejects.toThrow(/permission denied/);
    await expect(runCommand("record_repack", {
      locationId: repackLocationId, binId: repackBinId, parentSkuId: caseSkuId, parentQty: 1,
      childSkuId: fourPackSkuId, childQty: PER_CASE,
    }, sales)).rejects.toThrow(/permission denied/);
  });

  // A brewer is not a warehouse hand: repack is a stock-shape change, and the
  // rail hides it from brewers (commit e199de0), so the command must too.
  it("refuses a brewer on repack", async () => {
    await expect(runCommand("record_repack", {
      locationId: repackLocationId, binId: repackBinId, parentSkuId: caseSkuId, parentQty: 1,
      childSkuId: fourPackSkuId, childQty: PER_CASE,
    }, ctx)).rejects.toThrow(/permission denied/);
  });
});

// Each case owns its tenant so a filing cannot gate another case's close.
describe("Packaged on dates the stock (#821)", () => {
  async function setup() {
    const brewery = await makeBrewery();
    const owner = await makeStaffCtx(brewery.id, "admin");
    const location = await seedLocation(brewery.id);
    const catalog = await seedCatalog(brewery.id, { bblPerUnit: 0.5 });
    const [today, tomorrow, previousStart, previousEnd, currentStart, currentEnd] = sql(`select concat_ws('|',
      (now() at time zone timezone)::date, (now() at time zone timezone)::date + 1,
      (date_trunc('month', now() at time zone timezone) - interval '1 month')::date,
      (date_trunc('month', now() at time zone timezone) - interval '1 day')::date,
      date_trunc('month', now() at time zone timezone)::date,
      (date_trunc('month', now() at time zone timezone) + interval '1 month - 1 day')::date)
      from breweries where id='${brewery.id}'`, true)[0].split("|");
    const vessel = await runCommand("upsert_vessel", { name: "Effective date FV", kind: "fermenter", capacityBbl: 10 }, owner) as { id: string };
    const batch = await runCommand("schedule_batch", { plannedOn: previousStart, plannedBbl: 10, intendedBrandId: catalog.brandId }, owner) as { id: string };
    const brewed = await runCommand("record_brew_day", { actuals: [], confirmEmpty: true, batchId: batch.id, vesselId: vessel.id, initialBbl: 10, brewedOn: previousStart }, owner) as { occupancy: { id: string } };
    const run = await runCommand("schedule_packaging_run", { brandId: catalog.brandId, plannedOn: previousStart, occupancyId: brewed.occupancy.id, outputs: [{ skuId: catalog.skuId, qtyPlanned: 4 }] }, owner) as { id: string };
    await runCommand("update_packaging_run", { runId: run.id, startedAt: `${previousStart}T12:00:00Z` }, owner);
    const plan = await runCommand("get_packaging_close_plan", { runId: run.id }, owner) as { revision: string };
    const input = { runId: run.id, bblDrawn: 2, outputs: [{ skuId: catalog.skuId, qtyActual: 4 }],
      lotCode: "EFFECTIVE", packagedOn: previousStart, locationId: location.id, binId: location.binId, actuals: [], planRevision: plan.revision };
    return { brewery, owner, run, input, today, tomorrow, previousStart, previousEnd, currentStart, currentEnd, occupancyId: brewed.occupancy.id };
  }

  function expectNoClose(f: Awaited<ReturnType<typeof setup>>, requestId: string) {
    expect(sql(`select (closed_at is null and bbl_drawn is null)::text from packaging_runs where id='${f.run.id}';
      select count(*) from lots where packaging_run_id='${f.run.id}';
      select count(*) from inventory_movements where ref='${f.run.id}';
      select count(*) from packaging_material_records where run_id='${f.run.id}';
      select count(*) from packaging_run_consumptions where run_id='${f.run.id}';
      select count(*) from material_movements where brewery_id='${f.brewery.id}';
      select count(*) from packaging_run_outputs where run_id='${f.run.id}' and (qty_actual is not null or movement_id is not null);
      select count(*) from private.command_requests where request_id='${requestId}';
      select bbl from occupancy_volumes where occupancy_id='${f.occupancyId}'`, true))
      .toEqual(["true", "0", "0", "0", "0", "0", "0", "0", "10.000"]);
  }

  it("dates each production_in by Packaged on, not by when the run closed", async () => {
    const f = await setup();
    await runCommand("close_packaging_run", f.input, f.owner);
    expect(sql(`select concat_ws('|', m.occurred_on, (m.created_at at time zone b.timezone)::date)
      from inventory_movements m join breweries b on b.id=m.brewery_id
      where m.ref='${f.run.id}' and m.type='production_in'`, true)).toEqual([`${f.previousStart}|${f.today}`]);
  });

  it("the report counts the packaged volume in the Packaged-on month", async () => {
    const f = await setup();
    await runCommand("close_packaging_run", f.input, f.owner);
    const previous = await runCommand("generate_compliance_report", { jurisdiction: "TTB", periodStart: f.previousStart, periodEnd: f.previousEnd }, f.owner) as Report;
    const current = await runCommand("generate_compliance_report", { jurisdiction: "TTB", periodStart: f.currentStart, periodEnd: f.currentEnd }, f.owner) as Report;
    expect(previous.figures.packaged).toBe(2);
    expect(current.figures.packaged).toBe(0);
    for (const line of previous.figures.lines) expect(current.figures.lines.find(next => next.class === line.class)?.begin).toBe(line.end);
  });

  it("refuses Packaged on after today", async () => {
    const f = await setup();
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    await expect(runCommand("close_packaging_run", { ...f.input, packagedOn: f.tomorrow }, f.owner, execution)).rejects.toThrow(/after today/);
    expectNoClose(f, execution.requestId);
  });

  it("refuses Packaged on inside a filed report period", async () => {
    const f = await setup();
    const filed = await runCommand("file_compliance_report", { jurisdiction: "TTB", periodStart: f.previousStart, periodEnd: f.previousEnd }, f.owner) as { id: string };
    const before = sql(`select figures::text from report_filings where id='${filed.id}'`, true);
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    await expect(runCommand("close_packaging_run", f.input, f.owner, execution)).rejects.toThrow(/filed report period/);
    expectNoClose(f, execution.requestId);
    expect(sql(`select figures::text from report_filings where id='${filed.id}'`, true)).toEqual(before);
  });

  it("refuses Packaged on inside a filed state-jurisdiction period", async () => {
    const f = await setup();
    await runCommand("file_compliance_report", { jurisdiction: "US-PA", periodStart: f.previousStart, periodEnd: f.previousEnd }, f.owner);
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    await expect(runCommand("close_packaging_run", f.input, f.owner, execution)).rejects.toThrow(/filed report period/);
    expectNoClose(f, execution.requestId);
  });

  it("refuses Packaged on the last day of a filed period and accepts the next day", async () => {
    const f = await setup();
    await runCommand("file_compliance_report", { jurisdiction: "TTB", periodStart: f.previousStart, periodEnd: f.previousEnd }, f.owner);
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    await expect(runCommand("close_packaging_run", { ...f.input, packagedOn: f.previousEnd }, f.owner, execution)).rejects.toThrow(/filed report period/);
    expectNoClose(f, execution.requestId);
    await runCommand("close_packaging_run", { ...f.input, packagedOn: f.currentStart }, f.owner);
    expect(sql(`select occurred_on from inventory_movements where ref='${f.run.id}'`, true)).toEqual([f.currentStart]);
  });

  it("accepts Packaged on today in the brewery's timezone, even when UTC is on another day", async () => {
    const f = await setup();
    // Pick whichever far-offset zone is on a different calendar day than UTC right now.
    const [zone] = sql(`select case when (now() at time zone 'Pacific/Kiritimati')::date <> (now() at time zone 'UTC')::date
      then 'Pacific/Kiritimati' else 'Pacific/Pago_Pago' end`, true);
    sql(`update breweries set timezone='${zone}' where id='${f.brewery.id}'`);
    const [localToday, localTomorrow] = sql(`select concat_ws('|', (now() at time zone '${zone}')::date,
      (now() at time zone '${zone}')::date + 1)`, true)[0].split("|");
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    await expect(runCommand("close_packaging_run", { ...f.input, packagedOn: localTomorrow }, f.owner, execution)).rejects.toThrow(/after today/);
    expectNoClose(f, execution.requestId);
    await runCommand("close_packaging_run", { ...f.input, packagedOn: localToday }, f.owner);
    expect(sql(`select occurred_on from inventory_movements where ref='${f.run.id}'`, true)).toEqual([localToday]);
  });

  it("an exact retry replays the original close", async () => {
    const f = await setup();
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const closed = await runCommand("close_packaging_run", f.input, f.owner, execution);
    expect(await runCommand("close_packaging_run", f.input, f.owner, execution)).toEqual(closed);
    expect(sql(`select count(*) from lots where packaging_run_id='${f.run.id}'`, true)).toEqual(["1"]);
    expect(sql(`select count(*) from inventory_movements where ref='${f.run.id}'`, true)).toEqual(["1"]);
  });
});

// The Labels list on the Packaging page owns a brand's label need, so a run's
// shortages leave the label out; otherwise every can run would read "Label
// short" and "Resolve" until its label order is sent.
describe("list_packaging_runs shortages and labels", () => {
  it("leaves the brand's label out of a run's shortages and keeps every other material", async () => {
    const f = await labelFixture();
    const brand = await seedCatalog(f.brewery.id, { product: "Lantern", sku: "Lantern keg", packageType: "keg", bblPerUnit: 0.5 });
    const labelled = await labelledCases(f, brand.brandId, 10, shiftDays(sql("select current_date", true)[0], 10));
    const lid = await seedMaterial(f.brewery.id, { name: "Lantern lid", category: "packaging", uom: "each" });
    await runCommand("replace_format_bom", { formatId: labelled.caseFormatId, lines: [{ materialId: lid, qtyPerUnit: 1 }] }, f.owner);
    for (const reader of [f.owner, await makeStaffCtx(f.brewery.id, "brewer")]) {
      const runs = await runCommand("list_packaging_runs", {}, reader) as { id: string; shortages: { name: string; short: number; unit: string }[] }[];
      expect(runs.find(run => run.id === labelled.run.id)?.shortages).toEqual([{ name: "Lantern lid", short: 10, unit: "each" }]);
    }
  });

  it("gives each run what earlier runs leave, so two runs never count the same lids", async () => {
    const brewery = await makeBrewery();
    const staff = await makeStaffCtx(brewery.id, "admin");
    const beer = await seedCatalog(brewery.id, { product: "Shared lids", sku: "Shared lids case" });
    const shelf = await seedLocation(brewery.id);
    const lids = await seedMaterial(brewery.id, { name: "Shared lid", category: "packaging", uom: "each" });
    await runCommand("replace_format_bom", { formatId: beer.formatId, lines: [{ materialId: lids, qtyPerUnit: 1 }] }, staff);
    const plan = async (plannedOn: string) => (await runCommand("schedule_packaging_run",
      { brandId: beer.brandId, plannedOn, outputs: [{ skuId: beer.skuId, qtyPlanned: 8 }] }, staff) as { id: string }).id;
    const [first, second] = [await plan("2027-01-04"), await plan("2027-01-05")];
    const short = async () => {
      const runs = await runCommand("list_packaging_runs", {}, staff) as { id: string; shortages: { short: number }[] }[];
      return Object.fromEntries(runs.map(run => [run.id, run.shortages.map(material => material.short)]));
    };
    expect(await short()).toEqual({ [first]: [8], [second]: [8] });
    await seedMovement(brewery.id, { materialId: lids, locationId: shelf.id, binId: shelf.binId, qty: 10, createdBy: staff.userId });
    expect(await short()).toEqual({ [first]: [], [second]: [6] });
    await runCommand("reschedule_packaging_run", { runId: second, plannedOn: "2027-01-03" }, staff);
    expect(await short()).toEqual({ [first]: [6], [second]: [] });
    await runCommand("cancel_packaging_run", { runId: second }, staff);
    expect(await short()).toEqual({ [first]: [] });
  });
});
