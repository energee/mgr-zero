// tests/recipe-gravity.test.ts — pins the one golden example for
// recipeGravity by hand, per lib/recipe-gravity.ts's module comment. No DB.
import { describe, expect, it } from "vitest";
import { gravityBlockers, kettlePointsPerBbl, measuredGravity, platoToSg, potentialPointsPerBbl, recipeGravity, sgToPlato } from "../lib/recipe-gravity";

describe("recipeGravity", () => {
  it("computes OG/FG/ABV for a single mash-stage ingredient (hand-derived golden example)", () => {
    // 10 lb 2-row @ 1.037 potential, 75% brewhouse efficiency, 1 bbl, 75% attenuation.
    //   GU = 10 * (1.037-1)*1000 * 0.75 / 31 = 277.5 / 31 = 8.9516129032258...
    //   OG(SG) = 1 + 8.9516129032258/1000 = 1.0089516129032258
    //   FG(SG) = 1 + (OG-1)*(1-0.75) = 1.0022379032258064
    //   Plato(SG) = max(0, -616.868 + 1111.14*SG - 630.272*SG^2 + 135.997*SG^3)
    //     ogPlato = 2.294056595291295 -> 2.29
    //     fgPlato = 0.5745809755756852 -> 0.57
    //   ABV = 76.08 * (OG - FG) / (1.775 - OG) * (FG / 0.794) = 0.8417 -> 0.84
    const result = recipeGravity({
      brewhouseEfficiency: 0.75,
      yeastAttenuation: 0.75,
      ingredients: [{ perBblQty: 10, extractPotential: 1.037, stage: "mash", unit: "lb" }],
    });

    expect(result?.ogPlato).toBeCloseTo(2.29, 2);
    expect(result?.fgPlato).toBeCloseTo(0.57, 2);
    expect(result?.abv).toBeCloseTo(0.84, 2);
  });

  it.each(["boil", "whirlpool"])("ignores a %s line with no extract potential (hops, finings)", (stage) => {
    const withHops = recipeGravity({
      brewhouseEfficiency: 0.75,
      yeastAttenuation: 0.75,
      ingredients: [
        { perBblQty: 10, extractPotential: 1.037, stage: "mash", unit: "lb" },
        { perBblQty: 1, extractPotential: null, stage, unit: "lb" },
      ],
    });
    const mashOnly = recipeGravity({
      brewhouseEfficiency: 0.75,
      yeastAttenuation: 0.75,
      ingredients: [{ perBblQty: 10, extractPotential: 1.037, stage: "mash", unit: "lb" }],
    });
    expect(withHops).toEqual(mashOnly);
  });

  it("adds a kettle sugar's full extract, outside brewhouse efficiency (hand-derived golden example)", () => {
    // 10 lb/bbl malt @ 1.037, 75% efficiency, plus 2 lb/bbl kettle sugar @ 1.044 at boil:
    //   mash  = 10 * 37 / 31 = 11.935 pts * 0.75 = 8.952
    //   sugar =  2 * 44 / 31 =  2.839 pts, all of it: it dissolves in the kettle
    //   OG(SG) = 1 + (8.952 + 2.839) / 1000 = 1.011790
    const result = recipeGravity({
      brewhouseEfficiency: 0.75,
      yeastAttenuation: 0.75,
      ingredients: [
        { perBblQty: 10, extractPotential: 1.037, stage: "mash", unit: "lb" },
        { perBblQty: 2, extractPotential: 1.044, stage: "boil", unit: "lb" },
      ],
    })!;
    expect(platoToSg(result.ogPlato)).toBeCloseTo(1.01179, 4);
    expect(result.ogPlato).toBeCloseTo(sgToPlato(1 + (10 * 37 / 31 * 0.75 + 2 * 44 / 31) / 1000), 9);
  });

  it("predicts the same OG, FG and ABV for sugar at boil or whirlpool, converting mass to pounds", () => {
    const gravity = (stage: string, perBblQty: number, unit: string) => recipeGravity({ brewhouseEfficiency: 0.75, yeastAttenuation: 0.75,
      ingredients: [{ perBblQty: 10, extractPotential: 1.037, stage: "mash", unit: "lb" }, { perBblQty, extractPotential: 1.044, stage, unit }] });
    const boil = gravity("boil", 2, "lb");
    expect(gravity("boil", 32, "oz")).toEqual(boil);
    expect(gravity("whirlpool", 2, "lb")).toEqual(boil);
    expect(gravity("whirlpool", 32, "oz")).toEqual(boil);
  });

  it("predicts nothing when a kettle sugar is not stocked by mass (#540)", () => {
    for (const unit of ["gal", "each"]) {
      expect(recipeGravity({ brewhouseEfficiency: 0.75, yeastAttenuation: 0.75,
        ingredients: [
          { perBblQty: 10, extractPotential: 1.037, stage: "mash", unit: "lb" },
          { perBblQty: 1, extractPotential: 1.044, stage: "boil", unit },
        ] })).toBeNull();
    }
  });

  it("ignores extract added after knockout", () => {
    const mashOnly = recipeGravity({ brewhouseEfficiency: 0.75, yeastAttenuation: 0.75,
      ingredients: [{ perBblQty: 10, extractPotential: 1.037, stage: "mash", unit: "lb" }] });
    for (const stage of ["fermentation", "dry_hop", "packaging"]) {
      expect(recipeGravity({ brewhouseEfficiency: 0.75, yeastAttenuation: 0.75,
        ingredients: [{ perBblQty: 10, extractPotential: 1.037, stage: "mash", unit: "lb" }, { perBblQty: 2, extractPotential: 1.044, stage, unit: "gal" }] })).toEqual(mashOnly);
    }
  });

  // #430: nothing wrote materials.extract_potential, so every recipe printed
  // "Predicted: OG 0.0 °P" — a prediction built on missing data. No answer
  // (null) is what the caller hides; a partial or empty bill never predicts.
  it("predicts nothing (null, not 0) without a mash line, even with a kettle sugar", () => {
    expect(recipeGravity({ brewhouseEfficiency: 0.75, yeastAttenuation: 0.75, ingredients: [] })).toBeNull();
    expect(recipeGravity({
      brewhouseEfficiency: 0.75, yeastAttenuation: 0.75,
      ingredients: [{ perBblQty: 1, extractPotential: 1.05, stage: "boil", unit: "lb" }],
    })).toBeNull();
  });

  it("predicts nothing while any mash ingredient lacks an extract potential", () => {
    // extract_snapshot is null in SQL whenever the material never had a
    // potential typed on it. Skipping it would under-predict OG with no sign
    // of it, so there is no prediction until every mash ingredient has one.
    for (const missing of [null, undefined]) {
      expect(recipeGravity({
        brewhouseEfficiency: 0.75, yeastAttenuation: 0.75,
        ingredients: [
          { perBblQty: 10, extractPotential: 1.037, stage: "mash", unit: "lb" },
          { perBblQty: 5, extractPotential: missing, stage: "mash", unit: "lb" },
        ],
      })).toBeNull();
    }
  });

  it("converts each mash ingredient's base unit to pounds before PPG applies (#540)", () => {
    const inLb = recipeGravity({ brewhouseEfficiency: 0.75, yeastAttenuation: 0.75,
      ingredients: [{ perBblQty: 10, extractPotential: 1.037, stage: "mash", unit: "lb" }] })!;
    for (const [qty, unit] of [[10 / 2.20462, "kg"], [160, "oz"], [10 * 453.592, "g"]] as const) {
      const other = recipeGravity({ brewhouseEfficiency: 0.75, yeastAttenuation: 0.75,
        ingredients: [{ perBblQty: qty, extractPotential: 1.037, stage: "mash", unit }] })!;
      expect(other.ogPlato).toBeCloseTo(inLb.ogPlato, 3);
    }
  });

  it("predicts nothing when a mash ingredient is not stocked by mass (#540)", () => {
    for (const unit of ["gal", "l", "ml", "each", undefined]) {
      expect(recipeGravity({ brewhouseEfficiency: 0.75, yeastAttenuation: 0.75,
        ingredients: [
          { perBblQty: 10, extractPotential: 1.037, stage: "mash", unit: "lb" },
          { perBblQty: 1, extractPotential: 1.04, stage: "mash", unit },
        ] })).toBeNull();
    }
  });
});

// QW3: the recipe page says why a prediction is missing, so it needs the
// reasons, not only recipeGravity's null. Index is the line's position in the
// input array, so the page can point at the row.
describe("gravityBlockers", () => {
  const boil = { perBblQty: 1, extractPotential: null, stage: "boil", unit: "gal" };
  const malt = { perBblQty: 10, extractPotential: 1.037, stage: "mash", unit: "lb" };
  const gravity = (ingredients: Parameters<typeof gravityBlockers>[0]) =>
    recipeGravity({ brewhouseEfficiency: 0.75, yeastAttenuation: 0.75, ingredients });

  it("names a mash line with no extract potential", () => {
    const ingredients = [malt, boil, { ...malt, extractPotential: null }];
    expect(gravityBlockers(ingredients)).toEqual([{ index: 2, reason: "no_extract" }]);
    expect(gravity(ingredients)).toBeNull();
  });

  it("names a mash line stocked by volume", () => {
    const ingredients = [{ ...malt, unit: "gal" }, malt];
    expect(gravityBlockers(ingredients)).toEqual([{ index: 0, reason: "no_weight" }]);
    expect(gravity(ingredients)).toBeNull();
  });

  it("names both reasons on one line", () => {
    const ingredients = [malt, { ...malt, extractPotential: undefined, unit: "each" }];
    expect(gravityBlockers(ingredients)).toEqual([
      { index: 1, reason: "no_extract" },
      { index: 1, reason: "no_weight" },
    ]);
    expect(gravity(ingredients)).toBeNull();
  });

  it("is empty when every mash line is predictable, and ignores boil lines with no extract", () => {
    const ingredients = [malt, boil];
    expect(gravityBlockers(ingredients)).toEqual([]);
    expect(gravity(ingredients)).not.toBeNull();
  });

  it.each(["boil", "whirlpool"])("names a %s sugar stocked by volume", (stage) => {
    const ingredients = [malt, { ...boil, stage, extractPotential: 1.044 }];
    expect(gravityBlockers(ingredients)).toEqual([{ index: 1, reason: "no_weight" }]);
    expect(gravity(ingredients)).toBeNull();
  });
});

describe("kettlePointsPerBbl", () => {
  it("adds full boil and whirlpool points once each, excluding hops and mash lines", () => {
    expect(kettlePointsPerBbl([
      { perBblQty: 62, extractPotential: 1.037, stage: "mash", unit: "lb" },
      { perBblQty: 2, extractPotential: 1.044, stage: "boil", unit: "lb" },
      { perBblQty: 1, extractPotential: null, stage: "boil", unit: "lb" },
      { perBblQty: 3, extractPotential: 1.044, stage: "whirlpool", unit: "lb" },
    ])).toBeCloseTo((5 * 44) / 31, 9);
    expect(kettlePointsPerBbl([])).toBe(0);
  });
});

describe("potentialPointsPerBbl", () => {
  it("is the mash bill's points per barrel at 100% efficiency", () => {
    // 62 lb at 1.037: 62 * 37 / 31 = 74 points. Hops carry none; 16 oz is one pound.
    expect(potentialPointsPerBbl([
      { perBblQty: 62, extractPotential: 1.037, stage: "mash", unit: "lb" },
      { perBblQty: 1, extractPotential: null, stage: "boil", unit: "lb" },
    ])).toBeCloseTo(74, 6);
    expect(potentialPointsPerBbl([{ perBblQty: 992, extractPotential: 1.037, stage: "mash", unit: "oz" }])).toBeCloseTo(74, 6);
  });

  it("is null with no mash line or any blocked line, as recipeGravity is", () => {
    expect(potentialPointsPerBbl([])).toBeNull();
    expect(potentialPointsPerBbl([{ perBblQty: 62, extractPotential: null, stage: "mash", unit: "lb" }])).toBeNull();
    expect(potentialPointsPerBbl([{ perBblQty: 2, extractPotential: 1.037, stage: "mash", unit: "gal" }])).toBeNull();
  });
});

describe("measuredGravity", () => {
  const potential = 74;

  it("reads a short knockout at its true efficiency: 28.5 of 30 bbl at 72%", () => {
    // The grain for 30 bbl at 72% lands in 28.5 bbl of wort, so the OG runs high.
    const ogSg = 1 + (potential * 30 * 0.72) / 28.5 / 1000;
    const measured = measuredGravity({ ogPlato: sgToPlato(ogSg), fgPlato: null, potentialPointsPerBbl: potential, kettlePointsPerBbl: 0, plannedBbl: 30, knockoutBbl: 28.5 });
    // sgToPlato and platoToSg are approximations of each other, so the round trip costs a little.
    expect(measured.brewhouseEfficiency).toBeCloseTo(0.72, 2);
  });

  it("reads the grain's efficiency with a kettle sugar in the OG: 72%, not the sugar's share", () => {
    // 74 grain points at 72% plus 5 sugar points, all of them, over 30 planned and 30 knocked out.
    const sugar = 5;
    const ogSg = 1 + (potential * 0.72 + sugar) / 1000;
    const measured = measuredGravity({ ogPlato: sgToPlato(ogSg), fgPlato: null, potentialPointsPerBbl: potential, kettlePointsPerBbl: sugar, plannedBbl: 30, knockoutBbl: 30 });
    expect(measured.brewhouseEfficiency).toBeCloseTo(0.72, 2);
  });

  it("computes ABV and apparent attenuation in SG", () => {
    const measured = measuredGravity({ ogPlato: 14.8, fgPlato: 3.5, potentialPointsPerBbl: null, kettlePointsPerBbl: 0, plannedBbl: 30, knockoutBbl: null });
    const [og, fg] = [platoToSg(14.8), platoToSg(3.5)];
    expect(measured.abv).toBeCloseTo(76.08 * (og - fg) / (1.775 - og) * (fg / 0.794), 6);
    expect(measured.apparentAttenuation).toBeCloseTo((og - fg) / (og - 1), 6);
  });

  it("uses the high-gravity ABV formula, which the short (OG - FG) * 131.25 form understates as beer gets stronger", () => {
    const abv = (ogPlato: number, fgPlato: number) => measuredGravity({ ogPlato, fgPlato, potentialPointsPerBbl: null, kettlePointsPerBbl: 0, plannedBbl: 22, knockoutBbl: null }).abv;
    // A double IPA from 20.3 °P finishing at 5.5 °P is about 8.9%, where the short form says 8.2%.
    expect(abv(20.3, 5.5)).toBeCloseTo(8.88, 1);
    // An IPA from 15.7 °P finishing at 3.3 °P is about 7.0%, where the short form says 6.7%.
    expect(abv(15.7, 3.3)).toBeCloseTo(7.0, 1);
  });

  it("keeps ABV under 20 from Plato inputs (v1 read Plato as SG and printed about 1508)", () => {
    expect(measuredGravity({ ogPlato: 14.8, fgPlato: 3.3, potentialPointsPerBbl: null, kettlePointsPerBbl: 0, plannedBbl: 30, knockoutBbl: null }).abv).toBeLessThan(20);
  });

  it("a null FG nulls ABV and attenuation and keeps efficiency", () => {
    expect(measuredGravity({ ogPlato: 14.8, fgPlato: null, potentialPointsPerBbl: potential, kettlePointsPerBbl: 0, plannedBbl: 30, knockoutBbl: 30 })).toEqual({
      abv: null, apparentAttenuation: null, brewhouseEfficiency: expect.any(Number),
    });
  });

  it("a null OG nulls every metric, never 0", () => {
    expect(measuredGravity({ ogPlato: null, fgPlato: null, potentialPointsPerBbl: potential, kettlePointsPerBbl: 0, plannedBbl: 30, knockoutBbl: 30 })).toEqual({
      abv: null, apparentAttenuation: null, brewhouseEfficiency: null,
    });
  });

  it("a null knockout or a null or zero potential nulls efficiency", () => {
    const input = { ogPlato: 14.8, fgPlato: 3.5, kettlePointsPerBbl: 0, plannedBbl: 30 };
    expect(measuredGravity({ ...input, potentialPointsPerBbl: potential, knockoutBbl: null }).brewhouseEfficiency).toBeNull();
    expect(measuredGravity({ ...input, potentialPointsPerBbl: null, knockoutBbl: 30 }).brewhouseEfficiency).toBeNull();
    // A rice-hull-only bill bears no extract: dividing by it would print Infinity.
    expect(measuredGravity({ ...input, potentialPointsPerBbl: 0, knockoutBbl: 30 }).brewhouseEfficiency).toBeNull();
  });

  it("an OG of water has no attenuation rather than a division by zero", () => {
    expect(measuredGravity({ ogPlato: 0, fgPlato: 0, potentialPointsPerBbl: null, kettlePointsPerBbl: 0, plannedBbl: 30, knockoutBbl: null }).apparentAttenuation).toBeNull();
  });
});
