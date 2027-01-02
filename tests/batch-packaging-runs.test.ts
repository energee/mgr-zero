// tests/batch-packaging-runs.test.ts — list_batch_packaging_runs: every packaging run of one
// batch, whether it draws from one of the batch's tanks or (history) names the batch with no tank.
import { beforeAll, expect, it, vi } from "vitest";
import { admin, makeBrewery, makeStaffCtx, seedCatalog } from "./helpers";
import { boundToolResult } from "@/lib/chat/agent";
import { runCommand } from "@/lib/commands/registry";
import "@/lib/commands/all";

type Ctx = Awaited<ReturnType<typeof makeStaffCtx>>;
type Listed = { id: string; packaged_on: string | null; brand_name: string; vessel_name: string | null; cancelled_at: string | null; closed_at: string | null; packaging_pending?: boolean; planned: { unit: string; qty: number }[] };
let owner: Ctx, brewer: Ctx, sales: Ctx;
let catalog: Awaited<ReturnType<typeof seedCatalog>>;
const day = "2026-10-01";

async function brewed(tank: string) {
  const batch = await runCommand("schedule_batch", { plannedOn: day, plannedBbl: 10 }, brewer) as { id: string };
  const vessel = await runCommand("upsert_vessel", { name: tank, kind: "fermenter", capacityBbl: 20 }, owner) as { id: string };
  const { occupancy } = await runCommand("record_brew_day", { actuals: [], confirmEmpty: true, batchId: batch.id, vesselId: vessel.id, initialBbl: 10, brewedOn: day }, brewer) as { occupancy: { id: string } };
  return { batchId: batch.id, occupancyId: occupancy.id };
}
const plan = (occupancyId: string, plannedOn: string) =>
  runCommand("schedule_packaging_run", { brandId: catalog.brandId, plannedOn, occupancyId, outputs: [{ skuId: catalog.skuId, qtyPlanned: 10 }] }, brewer) as Promise<{ id: string }>;
const listed = (batchId: string, ctx = brewer) => runCommand("list_batch_packaging_runs", { batchId }, ctx) as Promise<Listed[]>;

beforeAll(async () => {
  const brewery = await makeBrewery();
  owner = await makeStaffCtx(brewery.id, "admin");
  brewer = await makeStaffCtx(brewery.id, "brewer");
  sales = await makeStaffCtx(brewery.id, "sales");
  catalog = await seedCatalog(brewery.id, { product: "Run list IPA" });
});

it("lists a batch's planned and cancelled runs, oldest planned first, and no other batch's", async () => {
  const batch = await brewed("Run list tank");
  const other = await brewed("Other run list tank");
  expect(await listed(batch.batchId)).toEqual([]);

  const later = await plan(batch.occupancyId, "2026-10-09");
  const cancelled = await plan(batch.occupancyId, "2026-10-05");
  await runCommand("cancel_packaging_run", { runId: cancelled.id }, brewer);
  await plan(other.occupancyId, "2026-10-07");

  const runs = await listed(batch.batchId);
  expect(runs.map(run => run.id)).toEqual([cancelled.id, later.id]);
  expect(runs[0].cancelled_at).not.toBeNull();
  expect(runs[1]).toMatchObject({ brand_name: "Run list IPA", vessel_name: "Run list tank", cancelled_at: null, closed_at: null, packaged_on: null, planned: [{ unit: "each", qty: 10 }] });
});

it("says a run is waiting for packaging counts, as the packaging list does, unless it was cancelled", async () => {
  const batch = await brewed("Pending run tank");
  const cancelled = await plan(batch.occupancyId, "2026-10-05");
  await runCommand("cancel_packaging_run", { runId: cancelled.id }, brewer);
  const waiting = await plan(batch.occupancyId, "2026-10-09");
  await admin.from("vessel_occupancies").update({ ended_at: `${day}T20:00:00Z`, packaging_pending_on: day }).eq("id", batch.occupancyId).throwOnError();
  const pending = Object.fromEntries((await listed(batch.batchId)).map(run => [run.id, run.packaging_pending]));
  expect(pending).toEqual({ [cancelled.id]: undefined, [waiting.id]: true });
});

it("keeps the brew day readable and lets an agent page through an oversized history", async () => {
  const { batchId, occupancyId } = await brewed("Many runs");
  const ids = Array.from({ length: 80 }, () => crypto.randomUUID()).sort();
  await admin.from("packaging_runs").insert(ids.map(id => ({
    id, brewery_id: brewer.breweryId, occupancy_id: occupancyId, brand_id: catalog.brandId, planned_on: day, created_by: brewer.userId,
  }))).throwOnError();
  expect(boundToolResult(await listed(batchId))).toMatchObject({ truncated: true });
  const dayResult = boundToolResult(await runCommand("get_brew_day", { batchId }, brewer));
  expect(dayResult.data).toMatchObject({ batch: { id: batchId }, packagingBrandIds: [catalog.brandId] });
  const second = await runCommand("list_batch_packaging_runs", { batchId, page: 2, limit: 5 }, brewer);
  expect(boundToolResult(second)).toMatchObject({ truncated: false, data: ids.slice(5, 10).map(id => ({ id })) });
});

it("refuses to attach a different batch's newly planned quantities during a tank change", async () => {
  const first = await brewed("Original tank");
  const next = await brewed("Replacement tank");
  const run = await plan(first.occupancyId, day);
  const request = globalThis.fetch;
  const intercept = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    if (String(url).includes("/rest/v1/packaging_run_outputs?")) {
      intercept.mockRestore();
      await runCommand("update_packaging_run", {
        runId: run.id, occupancyId: next.occupancyId, outputs: [{ skuId: catalog.skuId, qtyPlanned: 25 }],
      }, brewer);
    }
    return request(url, init);
  });
  try {
    await expect(listed(first.batchId)).rejects.toMatchObject({ status: 409, code: "conflict" });
  } finally {
    intercept.mockRestore();
  }
  expect(await listed(first.batchId)).toEqual([]);
  expect(await listed(next.batchId)).toMatchObject([{ id: run.id, planned: [{ qty: 25 }] }]);
});

it("lists a historical run that names the batch and has no tank, with the day it was packaged", async () => {
  const batch = await runCommand("schedule_batch", { plannedOn: "2025-06-01", plannedBbl: 10, intendedBrandId: catalog.brandId }, owner) as { id: string };
  await runCommand("set_books_opened_on", { booksOpenedOn: day }, owner);
  await runCommand("record_historical_batch", { batchId: batch.id, brewedOn: "2025-06-01", closedOn: "2025-06-20", knockoutBbl: 10 }, owner);
  const { run } = await runCommand("record_historical_packaging_run", { batchId: batch.id, packagedOn: "2025-06-15", lotCode: "RUN-LIST-1", outputs: [{ skuId: catalog.skuId, qty: 4 }] }, owner) as { run: { id: string } };

  const runs = await listed(batch.id);
  expect(runs.map(row => row.id)).toEqual([run.id]);
  // Recorded today, packaged in 2025: packaged_on is the lot's day, not when the run was closed.
  expect(runs[0]).toMatchObject({ vessel_name: null, packaged_on: "2025-06-15" });
});

it("refuses a sales role and shows another brewery nothing", async () => {
  const batch = await brewed("Scoped run list tank");
  await plan(batch.occupancyId, "2026-10-09");
  await expect(listed(batch.batchId, sales)).rejects.toThrow(/permission denied/);
  const outsider = await makeStaffCtx((await makeBrewery()).id, "brewer");
  expect(await listed(batch.batchId, outsider)).toEqual([]);
});
