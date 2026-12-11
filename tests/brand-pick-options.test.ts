// A recipe's Brand pick: New brand… sits right after the "none" choice, so it is
// reachable without scrolling past every brand (UX sweep 2026-12-10).
import { describe, expect, it } from "vitest";
import { brandPickOptions, NEW_BRAND_OPTION } from "@/lib/mgr/labels";

const brands = [{ id: "b1", name: "Akko" }, { id: "b2", name: "Dart Frog #7", alias: "Amphibian #7" }];

describe("brandPickOptions", () => {
  it("puts New brand… right after the none choice, then the brands", () => {
    expect(brandPickOptions(brands, { value: "", label: "No brand yet" }, true)).toEqual([
      { value: "", label: "No brand yet" },
      NEW_BRAND_OPTION,
      { value: "b1", label: "Akko" },
      { value: "b2", label: "Dart Frog #7 · Amphibian #7" },
    ]);
  });

  it("leaves New brand… out when the person may not create a brand", () => {
    expect(brandPickOptions(brands, { value: "none", label: "Not decided" }, false).map((o) => o.label))
      .toEqual(["Not decided", "Akko", "Dart Frog #7 · Amphibian #7"]);
  });
});
