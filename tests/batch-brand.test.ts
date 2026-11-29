// tests/batch-brand.test.ts — set_batch_brand: a batch's brand after it was
// scheduled (schedule_batch was the only writer). Allowed until the batch is
// cancelled, completed or packaged, or has a release; those already used the brand.
import { beforeAll, expect, it } from "vitest";
import { makeBrewery, makeStaffCtx, seedCatalog } from "./helpers";
import { runCommand } from "@/lib/commands/registry";
import "@/lib/commands/all";

type Ctx = Awaited<ReturnType<typeof makeStaffCtx>>;
let owner: Ctx, brewer: Ctx, sales: Ctx;
let catalog: Awaited<ReturnType<typeof seedCatalog>>;
const day = "2026-10-01";
const once = (requestId: string) => ({ requestId, correlationId: requestId });
const schedule = async () => await runCommand("schedule_batch", { plannedOn: day, plannedBbl: 10 }, brewer) as { id: string };
const brew = async (batchId: string, name: string) => {
  const vessel = await runCommand("upsert_vessel", { name, kind: "fermenter", capacityBbl: 20 }, owner) as { id: string };
  return await runCommand("record_brew_day", { actuals: [], confirmEmpty: true, batchId, vesselId: vessel.id, initialBbl: 10, brewedOn: day }, brewer) as { occupancy: { id: string } };
};

beforeAll(async () => {
  const brewery = await makeBrewery();
  owner = await makeStaffCtx(brewery.id, "admin");
  brewer = await makeStaffCtx(brewery.id, "brewer");
  sales = await makeStaffCtx(brewery.id, "sales");
  catalog = await seedCatalog(brewery.id);
});

it("sets the brand of a planned batch and of a brewed one in a tank, with exact replay", async () => {
  const planned = await schedule();
  const requestId = crypto.randomUUID();
  const set = await runCommand("set_batch_brand", { batchId: planned.id, brandId: catalog.brandId }, brewer, once(requestId));
  expect(set).toMatchObject({ id: planned.id, intended_brand_id: catalog.brandId });
  expect(await runCommand("set_batch_brand", { batchId: planned.id, brandId: catalog.brandId }, brewer, once(requestId))).toEqual(set);

  const brewed = await schedule();
  await brew(brewed.id, "Brand tank");
  expect(await runCommand("set_batch_brand", { batchId: brewed.id, brandId: catalog.brandId }, brewer)).toMatchObject({ intended_brand_id: catalog.brandId });
});

it("refuses another brewery's brand, a sales role, a cancelled batch and a packaged one", async () => {
  const batch = await schedule();
  const otherOwner = await makeStaffCtx((await makeBrewery()).id, "admin");
  const foreign = await runCommand("upsert_brand", { name: "Foreign batch brand" }, otherOwner) as { id: string };
  await expect(runCommand("set_batch_brand", { batchId: batch.id, brandId: foreign.id }, brewer)).rejects.toThrow(/brand not found/);
  await expect(runCommand("set_batch_brand", { batchId: batch.id, brandId: catalog.brandId }, sales)).rejects.toThrow(/permission denied/);

  await runCommand("cancel_batch", { batchId: batch.id }, brewer);
  await expect(runCommand("set_batch_brand", { batchId: batch.id, brandId: catalog.brandId }, brewer)).rejects.toThrow(/cancelled/);

  const packaged = await schedule();
  const { occupancy } = await brew(packaged.id, "Packaged tank");
  await runCommand("set_batch_brand", { batchId: packaged.id, brandId: catalog.brandId }, brewer);
  await runCommand("schedule_packaging_run", { brandId: catalog.brandId, plannedOn: day, occupancyId: occupancy.id, outputs: [{ skuId: catalog.skuId, qtyPlanned: 10 }] }, brewer);
  await expect(runCommand("set_batch_brand", { batchId: packaged.id, brandId: catalog.brandId }, brewer)).rejects.toThrow(/packaged/);
});
