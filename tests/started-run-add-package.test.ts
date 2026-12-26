// tests/started-run-add-package.test.ts — a package nobody planned, added to a started run at a planned count of zero,
// is counted and stocked by the close beside the planned one, with no material source asked for what was not used.
import { beforeAll, expect, it } from "vitest";
import { admin, makeBrewery, makeStaffCtx, seedCatalog, seedLocation, seedMaterial, sql } from "./helpers";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import { countedRequirements, packagingActualPayload, suggestedPackagingActuals, zeroRowsAt, type PackagingClosePlan } from "@/lib/mgr/packaging-actuals";
import "@/lib/commands/all";

let ctx: Ctx;
let location: { id: string; binId: string };

beforeAll(async () => {
  const brewery = await makeBrewery();
  ctx = await makeStaffCtx(brewery.id, "admin");
  location = await seedLocation(brewery.id);
});

it("closes a started run with a package added after the start", async () => {
  const planned = await seedCatalog(ctx.breweryId, { product: "Added beer", bblPerUnit: 0.01 });
  const other = await seedCatalog(ctx.breweryId, { product: "Another beer", format: "Four-pack", bblPerUnit: 0.01 });
  const extra = await runCommand("create_sku", { brandId: planned.brandId, formatId: other.formatId, name: "Added pack" }, ctx) as { id: string };
  // The added package's own material has never been stocked.
  const carrier = await seedMaterial(ctx.breweryId, { name: "Carrier", category: "packaging", uom: "each" });
  await admin.from("format_bom").insert({ brewery_id: ctx.breweryId, format_id: other.formatId, material_id: carrier, qty_per_unit: 0.041667 }).throwOnError();
  const packages = await runCommand("list_skus", { active: true, brandId: planned.brandId }, ctx) as { id: string }[];
  expect(packages.map(row => row.id).sort()).toEqual([planned.skuId, extra.id].sort());

  const vessel = await runCommand("upsert_vessel", { name: "Added tank", kind: "brite", capacityBbl: 20 }, ctx) as { id: string };
  const batch = await runCommand("schedule_batch", { intendedBrandId: planned.brandId, plannedOn: "2026-09-01", plannedBbl: 10 }, ctx) as { id: string };
  const brew = await runCommand("record_brew_day", { batchId: batch.id, vesselId: vessel.id, initialBbl: 10, brewedOn: "2026-09-01", actuals: [], confirmEmpty: true }, ctx) as { occupancy: { id: string } };
  const run = await runCommand("schedule_packaging_run", { brandId: planned.brandId, occupancyId: brew.occupancy.id, plannedOn: "2026-09-03", outputs: [{ skuId: planned.skuId, qtyPlanned: 100 }] }, ctx) as { id: string };
  await runCommand("update_packaging_run", { runId: run.id, startedAt: "2026-09-03T15:00:00Z" }, ctx);

  await runCommand("update_packaging_run", { runId: run.id, outputs: [{ skuId: planned.skuId, qtyPlanned: 100 }, { skuId: extra.id, qtyPlanned: 0 }] }, ctx);
  const { outputs } = await runCommand("get_packaging_run", { runId: run.id }, ctx) as { outputs: { sku_name: string }[] };
  const names = outputs.map(row => row.sku_name);
  expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
  const plan = await runCommand("get_packaging_close_plan", { runId: run.id }, ctx) as PackagingClosePlan;
  expect(plan.planned).toMatchObject([{ materialId: carrier, qty: 0 }]);
  // The close form works these amounts out from the typed counts, so its rule must match the server's.
  const fromServer = await runCommand("get_packaging_material_plan", { outputs: [{ skuId: planned.skuId, qtyPlanned: 90 }, { skuId: extra.id, qtyPlanned: 24 }] }, ctx) as { planned: { qty: number }[] };
  const fromForm = countedRequirements(plan.planned, { [planned.skuId]: "90", [extra.id]: "24" });
  expect(fromForm.map(row => row.qty)).toEqual(fromServer.planned.map(row => row.qty));
  expect(fromForm.map(row => row.qty)).toEqual([2]);
  const actuals = suggestedPackagingActuals(plan);
  expect(actuals).toMatchObject([{ materialId: carrier, used: "" }]);
  await runCommand("close_packaging_run", {
    runId: run.id, bblDrawn: 1.2, outputs: [{ skuId: planned.skuId, qtyActual: 100 }, { skuId: extra.id, qtyActual: 20 }],
    lotCode: "ADDED-1", packagedOn: "2026-09-03", locationId: location.id, binId: location.binId,
    planRevision: plan.revision, actuals: packagingActualPayload(zeroRowsAt(actuals.map(row => ({ ...row, used: "0" })), location.id, location.binId)),
  }, ctx);
  expect(sql(`select sku_id, trim_scale(qty) from lot_on_hand where brewery_id='${ctx.breweryId}' order by qty desc`, true)).toEqual([`${planned.skuId}|100`, `${extra.id}|20`]);
  expect(sql(`select count(*) from material_movements where brewery_id='${ctx.breweryId}'`, true)).toEqual(["0"]);
});
