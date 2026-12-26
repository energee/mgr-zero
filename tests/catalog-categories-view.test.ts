// tests/catalog-categories-view.test.ts — Manage categories refuses a duplicate name in any letter case.
import { describe, expect, it } from "vitest";
import { categoryNameError } from "../lib/mgr/catalog-categories-view";

describe("category name check", () => {
  it("refuses a duplicate name", () => {
    expect(categoryNameError(["IPA", "Stout"], "IPA", "Stout")).toBe("A category named IPA already exists");
  });
  it("refuses a case variant of another category, naming its spelling", () => {
    expect(categoryNameError(["Core", "Seasonal"], " core ")).toBe("A category named Core already exists");
    expect(categoryNameError(["Core", "Seasonal"], "CORE", "Seasonal")).toBe("A category named Core already exists");
  });
  it("allows a new name, and a case-only rename of the same category", () => {
    expect(categoryNameError(["IPA"], "Lager")).toBeUndefined();
    expect(categoryNameError(["Core"], "CORE", "Core")).toBeUndefined();
  });
});
