// tests/batch-brand-options.test.ts — which brands the batch page's Brand pick
// offers, mirroring set_batch_brand: any brand until the batch is packaged or
// completed; after that only an empty brand, filled with the one packaged brand.
import { expect, it } from "vitest";
import { batchBrandOptions } from "@/lib/mgr/brew-day-view";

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
