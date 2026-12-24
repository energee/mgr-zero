import { describe, expect, it } from "vitest";
import { bblExact, bblFixed, formatVolume, LITERS_PER_BBL, parseVolumeToBbl } from "@/lib/volume";

describe("LITERS_PER_BBL", () => {
  it("is 31 US gallons in liters", () => {
    expect(LITERS_PER_BBL).toBeCloseTo(117.3478, 4);
  });
});

describe("parseVolumeToBbl", () => {
  it("converts supported display units and preserves an empty composed volume", () => {
    expect(parseVolumeToBbl("3968", "oz")).toBe(1);
    expect(parseVolumeToBbl("31", "gal")).toBe(1);
    expect(parseVolumeToBbl("0.5", "bbl")).toBe(0.5);
    expect(parseVolumeToBbl("", "bbl")).toBeUndefined();
  });
});

describe("formatVolume", () => {
  it.each([
    ["0.50000000", "½ bbl"],
    ["0.16666667", "⅙ bbl"],
    ["0.09677419", "3 gal"],
    ["0.01612903", "64 oz"],
    ["0.00403226", "16 oz"],
    ["15", "15 bbl"],
    ["0.3", "0.3 bbl"],
    ["-0.00403226", "−16 oz"],
    ["-15", "−15 bbl"],
    ["0.125", "⅛ bbl"],
    // Below the rounding tolerance: a real figure, never "0 gal".
    ["0.000001", "0.000001 bbl"],
    // Ounces are for containers, so they stop at a gallon: 0.75 bbl is 23.25
    // gallons, which is a whole number of ounces but not a figure anyone reads.
    ["0.75", "0.75 bbl"],
    ["0.07258065", "0.07258065 bbl"],
    // A whole gallon still wins as the larger unit; 120 oz has no whole gallon
    // and sits under the ceiling, so it stays in ounces.
    ["0.03225806", "1 gal"],
    ["0.03024194", "120 oz"],
    // Nothing usable in, a dash out: never a real-looking "0 bbl" or "NaN bbl".
    ["", "—"],
    ["abc", "—"],
    ["   ", "—"],
  ])("formats %s bbl as %s", (bbl, expected) => {
    expect(formatVolume(bbl)).toBe(expected);
  });
});

describe("bblFixed", () => {
  it("states two-decimal barrels, the TTB report precision", () => {
    expect(bblFixed(2)).toBe("2.00 bbl");
    expect(bblFixed(0.875)).toBe("0.88 bbl");
    expect(bblFixed(-1.5)).toBe("-1.50 bbl");
  });
});

it("formatVolume rounds to the digits asked for, keeps keg fractions, and never says −0", () => {
  expect(formatVolume(0.09725806, 3)).toBe("0.097 bbl");
  expect(formatVolume(0.16666667, 3)).toBe("⅙ bbl");
  expect(formatVolume(-0.0000000001)).toBe("0 bbl");
  expect(formatVolume(-3.42025822, 3)).toBe("−3.42 bbl");
});

describe("bblExact", () => {
  it("states barrels up to the given fraction digits with thousands separators", () => {
    expect(bblExact(0.123456, 4)).toBe("0.1235 bbl");
    expect(bblExact(1234.5, 4)).toBe("1,234.5 bbl");
    expect(bblExact(0.12345678, 8)).toBe("0.12345678 bbl");
    expect(bblExact(-0, 8)).toBe("0 bbl");
    expect(bblExact(-0.0001, 3)).toBe("0 bbl");
    expect(bblExact(-1.5, 3)).toBe("-1.5 bbl");
    expect(bblExact(2, 8)).toBe("2 bbl");
  });
});
