// tests/batch-addition.test.ts — record_batch_addition (issue #278, Cellar
// addition): one batch_additions row plus its consumption movement for each bin
// it takes from, against an open occupancy; the fullest bin of that material (and
// lot) gives first; lot required when the material is lot-tracked; idempotent by request;
// serialized with the other material writers so a bin never drains twice.
// list_batch_additions (#2471) reads those rows back for the batch and tank pages.
import { beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { admin, DB, ins, makeBrewery, makeStaffCtx, seedLocation, seedMaterial, seedMovement, sql } from "./helpers";
import { runCommand } from "@/lib/commands/registry";
import "@/lib/commands/all";

let breweryId: string;
let ctx: Awaited<ReturnType<typeof makeStaffCtx>>;
let owner: Awaited<ReturnType<typeof makeStaffCtx>>;
let loc: Awaited<ReturnType<typeof seedLocation>>;
let occupancyId: string;
let citra: string;
let lotId: string;
let salt: string;

beforeAll(async () => {
  breweryId = (await makeBrewery()).id;
  ctx = await makeStaffCtx(breweryId, "brewer");
  owner = await makeStaffCtx(breweryId, "admin");
  loc = await seedLocation(breweryId);
  const vessel = (await runCommand("upsert_vessel", { name: "FV1", kind: "fermenter", capacityBbl: 30 }, owner)) as { id: string };
  const batch = (await runCommand("schedule_batch", { plannedOn: "2026-09-01", plannedBbl: 20 }, ctx)) as { id: string };
  const day = (await runCommand("record_brew_day", { actuals: [], confirmEmpty: true, batchId: batch.id, vesselId: vessel.id, initialBbl: 20, brewedOn: "2026-09-01" }, ctx)) as { occupancy: { id: string } };
  occupancyId = day.occupancy.id;
  citra = await seedMaterial(breweryId, { name: "Citra", category: "hop", lotTracked: true });
  const { data: lot, error } = await admin.from("material_lots").insert({ brewery_id: breweryId, material_id: citra, lot_code: "L-0790" }).select("id").single();
  if (error) throw error;
  lotId = lot.id;
  await seedMovement(breweryId, { materialId: citra, locationId: loc.id, binId: loc.binId, qty: 40, createdBy: ctx.userId, type: "receipt", lotId });
  salt = await seedMaterial(breweryId, { name: "Gypsum", category: "other" });
  await seedMovement(breweryId, { materialId: salt, locationId: loc.id, binId: loc.binId, qty: 5, createdBy: ctx.userId });
});

describe("record_batch_addition", () => {
  it("writes the addition row and a negative consumption movement carrying the lot", async () => {
    const row = (await runCommand("record_batch_addition", { occupancyId, materialId: citra, lotId, stage: "dry_hop", qty: 18 }, ctx)) as { id: string; occupancy_id: string; stage: string; movement_id: string };
    expect(row).toMatchObject({ occupancy_id: occupancyId, stage: "dry_hop" });
    const { data: mv } = await admin.from("material_movements").select("material_id, lot_id, qty, type, bin_id").eq("id", row.movement_id).single();
    expect(mv).toMatchObject({ material_id: citra, lot_id: lotId, qty: -18, type: "consumption", bin_id: loc.binId });
  });

  it("requires a lot for a lot-tracked material and refuses more than is on hand", async () => {
    await expect(runCommand("record_batch_addition", { occupancyId, materialId: citra, stage: "dry_hop", qty: 1 }, ctx)).rejects.toThrow(/lot/i);
    await expect(runCommand("record_batch_addition", { occupancyId, materialId: salt, stage: "other", qty: 50 }, ctx)).rejects.toThrow(/on hand/i);
  });

  it.each(["mash", "boil", "whirlpool", "packaging"])("refuses the %s stage, which the Cellar sheet does not offer", async stage => {
    await expect(runCommand("record_batch_addition", { occupancyId, materialId: salt, stage, qty: 1 }, ctx)).rejects.toMatchObject({ status: 400, code: "invalid_input" });
  });

  it("replays the same request instead of consuming twice", async () => {
    const requestId = crypto.randomUUID();
    const a = await runCommand("record_batch_addition", { occupancyId, materialId: salt, stage: "other", qty: 1 }, ctx, { requestId, correlationId: requestId });
    const b = await runCommand("record_batch_addition", { occupancyId, materialId: salt, stage: "other", qty: 1 }, ctx, { requestId, correlationId: requestId });
    expect(b).toEqual(a);
  });

  it("lists lots with on hand for the sheet's lot picker", async () => {
    const lots = (await runCommand("list_material_lots", { materialId: citra }, ctx)) as { lot_id: string; lot_code: string; qty: number }[];
    expect(lots).toEqual([{ material_id: citra, lot_id: lotId, lot_code: "L-0790", crop_year: null, qty: 22, received_on: null }]);
    const all = (await runCommand("list_material_lots", {}, ctx)) as { lot_id: string }[];
    expect(all.map((l) => l.lot_id)).toEqual([lotId]);
  });

  it("takes what the fullest bin cannot give from the next bin, one row per bin (#2809)", async () => {
    const hop = await seedMaterial(breweryId, { name: "Two-bin hop", category: "hop", lotTracked: true });
    const lot = await ins("material_lots", { brewery_id: breweryId, material_id: hop, lot_code: "M-2809" });
    const dry = await seedLocation(breweryId, { name: "Dry storage" });
    await seedMovement(breweryId, { materialId: hop, locationId: loc.id, binId: loc.binId, qty: 20, createdBy: ctx.userId, type: "receipt", lotId: lot.id });
    await seedMovement(breweryId, { materialId: hop, locationId: dry.id, binId: dry.binId, qty: 30, createdBy: ctx.userId, type: "receipt", lotId: lot.id });
    const add = (qty: number, requestId = crypto.randomUUID()) =>
      runCommand("record_batch_addition", { occupancyId, materialId: hop, lotId: lot.id, stage: "dry_hop", qty }, ctx, { requestId, correlationId: requestId }) as Promise<{ id: string; movement_id: string }>;
    const used = async () => (await admin.from("batch_additions").select("id, material_movements!inner(bin_id, qty, material_id)").eq("material_movements.material_id", hop).throwOnError()).data!
      .map(row => ({ id: row.id, bin: row.material_movements.bin_id, qty: row.material_movements.qty })).sort((a, b) => a.qty - b.qty);
    const onHand = () => sql(`select bin_id || ' ' || trim_scale(qty) from material_lot_bin_on_hand where lot_id = '${lot.id}' and qty <> 0`, true);

    await expect(add(51)).rejects.toThrow("only 50 lb of Two-bin hop on hand");
    expect(await used()).toEqual([]);

    const requestId = crypto.randomUUID();
    const first = await add(40, requestId);
    const rows = [{ id: first.id, bin: dry.binId, qty: -30 }, { id: expect.any(String), bin: loc.binId, qty: -10 }];
    expect(await used()).toEqual(rows);
    expect(onHand()).toEqual([`${loc.binId} 10`]);
    expect(await add(40, requestId)).toEqual(first);
    expect(await used()).toEqual(rows);

    // Ten are left in one bin: one row, as before.
    await add(4);
    expect(await used()).toHaveLength(3);
  });

  it("dates the addition on the day given, and refuses a future day or one before the tank held the beer", async () => {
    const row = (await runCommand("record_batch_addition", { occupancyId, materialId: salt, stage: "other", qty: 1, addedOn: "2026-09-10" }, ctx)) as { at: string; movement_id: string };
    // The end of that brewery-local day, whatever the brewery's time zone.
    expect(Math.abs(Date.parse(row.at) - Date.parse("2026-09-10T12:00:00Z"))).toBeLessThan(36 * 3600 * 1000);
    // The stock ledger is append-only: the consumption is stamped when it was recorded.
    const { data: mv } = await admin.from("material_movements").select("created_at").eq("id", row.movement_id).single();
    expect(Date.now() - Date.parse(mv!.created_at)).toBeLessThan(5 * 60 * 1000);
    await expect(runCommand("record_batch_addition", { occupancyId, materialId: salt, stage: "other", qty: 1, addedOn: "2999-01-01" }, ctx)).rejects.toThrow(/future/i);
    await expect(runCommand("record_batch_addition", { occupancyId, materialId: salt, stage: "other", qty: 1, addedOn: "2026-08-01" }, ctx)).rejects.toThrow(/before/i);
  });

  it("refuses an earlier day inside a filed report's period", async () => {
    const filing = (await admin.from("report_filings").insert({ brewery_id: breweryId, jurisdiction: "TTB", period_start: "2026-09-01",
      period_end: "2026-09-30", figures: {}, filed_at: "2026-10-01T12:00:00Z", filed_by: owner.userId }).select("id").single().throwOnError()).data!;
    try {
      await expect(runCommand("record_batch_addition", { occupancyId, materialId: salt, stage: "other", qty: 1, addedOn: "2026-09-10" }, ctx))
        .rejects.toThrow("a report is filed for a period ending on or after 2026-09-10");
    } finally {
      await admin.from("report_filings").delete().eq("id", filing.id).throwOnError();
    }
  });

  it("refuses a day on or before the day beer last left the tank", async () => {
    const [from, to] = await Promise.all(["FV-left", "BT-left"].map((name) => runCommand("upsert_vessel", { name, kind: "fermenter", capacityBbl: 30 }, owner))) as { id: string }[];
    const batch = (await runCommand("schedule_batch", { plannedOn: "2026-09-01", plannedBbl: 20 }, ctx)) as { id: string };
    const day = (await runCommand("record_brew_day", { actuals: [], confirmEmpty: true, batchId: batch.id, vesselId: from.id, initialBbl: 20, brewedOn: "2026-09-01" }, ctx)) as { occupancy: { id: string } };
    await runCommand("record_cellar_transfer", { fromOccupancyId: day.occupancy.id, toVesselId: to.id, volumeBbl: 5, transferredOn: "2026-09-12" }, ctx);
    const add = (addedOn: string) => runCommand("record_batch_addition", { occupancyId: day.occupancy.id, materialId: salt, stage: "other", qty: 0.1, addedOn }, ctx);
    // Lot trace gives the beer that left every ingredient dated up to its transfer, so neither day can be told apart from before it.
    await expect(add("2026-09-11")).rejects.toThrow(/beer left that tank/i);
    await expect(add("2026-09-12")).rejects.toThrow(/beer left that tank/i);
    await expect(add("2026-09-13")).resolves.toBeTruthy();
  });

  it("refuses the day beer left by a transfer recorded live during that day", async () => {
    const [from, to] = await Promise.all(["FV-live", "BT-live"].map((name) => runCommand("upsert_vessel", { name, kind: "fermenter", capacityBbl: 30 }, owner))) as { id: string }[];
    const batch = (await runCommand("schedule_batch", { plannedOn: "2026-09-01", plannedBbl: 20 }, ctx)) as { id: string };
    const day = (await runCommand("record_brew_day", { actuals: [], confirmEmpty: true, batchId: batch.id, vesselId: from.id, initialBbl: 20, brewedOn: "2026-09-01" }, ctx)) as { occupancy: { id: string } };
    const moved = (await runCommand("record_cellar_transfer", { fromOccupancyId: day.occupancy.id, toVesselId: to.id, volumeBbl: 5 }, ctx)) as { transfer: { id: string } };
    // A live transfer keeps its real time, not the end of its day: 14:00 on 2026-09-12 in the brewery's New York time.
    await admin.from("transfers").update({ at: "2026-09-12T18:00:00Z" }).eq("id", moved.transfer.id).throwOnError();
    const add = (addedOn: string) => runCommand("record_batch_addition", { occupancyId: day.occupancy.id, materialId: salt, stage: "other", qty: 0.1, addedOn }, ctx);
    await expect(add("2026-09-12")).rejects.toThrow(/beer left that tank/i);
    await expect(add("2026-09-13")).resolves.toBeTruthy();
  });

  it("refuses a closed occupancy", async () => {
    await admin.from("vessel_occupancies").update({ ended_at: new Date().toISOString() }).eq("id", occupancyId);
    await expect(runCommand("record_batch_addition", { occupancyId, materialId: salt, stage: "other", qty: 1 }, ctx)).rejects.toThrow();
  });
});

describe("list_batch_additions", () => {
  it("lists additions newest first on the day they went in, without brew-day ingredients, and keeps them once the beer moves", async () => {
    const [from, to] = await Promise.all(["FV-list", "BT-list"].map((name) => runCommand("upsert_vessel", { name, kind: "fermenter", capacityBbl: 30 }, owner))) as { id: string }[];
    const hop = await seedMaterial(breweryId, { name: "Nelson", category: "hop", lotTracked: true });
    const hopLot = (await ins("material_lots", { brewery_id: breweryId, material_id: hop, lot_code: "NS-1" })).id;
    const malt = await seedMaterial(breweryId, { name: "Pale malt", category: "malt" });
    const bin = { locationId: loc.id, binId: loc.binId };
    await seedMovement(breweryId, { ...bin, materialId: hop, lotId: hopLot, qty: 10, createdBy: ctx.userId });
    await seedMovement(breweryId, { ...bin, materialId: malt, qty: 100, createdBy: ctx.userId });
    const batch = (await runCommand("schedule_batch", { plannedOn: "2026-09-01", plannedBbl: 20 }, ctx)) as { id: string };
    const day = (await runCommand("record_brew_day", { actuals: [{ ...bin, materialId: malt, stage: "mash", qty: 50 }], batchId: batch.id, vesselId: from.id, initialBbl: 20, brewedOn: "2026-09-01" }, ctx)) as { occupancy: { id: string } };
    const list = () => runCommand("list_batch_additions", { batchId: batch.id }, ctx);
    expect(await list()).toEqual([]);

    const add = (input: object) => runCommand("record_batch_addition", { occupancyId: day.occupancy.id, ...input }, ctx);
    await add({ materialId: malt, stage: "other", qty: 0.5, addedOn: "2026-09-05" });
    await add({ materialId: hop, lotId: hopLot, stage: "dry_hop", qty: 4, addedOn: "2026-09-10" });
    const additions = [
      { id: expect.any(String), added_on: "2026-09-10", stage: "dry_hop", vessel_name: "FV-list", material_name: "Nelson", unit: "lb", lot_code: "NS-1", qty: 4 },
      { id: expect.any(String), added_on: "2026-09-05", stage: "other", vessel_name: "FV-list", material_name: "Pale malt", unit: "lb", lot_code: null, qty: 0.5 },
    ];
    expect(await list()).toEqual(additions);
    await runCommand("record_cellar_transfer", { fromOccupancyId: day.occupancy.id, toVesselId: to.id, volumeBbl: 20 }, ctx);
    expect(await list()).toEqual(additions);
  });
});

// Other material writers (bin moves, transfer receives, counts) check stock
// under the material_movements table lock; the addition must wait on that same
// lock, or both pass their checks against the same bin and drive it negative.
describe("record_batch_addition under a concurrent material writer", () => {
  it("waits for the writer's lock and then refuses what the writer already drained", async () => {
    const vessel = (await runCommand("upsert_vessel", { name: "FV-race", kind: "fermenter", capacityBbl: 30 }, owner)) as { id: string };
    const batch = (await runCommand("schedule_batch", { plannedOn: "2026-09-01", plannedBbl: 20 }, ctx)) as { id: string };
    const day = (await runCommand("record_brew_day", { actuals: [], confirmEmpty: true, batchId: batch.id, vesselId: vessel.id, initialBbl: 20, brewedOn: "2026-09-01" }, ctx)) as { occupancy: { id: string } };
    const mosaic = await seedMaterial(breweryId, { name: "Mosaic", category: "other" });
    await seedMovement(breweryId, { materialId: mosaic, locationId: loc.id, binId: loc.binId, qty: 5, createdBy: ctx.userId });

    const writer = new Client({ connectionString: DB });
    const adder = new Client({ connectionString: DB });
    await writer.connect();
    await adder.connect();
    try {
      await writer.query("set lock_timeout='7s'");
      await adder.query("set statement_timeout='8s'; set lock_timeout='7s'");
      // The writer drains the whole bin under the same lock the other material writers take.
      await writer.query("begin");
      await writer.query("lock table public.material_movements in share row exclusive mode");
      await writer.query(
        "insert into public.material_movements (brewery_id, material_id, location_id, bin_id, qty, type, created_by) values ($1,$2,$3,$4,-5,'adjustment',$5)",
        [breweryId, mosaic, loc.id, loc.binId, ctx.userId],
      );

      await adder.query("select set_config('request.jwt.claim.sub',$1,false)", [ctx.userId]);
      await adder.query("set role authenticated");
      const pid = (await adder.query("select pg_backend_pid() pid")).rows[0].pid;
      const adding = adder.query(
        "select public.record_batch_addition($1,$2,$3,'other',null,5,null,$4)",
        [breweryId, day.occupancy.id, mosaic, crypto.randomUUID()],
      );
      adding.catch(() => {});
      await expect.poll(async () => (await writer.query("select wait_event_type from pg_stat_activity where pid=$1", [pid])).rows[0]?.wait_event_type, { timeout: 3000 }).toBe("Lock");
      await writer.query("commit");

      await expect(adding).rejects.toThrow(/on hand/);
      const { data } = await admin.from("material_movements").select("qty").eq("material_id", mosaic);
      expect(data!.reduce((sum, m) => sum + Number(m.qty), 0)).toBe(0);
    } finally {
      await writer.query("rollback").catch(() => {});
      await Promise.all([writer.end(), adder.end()]);
    }
  });
});
