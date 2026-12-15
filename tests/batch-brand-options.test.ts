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

// The Recipe pick, mirroring set_batch_recipe: only a batch that started from a transfer (get_brew_day's startedFrom,
// which a brewed batch never has) and is not completed or cancelled; it offers the recipes with a saved version.
describe("batchRecipeOptions", () => {
  const recipes = [
    { id: "sour", title: "Sour Base", latest_version_id: "sour-v1" },
    { id: "draft", title: "Draft", latest_version_id: null },
  ];
  const started = { label: "Sour Base · B-0203", bbl: 8 };
  it("offers each recipe with a saved version, by title, carrying its latest version", () => {
    expect(batchRecipeOptions(open, started, recipes)).toEqual([{ value: "sour", label: "Sour Base", versionId: "sour-v1" }]);
  });
  it("offers no pick on a brewed, completed or cancelled batch", () => {
    expect(batchRecipeOptions(open, undefined, recipes)).toBeNull();
    expect(batchRecipeOptions({ ...open, closed_at: "2026-12-01" }, started, recipes)).toBeNull();
    expect(batchRecipeOptions({ ...open, cancelled_at: "2026-12-01" }, started, recipes)).toBeNull();
  });
});
