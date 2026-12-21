import { expect, it } from "vitest";
import { scoreGuideCases } from "../scripts/guide-benchmark";

it("counts missed errors and false corrections separately and keeps incomplete cases in the denominator", () => {
  const score = scoreGuideCases([
    { name: "settings", expected: "incorrect", actual: "incorrect" },
    { name: "settings", expected: "accurate", actual: "incorrect" },
    { name: "menu", expected: "incorrect", actual: "accurate" },
    { name: "menu", expected: "accurate", actual: "accurate" },
    { name: "account", expected: "incorrect", actual: "unresolved" },
    { name: "account", expected: "accurate", actual: "unresolved" },
    { name: "kegs", expected: "incorrect", actual: "accurate" },
    { name: "kegs", expected: "accurate", actual: "accurate" },
  ]);
  expect(score).toEqual({ correct: 3, total: 8, caught: 1, accepted: 2, unsafe: 2, falseCorrections: 1, unresolved: 2 });
});
