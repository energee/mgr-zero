// tests/catalog-categories-view.test.ts — adding a category refuses a duplicate name in any letter case.
import { describe, expect, it } from "vitest";
import { categoryNameError } from "../lib/mgr/catalog-categories-view";

describe("category name check", () => {
  it("refuses a duplicate name", () => {
    expect(categoryNameError(["IPA", "Stout"], "IPA")).toBe("A category named IPA already exists");
  });
  it("refuses a case variant of a category, naming its spelling", () => {
    expect(categoryNameError(["Core", "Seasonal"], " core ")).toBe("A category named Core already exists");
  });
  it("allows a new name", () => {
    expect(categoryNameError(["IPA"], "Lager")).toBeUndefined();
  });
});
