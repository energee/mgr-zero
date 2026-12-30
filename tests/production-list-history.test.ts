import { beforeAll, expect, it } from "vitest";
import { admin, makeBrewery, makeStaffCtx, seedCatalog, seedMaterial } from "./helpers";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import type { HistoryPage, HistoryRow, NumberedHistoryPage } from "@/lib/commands/history";
import "@/lib/commands/all";

type Batch = HistoryRow & { brand_name: string | null; recipe_name: string | null; active_occupancies: { latest_reading?: { temp_f: number } | null; recent_gravity?: { gravity_plato: number }[] }[] };
type Run = HistoryRow & { brand_name: string; qty_planned: number; closed_at: string | null; cancelled_at: string | null };
let ctx: Ctx, other: Ctx;
let plannedId: string, activeId: string, upcomingId: string;
const completedIds = Array.from({ length: 55 }, () => crypto.randomUUID()).sort().reverse();
const cancelledIds = Array.from({ length: 55 }, () => crypto.randomUUID()).sort().reverse();
const closedRunIds = Array.from({ length: 55 }, () => crypto.randomUUID()).sort().reverse();
const cancelledRunIds = Array.from({ length: 55 }, () => crypto.randomUUID()).sort().reverse();
const foreignCompletedId = crypto.randomUUID();
const foreignCancelledId = crypto.randomUUID();
const foreignClosedRunId = crypto.randomUUID();
const foreignCancelledRunId = crypto.randomUUID();

beforeAll(async () => {
  ctx = await makeStaffCtx((await makeBrewery()).id, "admin");
  other = await makeStaffCtx((await makeBrewery()).id, "admin");
  const catalog = await seedCatalog(ctx.breweryId, { product: "History pils" });
  const recipe = await runCommand("create_recipe", { name: "History recipe" }, ctx) as { id: string };
  const malt = await seedMaterial(ctx.breweryId, { name: "History malt", category: "malt" });
  const version = await runCommand("create_recipe_version", {
    recipeId: recipe.id, mashSchedule: [{ name: "Mash", kind: "infusion", tempF: 152, minutes: 60 }],
    brewhouseEfficiency: 0.75, yeastAttenuation: 0.78, ingredients: [{ materialId: malt, perBblQty: 1, stage: "mash" }],
  }, ctx) as { id: string };
  const plan = { plannedOn: "2026-10-01", plannedBbl: 10, intendedBrandId: catalog.brandId, recipeVersionId: version.id };
  plannedId = (await runCommand("schedule_batch", plan, ctx) as { id: string }).id;
  activeId = (await runCommand("schedule_batch", plan, ctx) as { id: string }).id;
  const vessel = await runCommand("upsert_vessel", { name: "History FV", kind: "fermenter", capacityBbl: 30 }, ctx) as { id: string };
  const brew = await runCommand("record_brew_day", { batchId: activeId, vesselId: vessel.id, brewedOn: plan.plannedOn, initialBbl: 10, actuals: [], confirmEmpty: true }, ctx) as { occupancy: { id: string } };
  await runCommand("record_fermentation_reading", { occupancyId: brew.occupancy.id, at: "2026-10-01T18:00:00Z", tempF: 66, gravityPlato: 15 }, ctx);
  await runCommand("record_fermentation_reading", { occupancyId: brew.occupancy.id, at: "2026-10-02T06:00:00Z", tempF: 66, gravityPlato: 9 }, ctx);
  await runCommand("record_fermentation_reading", { occupancyId: brew.occupancy.id, at: "2026-10-02T12:00:00Z", tempF: 65 }, ctx);
  await runCommand("record_fermentation_reading", { occupancyId: brew.occupancy.id, at: "2026-10-03T12:00:00Z", tempF: 68 }, ctx);
  const common = { brewery_id: ctx.breweryId, created_by: ctx.userId, created_at: "2026-09-20T12:00:00.123456Z", planned_on: plan.plannedOn };
  await admin.from("batches").insert([
    ...completedIds.map(id => ({ ...common, id, planned_bbl: 10, intended_brand_id: catalog.brandId, recipe_version_id: version.id, brewed_on: plan.plannedOn, closed_at: "2026-10-03T12:00:00Z" })),
    ...cancelledIds.map(id => ({ ...common, id, planned_bbl: 10, cancelled_at: "2026-10-03T12:00:00Z" })),
  ]).throwOnError();
  upcomingId = (await runCommand("schedule_packaging_run", { brandId: catalog.brandId, plannedOn: plan.plannedOn, outputs: [{ skuId: catalog.skuId, qtyPlanned: 12 }] }, ctx) as { id: string }).id;
  await admin.from("packaging_runs").insert([
    ...closedRunIds.map(id => ({ ...common, id, brand_id: catalog.brandId, occupancy_id: brew.occupancy.id, started_at: "2026-10-02T12:00:00Z", closed_at: "2026-10-03T12:00:00Z" })),
    ...cancelledRunIds.map(id => ({ ...common, id, brand_id: catalog.brandId, cancelled_at: "2026-10-03T12:00:00Z" })),
  ]).throwOnError();
  await admin.from("packaging_run_outputs").insert([...closedRunIds, ...cancelledRunIds].map(run_id => ({ brewery_id: ctx.breweryId, run_id, sku_id: catalog.skuId, qty_planned: 12 }))).throwOnError();
  // Another tenant has matching lifecycle facts but must never enter these pages.
  const otherCatalog = await seedCatalog(other.breweryId);
  const foreign = { brewery_id: other.breweryId, created_by: other.userId, planned_on: plan.plannedOn, created_at: common.created_at };
  await admin.from("batches").insert([
    { ...foreign, id: foreignCompletedId, intended_brand_id: otherCatalog.brandId, planned_bbl: 10, brewed_on: plan.plannedOn, closed_at: "2026-10-03T12:00:00Z", cancelled_at: null },
    { ...foreign, id: foreignCancelledId, planned_bbl: 10, brewed_on: null, closed_at: null, cancelled_at: "2026-10-03T12:00:00Z" },
  ]).throwOnError();
  await admin.from("packaging_runs").insert([
    { ...foreign, id: foreignClosedRunId, brand_id: otherCatalog.brandId, batch_id: foreignCompletedId, started_at: "2026-10-02T12:00:00Z", closed_at: "2026-10-03T12:00:00Z", cancelled_at: null },
    { ...foreign, id: foreignCancelledRunId, brand_id: otherCatalog.brandId, started_at: null, closed_at: null, cancelled_at: "2026-10-03T12:00:00Z" },
  ]).throwOnError();
});

it("lists plans soonest first without reversing the combined batch list", async () => {
  const brewer = await makeStaffCtx((await makeBrewery()).id, "brewer");
  const dates = ["2026-10-01", "2026-11-01", "2026-09-30"];
  for (const plannedOn of dates) await runCommand("schedule_batch", { plannedOn, plannedBbl: 10 }, brewer);
  const plans = await runCommand("list_batches", { open: false }, brewer) as { planned_on: string }[];
  const combined = await runCommand("list_batches", {}, brewer) as { planned_on: string }[];
  expect(plans.map(row => row.planned_on)).toEqual(["2026-09-30", "2026-10-01", "2026-11-01"]);
  expect(combined.map(row => row.planned_on)).toEqual(["2026-11-01", "2026-10-01", "2026-09-30"]);
});

it("keeps current batch work separate from imported history and embeds the recipe and latest reading", async () => {
  const planned = await runCommand("list_batches", { open: false }, ctx) as Batch[];
  const active = await runCommand("list_batches", { open: true, readings: true }, ctx) as Batch[];
  expect(planned.map(row => row.id)).toEqual([plannedId]);
  expect(active.map(row => row.id)).toEqual([activeId]);
  expect(planned[0]).toMatchObject({ brand_name: "History pils", recipe_name: "History recipe", active_occupancies: [] });
  expect(active[0]).toMatchObject({ brand_name: "History pils", recipe_name: "History recipe", active_occupancies: [{ latest_reading: { temp_f: 68 } }] });
  // The last two gravity readings, newest first, skipping the newer temperature-only checks.
  expect(active[0].active_occupancies[0].recent_gravity?.map(row => Number(row.gravity_plato))).toEqual([9, 15]);
  expect((await runCommand("list_batches", {}, ctx) as Batch[]).map(row => row.id).sort()).toEqual([plannedId, activeId].sort());
});

it("pages completed and cancelled batches independently without timestamp-tie gaps or tenant leaks", async () => {
  for (const [status, ids] of [["completed", completedIds], ["cancelled", cancelledIds]] as const) {
    const first = await runCommand("list_batch_history", { status, limit: 50 }, ctx) as HistoryPage<Batch>;
    expect(first.rows.map(row => row.id)).toEqual(ids.slice(0, 50));
    expect(first).not.toHaveProperty("total");
    expect(first.nextCursor).toBe(`${first.rows[49].created_at}~${first.rows[49].id}`);
    const next = await runCommand("list_batch_history", { status, limit: 50, cursor: first.nextCursor }, ctx) as HistoryPage<Batch>;
    expect(next.rows.map(row => row.id)).toEqual(ids.slice(50));
    expect(next.nextCursor).toBeNull();
    expect([...first.rows, ...next.rows].every(row => row.active_occupancies.length === 0)).toBe(true);
    expect(first.rows[0]).toMatchObject(status === "completed" ? { brand_name: "History pils", recipe_name: "History recipe" } : { brand_name: null, recipe_name: null });
    const foreignPage = await runCommand("list_batch_history", { status }, other) as HistoryPage<Batch>;
    expect(foreignPage.rows.map(row => row.id)).toEqual([status === "completed" ? foreignCompletedId : foreignCancelledId]);
    const denied = await runCommand("list_batch_history", { status }, { ...ctx, breweryId: other.breweryId }) as HistoryPage<Batch>;
    expect(denied.rows).toEqual([]);
  }
});

it("keeps every upcoming run visible while paging only finished runs with their planned quantities", async () => {
  expect((await runCommand("list_packaging_runs", {}, ctx) as Run[]).map(row => row.id)).toEqual([upcomingId]);
  const expected = [...closedRunIds, ...cancelledRunIds].sort().reverse();
  const listed: Run[] = [];
  let cursor: string | undefined;
  do {
    const page = await runCommand("list_packaging_history", { cursor, limit: 50 }, ctx) as HistoryPage<Run>;
    expect(page.rows.length).toBeLessThanOrEqual(50);
    listed.push(...page.rows);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  expect(listed.map(row => row.id)).toEqual(expected);
  expect(listed.every(row => (row.closed_at || row.cancelled_at) && row.brand_name === "History pils" && row.qty_planned === 12)).toBe(true);
  const foreignPage = await runCommand("list_packaging_history", {}, other) as HistoryPage<Run>;
  expect(foreignPage.rows.map(row => row.id)).toEqual([foreignClosedRunId, foreignCancelledRunId].sort().reverse());
  expect((await runCommand("list_packaging_history", {}, { ...ctx, breweryId: other.breweryId }) as HistoryPage<Run>).rows).toEqual([]);
  for (const [name, input] of [["list_batch_history", { status: "completed" }], ["list_packaging_history", {}]] as const) {
    for (const invalid of [
      { cursor: "bad),brewery_id.not.is.null" }, { limit: 0 }, { limit: 201 },
      { page: 0 }, { page: -1 }, { page: 1.5 }, { page: 1_000_001 },
      { page: Number.MAX_SAFE_INTEGER }, { page: Infinity }, { page: "2" },
      { page: 1, cursor: `2026-09-20T12:00:00.123456Z~${completedIds[0]}` },
    ]) {
      await expect(runCommand(name, { ...input, ...invalid }, ctx)).rejects.toMatchObject({ code: "invalid_input" });
    }
    await expect(runCommand(name, input, { ...ctx, roles: ["sales"] })).rejects.toMatchObject({ code: "permission_denied" });
  }
});

it("reads completed and cancelled batch pages directly with independently scoped totals and enrichment", async () => {
  for (const [status, ids] of [["completed", completedIds], ["cancelled", cancelledIds]] as const) {
    const page = await runCommand("list_batch_history", { status, page: 3, limit: 20 }, ctx) as NumberedHistoryPage<Batch>;
    expect(page.total).toBe(55);
    expect(page.rows.map(row => row.id)).toEqual(ids.slice(40));
    expect(page.nextCursor).toBeNull();
    expect(page.rows[0]).toMatchObject(status === "completed"
      ? { brand_name: "History pils", recipe_name: "History recipe", og_reading: null, fg_reading: null }
      : { brand_name: null, recipe_name: null });
    expect(await runCommand("list_batch_history", { status, page: 1_000_000 }, ctx))
      .toEqual({ rows: [], nextCursor: null, total: 55 });
    expect(await runCommand("list_batch_history", { status, page: 2 }, other))
      .toEqual({ rows: [], nextCursor: null, total: 1 });
    expect(await runCommand("list_batch_history", { status, page: 2 }, { ...ctx, breweryId: other.breweryId }))
      .toEqual({ rows: [], nextCursor: null, total: 0 });
  }
});

it("reads a numbered packaging page with its exact finished-run count and quantities", async () => {
  const expected = [...closedRunIds, ...cancelledRunIds].sort().reverse();
  const page = await runCommand("list_packaging_history", { page: 2, limit: 50 }, ctx) as NumberedHistoryPage<Run>;
  expect(page.total).toBe(110);
  expect(page.rows.map(row => row.id)).toEqual(expected.slice(50, 100));
  expect(page.rows.every(row => (row.closed_at || row.cancelled_at) && row.brand_name === "History pils" && row.qty_planned === 12)).toBe(true);
  expect(page.nextCursor).toBe(`${page.rows[49].created_at}~${page.rows[49].id}`);
  const last = await runCommand("list_packaging_history", { page: 3, limit: 50 }, ctx) as NumberedHistoryPage<Run>;
  expect(last.total).toBe(110);
  expect(last.rows.map(row => row.id)).toEqual(expected.slice(100));
  expect(last.nextCursor).toBeNull();
  expect(await runCommand("list_packaging_history", { page: 1_000_000 }, ctx))
    .toEqual({ rows: [], nextCursor: null, total: 110 });
  expect(await runCommand("list_packaging_history", { page: 2 }, other))
    .toEqual({ rows: [], nextCursor: null, total: 2 });
  expect(await runCommand("list_packaging_history", { page: 2 }, { ...ctx, breweryId: other.breweryId }))
    .toEqual({ rows: [], nextCursor: null, total: 0 });
});

it("preserves sub-millisecond boundaries when advancing batch and packaging history", async () => {
  const precise = await makeStaffCtx((await makeBrewery()).id, "admin");
  const catalog = await seedCatalog(precise.breweryId);
  const ids = Array.from({ length: 3 }, () => crypto.randomUUID()).sort();
  const times = ["2026-09-20T12:00:00.123457+00:00", "2026-09-20T12:00:00.123456+00:00", "2026-09-20T12:00:00.123455+00:00"];
  const common = { brewery_id: precise.breweryId, created_by: precise.userId, planned_on: "2026-10-01", cancelled_at: "2026-10-03T12:00:00Z", closed_at: null };
  await admin.from("batches").insert(ids.map((id, index) => ({ ...common, id, created_at: times[index], planned_bbl: 10, brewed_on: null }))).throwOnError();
  await admin.from("packaging_runs").insert(ids.map((id, index) => ({ ...common, id, created_at: times[index], brand_id: catalog.brandId, started_at: null }))).throwOnError();
  for (const [name, input] of [["list_batch_history", { status: "cancelled" }], ["list_packaging_history", {}]] as const) {
    let cursor: string | undefined;
    for (let index = 0; index < ids.length; index++) {
      const page = await runCommand(name, { ...input, limit: 1, cursor }, precise) as HistoryPage<HistoryRow>;
      expect(page.rows.map(row => row.id)).toEqual([ids[index]]);
      expect(page.rows[0].created_at).toBe(times[index]);
      expect(page.nextCursor).toBe(index < ids.length - 1 ? `${times[index]}~${ids[index]}` : null);
      cursor = page.nextCursor ?? undefined;
    }
  }
});
