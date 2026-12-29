import { describe, expect, it } from "vitest";
import { materialPickOptions } from "@/lib/mgr/materials-view";

const materials = [
  { id: "can", name: "Blank cans", category: "packaging" },
  { id: "other", name: "Other material", category: "other" },
  { id: "yeast", name: "House yeast", category: "yeast" },
  { id: "hop-z", name: "Z hop", category: "hop" },
  { id: "salt", name: "Gypsum", category: "chemical" },
  { id: "malt", name: "Pale malt", category: "malt" },
  { id: "fruit", name: "Fruit", category: "adjunct" },
  { id: "hop-a", name: "A hop", category: "hop" },
  { id: "unknown", name: "Unclassified" },
];

describe("material pick order", () => {
  it.each([
    ["ingredient", ["malt", "hop-a", "hop-z", "yeast", "fruit", "salt", "other", "unknown", "can"]],
    ["water", ["salt", "malt", "hop-a", "hop-z", "yeast", "fruit", "other", "unknown", "can"]],
    ["dry_hop", ["hop-a", "hop-z", "malt", "yeast", "fruit", "salt", "other", "unknown", "can"]],
    ["fermentation", ["yeast", "fruit", "malt", "hop-a", "hop-z", "salt", "other", "unknown", "can"]],
    ["other", ["malt", "hop-a", "hop-z", "yeast", "fruit", "salt", "other", "unknown", "can"]],
  ] as const)("keeps every material, with likely kinds first and packaging last for %s", (use, expected) => {
    const before = materials.map(material => material.id);
    expect(materialPickOptions(materials, use).map(option => option.value)).toEqual(expected);
    expect(materials.map(material => material.id)).toEqual(before);
  });

  it("labels each known kind for searching without inventing an unknown kind", () => {
    const options = materialPickOptions(materials, "water");
    expect(options.find(option => option.value === "salt")?.label).toBe("Gypsum · chemical");
    expect(options.find(option => option.value === "can")?.label).toBe("Blank cans · packaging");
    expect(options.find(option => option.value === "unknown")?.label).toBe("Unclassified");
  });
});
