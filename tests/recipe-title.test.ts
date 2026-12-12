// tests/recipe-title.test.ts — a recipe linked to a brand is titled by the
// brand (its name with alias), and the recipe's own name becomes a description
// shown only when it says something the brand's name and alias do not.
import { describe, expect, it } from "vitest";
import { recipeDescription, recipeTitle } from "@/lib/mgr/labels";

const treeNewt = { name: "Tree Newt #7", alias: "Pond Series #7" };

describe("recipeTitle", () => {
  it("is the brand's name with alias when the recipe brews one", () => {
    expect(recipeTitle({ name: "Pond Series #7", brand: treeNewt })).toBe("Tree Newt #7 · Pond Series #7");
    expect(recipeTitle({ name: null, brand: { name: "Pils", alias: null } })).toBe("Pils");
  });

  it("is the recipe's own name without a brand", () => {
    expect(recipeTitle({ name: "Test hazy", brand: null })).toBe("Test hazy");
  });
});

describe("recipeDescription", () => {
  it("is the recipe's name when it differs from the brand's name and alias", () => {
    expect(recipeDescription({ name: "Pond test 2", brand: treeNewt })).toBe("Pond test 2");
  });

  it("is null when the name repeats the brand's name or alias, ignoring case and spaces", () => {
    expect(recipeDescription({ name: "Pond Series #7", brand: treeNewt })).toBeNull();
    expect(recipeDescription({ name: " tree newt #7 ", brand: treeNewt })).toBeNull();
  });

  it("is null with no name, and without a brand, where the name is already the title", () => {
    expect(recipeDescription({ name: null, brand: treeNewt })).toBeNull();
    expect(recipeDescription({ name: "  ", brand: treeNewt })).toBeNull();
    expect(recipeDescription({ name: "Test hazy", brand: null })).toBeNull();
  });
});
