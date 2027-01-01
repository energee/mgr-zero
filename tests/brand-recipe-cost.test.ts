// tests/brand-recipe-cost.test.ts — get_brand_recipe_cost: the cost per
// barrel a brand's recipe implies, from recipe_version_costs (last receipt
// cost per ingredient; NULL while any ingredient has none), naming those
// ingredients, and which version speaks for the brand (last brewed, else
// newest). Also the view's reach: staff read it, a customer cannot.
import { beforeAll, describe, expect, it } from "vitest";
import { admin, asUser, makeBrewery, makeCustomerUser, makeStaffCtx, seedCatalog, seedCustomer, seedLocation, seedMaterial, seedMovement } from "./helpers";
import { runCommand, unwrap } from "@/lib/commands/registry";
import "@/lib/commands/all";

// Sales reads the cost (it prices); Brewer writes the recipes.
let ctx: Awaited<ReturnType<typeof makeStaffCtx>>;
let brewer: Awaited<ReturnType<typeof makeStaffCtx>>;
let brandId: string;
let malt: string;
let hop: string;
let wh: { id: string; binId: string };
let recipeId: string;
let v1: string;

const receipt = (materialId: string, unitCostCents: number) =>
  seedMovement(ctx.breweryId, { materialId, locationId: wh.id, binId: wh.binId, qty: 100, type: "receipt", unitCostCents, createdBy: ctx.userId });
const cost = () => runCommand("get_brand_recipe_cost", { brandId }, ctx);

beforeAll(async () => {
  const b = await makeBrewery();
  ctx = await makeStaffCtx(b.id, "sales");
  brewer = await makeStaffCtx(b.id, "brewer");
  ({ brandId } = await seedCatalog(b.id, { product: "Costed IPA", sku: "Costed IPA · ½ bbl" }));
  wh = await seedLocation(b.id);
  malt = await seedMaterial(b.id, { name: "Pale Ale Malt", category: "malt" });
  hop = await seedMaterial(b.id, { name: "Citra", category: "hop" });
  await receipt(malt, 100);
});

describe("get_brand_recipe_cost", () => {
  it("is empty for a brand with no recipe", async () => {
    expect(await cost()).toEqual({ recipeVersionId: null, costCentsPerBbl: null, uncosted: [], unreceived: [] });
  });

  it("reports no cost while an ingredient has no receipt, naming it once, then sums per barrel", async () => {
    ({ id: recipeId } = (await runCommand("create_recipe", { name: "Costed IPA", brandId }, brewer)) as { id: string });
    // Citra at two stages is one gap, not two.
    ({ id: v1 } = (await runCommand("create_recipe_version", {
      recipeId, mashSchedule: [{ name: "Saccharification", kind: "infusion", tempF: 152, minutes: 60 }], brewhouseEfficiency: 0.75, yeastAttenuation: 0.78,
      ingredients: [
        { materialId: malt, perBblQty: 60, stage: "mash" },
        { materialId: hop, perBblQty: 1, stage: "boil", timingMinutes: 60 },
        { materialId: hop, perBblQty: 0.5, stage: "dry_hop" },
      ],
    }, brewer)) as { id: string });
    // The view is NULL, not the malt-only partial sum, until every ingredient has a receipt.
    expect(await cost()).toEqual({ recipeVersionId: v1, costCentsPerBbl: null, uncosted: ["Citra"], unreceived: [] });
    await receipt(hop, 2000);
    // 60 × $1.00 + (1 + 0.5) × $20.00 per bbl.
    expect(await cost()).toEqual({ recipeVersionId: v1, costCentsPerBbl: 9000, uncosted: [], unreceived: [] });
  });

  it("costs a material bought by the case at its received per-base-unit price (#448)", async () => {
    // Bought by the 4-unit case at $4.00 a case: receiving stores $1.00 per base unit, and 10 per barrel costs $10.00.
    const buyer = await makeStaffCtx(ctx.breweryId, "admin");
    const hulls = await runCommand("upsert_material", { name: "Rice hulls", category: "adjunct", baseUom: "lb", purchaseUom: "lb", purchaseUomFactor: 4 }, buyer) as { id: string };
    const vendor = await runCommand("upsert_vendor", { name: "Hull supplier" }, buyer) as { id: string };
    const po = await runCommand("create_purchase_order", { vendorId: vendor.id, lines: [{ materialId: hulls.id, qtyOrdered: 2, unitCostCents: 400 }] }, buyer) as { id: string };
    await runCommand("send_purchase_order", { poId: po.id, sentVia: "external" }, buyer);
    const { lines } = await runCommand("get_purchase_order", { poId: po.id }, buyer) as { lines: { id: string }[] };
    await runCommand("receive_purchase_order", { poId: po.id, locationId: wh.id, binId: wh.binId, lines: [{ poLineId: lines[0].id, qtyCounted: 2 }] }, buyer);
    const other = (await runCommand("create_recipe", { name: "Hulls only", brandId }, brewer)) as { id: string };
    const v = (await runCommand("create_recipe_version", { recipeId: other.id, mashSchedule: [{ name: "Saccharification", kind: "infusion", tempF: 150, minutes: 60 }], brewhouseEfficiency: 0.8, yeastAttenuation: 0.8, ingredients: [{ materialId: hulls.id, perBblQty: 10, stage: "mash" }] }, brewer)) as { id: string };
    expect(await cost()).toEqual({ recipeVersionId: v.id, costCentsPerBbl: 1000, uncosted: [], unreceived: [] });
  });

  it("keeps sub-cent precision on a receipt's per-base-unit cost (#495)", async () => {
    // $10.00 a lb, counted in grams: 1000 / 453.5924 ≈ 2.2046 cents a gram, not 2 (a 9% understatement).
    const buyer = await makeStaffCtx(ctx.breweryId, "admin");
    const mosaic = { id: await seedMaterial(ctx.breweryId, { name: "Mosaic pellets", category: "hop", uom: "g" }) };
    await unwrap(admin.from("materials").update({ purchase_uom: "lb", purchase_uom_factor: 453.5924 }).eq("id", mosaic.id));
    const vendor = await runCommand("upsert_vendor", { name: "Gram hop supplier" }, buyer) as { id: string };
    const po = await runCommand("create_purchase_order", { vendorId: vendor.id, lines: [{ materialId: mosaic.id, qtyOrdered: 10, unitCostCents: 1000 }] }, buyer) as { id: string };
    await runCommand("send_purchase_order", { poId: po.id, sentVia: "external" }, buyer);
    const { lines } = await runCommand("get_purchase_order", { poId: po.id }, buyer) as { lines: { id: string }[] };
    await runCommand("receive_purchase_order", { poId: po.id, locationId: wh.id, binId: wh.binId, lines: [{ poLineId: lines[0].id, qtyCounted: 10 }] }, buyer);
    const [movement] = await unwrap(admin.from("material_movements").select("unit_cost_cents").eq("material_id", mosaic.id).eq("type", "receipt")) as { unit_cost_cents: number }[];
    expect(Number(movement.unit_cost_cents)).toBeCloseTo(2.2046, 4);
    // 1000 g per barrel costs $22.05, not the $20.00 a whole-cent gram implied.
    const other = (await runCommand("create_recipe", { name: "Mosaic only", brandId }, brewer)) as { id: string };
    const v = (await runCommand("create_recipe_version", { recipeId: other.id, mashSchedule: [{ name: "Saccharification", kind: "infusion", tempF: 150, minutes: 60 }], brewhouseEfficiency: 0.8, yeastAttenuation: 0.8, ingredients: [{ materialId: mosaic.id, perBblQty: 1000, stage: "boil", timingMinutes: 60 }] }, brewer)) as { id: string };
    expect(await cost()).toEqual({ recipeVersionId: v.id, costCentsPerBbl: 2205, uncosted: [], unreceived: [] });
  });

  it("lets the last brewed version speak for the brand over a newer one, ignoring other brands and unrecorded brews", async () => {
    const other = await seedCatalog(ctx.breweryId, { product: "Someone Else", sku: "Someone Else · ½ bbl" });
    const theirs = (await runCommand("create_recipe", { name: "Theirs", brandId: other.brandId }, brewer)) as { id: string };
    const theirV = (await runCommand("create_recipe_version", { recipeId: theirs.id, mashSchedule: [{ name: "Saccharification", kind: "infusion", tempF: 150, minutes: 60 }], brewhouseEfficiency: 0.8, yeastAttenuation: 0.8, ingredients: [{ materialId: malt, perBblQty: 1, stage: "mash" }] }, brewer)) as { id: string };
    const batch = (recipeVersionId: string | null, intended: string, brewedOn: string) => unwrap(admin.from("batches").insert({
      brewery_id: ctx.breweryId, intended_brand_id: intended, recipe_version_id: recipeVersionId, planned_on: "2026-09-01", planned_bbl: 15, brewed_on: brewedOn, created_by: ctx.userId,
    }));
    // Another brand's brew, and a brew of ours that never named a version, change nothing.
    await batch(theirV.id, other.brandId, "2026-09-05");
    await batch(null, brandId, "2026-09-06");
    expect((await cost() as { recipeVersionId: string }).recipeVersionId).not.toBe(theirV.id);
    await batch(v1, brandId, "2026-09-02");
    expect(await cost()).toEqual({ recipeVersionId: v1, costCentsPerBbl: 9000, uncosted: [], unreceived: [] });
  });

  it("costs a never-received material at its typed price, follows a price edit, and lets a receipt replace it", async () => {
    const buyer = await makeStaffCtx(ctx.breweryId, "admin");
    // Bought by the 55 lb bag at $55.00 a bag: $1.00 a lb, and 10 lb per barrel costs $10.00.
    const vienna = { name: "Vienna", category: "malt", baseUom: "lb", purchaseUom: "each", purchaseUomFactor: 55 } as const;
    const { id } = await runCommand("upsert_material", { ...vienna, purchaseUnitCostCents: 5500 }, buyer) as { id: string };
    const other = (await runCommand("create_recipe", { name: "Vienna only", brandId }, brewer)) as { id: string };
    const v = (await runCommand("create_recipe_version", { recipeId: other.id, mashSchedule: [{ name: "Saccharification", kind: "infusion", tempF: 150, minutes: 60 }], brewhouseEfficiency: 0.8, yeastAttenuation: 0.8, ingredients: [{ materialId: id, perBblQty: 10, stage: "mash" }] }, brewer)) as { id: string };
    const row = () => unwrap(admin.from("recipe_version_costs").select("cost_cents_per_bbl, uncosted_material_ids, unreceived_material_ids").eq("recipe_version_id", v.id).single()) as Promise<{ cost_cents_per_bbl: number; uncosted_material_ids: string[]; unreceived_material_ids: string[] }>;
    // Costed, and named as resting on a typed price, not a receipt.
    expect(await row()).toEqual({ cost_cents_per_bbl: 1000, uncosted_material_ids: [], unreceived_material_ids: [id] });
    await runCommand("upsert_material", { ...vienna, id, purchaseUnitCostCents: 6600 }, buyer);
    expect((await row()).cost_cents_per_bbl).toBe(1200);
    // An edit that sends no price keeps it.
    await runCommand("upsert_material", { ...vienna, id }, buyer);
    expect((await row()).cost_cents_per_bbl).toBe(1200);
    // The editor's live preview reads each material's cost per base unit, where it came from, and whether any is on hand.
    const materialCost = async () => (await runCommand("list_material_costs", {}, brewer) as { material_id: string }[]).find((row) => row.material_id === id);
    expect(await materialCost()).toEqual({ material_id: id, unit_cost_cents: 120, from_receipt: false, in_stock: false });
    // A receipt at $2.00 a lb is the cost from then on, and it put stock on hand.
    await receipt(id, 200);
    expect(await materialCost()).toEqual({ material_id: id, unit_cost_cents: 200, from_receipt: true, in_stock: true });
    expect(await row()).toEqual({ cost_cents_per_bbl: 2000, uncosted_material_ids: [], unreceived_material_ids: [] });
  });

  it("costs a typed price with a fraction of a cent unrounded, and rounds the barrel cost once", async () => {
    const buyer = await makeStaffCtx(ctx.breweryId, "admin");
    const { id } = await runCommand("upsert_material", {
      name: "Fictional finings", category: "other", baseUom: "each", purchaseUom: "each", purchaseUomFactor: 1, purchaseUnitCostCents: 8.25,
    }, buyer) as { id: string };
    const [unit] = await unwrap(admin.from("material_unit_costs").select("unit_cost_cents").eq("material_id", id)) as { unit_cost_cents: number }[];
    expect(Number(unit.unit_cost_cents)).toBe(8.25);
    const other = (await runCommand("create_recipe", { name: "Finings only", brandId }, brewer)) as { id: string };
    const v = (await runCommand("create_recipe_version", { recipeId: other.id, mashSchedule: [{ name: "Saccharification", kind: "infusion", tempF: 150, minutes: 60 }], brewhouseEfficiency: 0.8, yeastAttenuation: 0.8, ingredients: [{ materialId: id, perBblQty: 3, stage: "boil", timingMinutes: 10 }] }, brewer)) as { id: string };
    // 3 × 8.25 = 24.75 cents a barrel, which rounds to 25; a price rounded to 8 cents first would give 24.
    const costs = await unwrap(admin.from("recipe_version_costs").select("cost_cents_per_bbl").eq("recipe_version_id", v.id).single()) as { cost_cents_per_bbl: number };
    expect(costs.cost_cents_per_bbl).toBe(25);
  });

  // #2772: a fruited sour's own recipe lists only the fruit; the sour base is in the recipe it starts from.
  it("adds the newest saved copy of the recipe it starts from, and gives no cost while that one is unknown", async () => {
    const fruited = await seedCatalog(ctx.breweryId, { product: "Fruited Sour", sku: "Fruited Sour case" });
    const fruit = await seedMaterial(ctx.breweryId, { name: "Raspberry puree", category: "adjunct" });
    const wheat = await seedMaterial(ctx.breweryId, { name: "Wheat malt", category: "malt" });
    await receipt(fruit, 1525);
    const fruitedCost = () => runCommand("get_brand_recipe_cost", { brandId: fruited.brandId }, ctx);
    const base = await runCommand("create_recipe", { name: "Sour base" }, brewer) as { id: string };
    const saveBase = (ingredients: object[]) => runCommand("create_recipe_version", {
      recipeId: base.id, mashSchedule: [{ name: "Saccharification", kind: "infusion", tempF: 150, minutes: 60 }], brewhouseEfficiency: 0.8, yeastAttenuation: 0.8, ingredients,
    }, brewer);
    const final = await runCommand("create_recipe", { name: "Fruited sour", brandId: fruited.brandId, baseRecipeId: base.id }, brewer) as { id: string };
    const { id: recipeVersionId } = await runCommand("create_recipe_version", { recipeId: final.id, mashSchedule: [], ingredients: [{ materialId: fruit, perBblQty: 1, stage: "fermentation" }] }, brewer) as { id: string };

    // The base has no saved copy: the fruit alone is not the beer's cost.
    expect(await fruitedCost()).toEqual({ recipeVersionId, costCentsPerBbl: null, uncosted: [], unreceived: [] });
    // An ingredient with no price in the base is named, like one in the recipe itself.
    await saveBase([{ materialId: malt, perBblQty: 10, stage: "mash" }, { materialId: wheat, perBblQty: 1, stage: "mash" }]);
    expect(await fruitedCost()).toEqual({ recipeVersionId, costCentsPerBbl: null, uncosted: ["Wheat malt"], unreceived: [] });
    // $36.00 of malt in the base's newest copy and $15.25 of fruit.
    await saveBase([{ materialId: malt, perBblQty: 36, stage: "mash" }]);
    expect(await fruitedCost()).toEqual({ recipeVersionId, costCentsPerBbl: 5125, uncosted: [], unreceived: [] });
    // One unpriced ingredient used in both is named once.
    await saveBase([{ materialId: malt, perBblQty: 36, stage: "mash" }, { materialId: wheat, perBblQty: 1, stage: "mash" }]);
    const both = await runCommand("create_recipe_version", { recipeId: final.id, mashSchedule: [], ingredients: [{ materialId: wheat, perBblQty: 1, stage: "fermentation" }] }, brewer) as { id: string };
    expect(await fruitedCost()).toEqual({ recipeVersionId: both.id, costCentsPerBbl: null, uncosted: ["Wheat malt"], unreceived: [] });
  });

  it("is a Sales and Admin read", async () => {
    for (const role of ["warehouse", "brewer", "taproom", "pricing_manager"] as const) {
      await expect(runCommand("get_brand_recipe_cost", { brandId }, await makeStaffCtx(ctx.breweryId, role)), role).rejects.toMatchObject({ status: 403 });
    }
  });

  it("keeps the cost view inside the brewery: staff see rows, a customer sees none", async () => {
    const mine = await ctx.db.from("recipe_version_costs").select("recipe_version_id").eq("recipe_version_id", v1);
    expect(mine.error).toBeNull();
    expect(mine.data).toHaveLength(1);
    const customer = await seedCustomer(ctx.breweryId);
    const user = await makeCustomerUser(customer.customerId);
    const theirs = await (await asUser(user.email)).from("recipe_version_costs").select("recipe_version_id");
    expect(theirs.error).toBeNull();
    expect(theirs.data).toEqual([]);
  });
});
