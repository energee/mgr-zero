// tests/batch-brand-options.test.ts — which brands the batch page's Brand pick
// offers, mirroring set_batch_brand: any brand until the batch is packaged or
// completed; after that only an empty brand, filled with the one packaged brand.
// Also the Recipe pick (batchRecipeOptions), mirroring set_batch_recipe.
import { describe, expect, it } from "vitest";
import { batchBrandOptions, batchRecipeOptions } from "@/lib/mgr/brew-day-view";

const brands = [{ id: "rong", name: "Rong" }, { id: "pils", name: "Pils" }];
const open = { cancelled_at: null, closed_at: null, intended_brand_id: null };

it("offers every brand on an unpackaged batch, with or without a brand", () => {
  expect(batchBrandOptions(open, [], brands)).toEqual(brands);
  expect(batchBrandOptions({ ...open, intended_brand_id: "pils" }, [], brands)).toEqual(brands);
});

it("offers no pick on a cancelled batch", () => {
  expect(batchBrandOptions({ ...open, cancelled_at: "2026-12-01" }, [], brands)).toBeNull();
});

it("offers only the packaged brand on a packaged or completed batch with no brand", () => {
  expect(batchBrandOptions(open, ["rong"], brands)).toEqual([brands[0]]);
  expect(batchBrandOptions({ ...open, closed_at: "2026-12-01" }, ["rong"], brands)).toEqual([brands[0]]);
});

it("offers no pick once a packaged batch has a brand, was packaged as two, or completed unpackaged", () => {
  expect(batchBrandOptions({ ...open, intended_brand_id: "rong" }, ["rong"], brands)).toBeNull();
  expect(batchBrandOptions(open, ["rong", "pils"], brands)).toBeNull();
  expect(batchBrandOptions({ ...open, closed_at: "2026-12-01" }, [], brands)).toBeNull();
});

// The Recipe pick, mirroring set_batch_recipe: a planned batch (no brew day), or one that started from a transfer
// (get_brew_day's startedFrom, which a brewed batch never has); never a completed or cancelled one.
describe("batchRecipeOptions", () => {
  const recipes = [
    { id: "sour", title: "Sour Base", latest_version_id: "sour-v1", base_recipe_id: null },
    { id: "draft", title: "Draft", latest_version_id: null, base_recipe_id: null },
    { id: "cherry", title: "Cherry Sour", latest_version_id: "cherry-v1", base_recipe_id: "sour" },
  ];
  const brewed = { ...open, brewed_on: "2026-11-20" }, planned = { ...open, brewed_on: null };
  const sour = { value: "sour", label: "Sour Base", versionId: "sour-v1" };
  const started = { label: "Sour Base · B-0203", bbl: 8 };
  it("offers each recipe with a saved version, by title, carrying its latest version", () => {
    expect(batchRecipeOptions(brewed, started, recipes)).toEqual([sour, { value: "cherry", label: "Cherry Sour", versionId: "cherry-v1" }]);
  });
  it("offers a planned batch each recipe that can be brewed, so not one that starts from a base (#2729)", () => {
    expect(batchRecipeOptions(planned, null, recipes)).toEqual([sour]);
    expect(batchRecipeOptions({ ...planned, cancelled_at: "2026-12-01" }, null, recipes)).toBeNull();
  });
  it("offers no pick on a brewed, completed or cancelled batch", () => {
    expect(batchRecipeOptions(brewed, undefined, recipes)).toBeNull();
    expect(batchRecipeOptions({ ...brewed, closed_at: "2026-12-01" }, started, recipes)).toBeNull();
    expect(batchRecipeOptions({ ...brewed, cancelled_at: "2026-12-01" }, started, recipes)).toBeNull();
  });
});
