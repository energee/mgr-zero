// A recipe's Brand pick lists only the "none" choice and the brands; a new brand is
// made from the "+ Add" button beside the pick, not from an option in the list.
import { describe, expect, it } from "vitest";
import { brandPickOptions } from "@/lib/mgr/labels";

describe("brandPickOptions", () => {
  it("lists the none choice, then each brand by name and alias, and no New brand option", () => {
    expect(brandPickOptions([{ id: "b1", name: "Akko" }, { id: "b2", name: "Dart Frog #7", alias: "Amphibian #7" }], { value: "", label: "No brand yet" })).toEqual([
      { value: "", label: "No brand yet" },
      { value: "b1", label: "Akko" },
      { value: "b2", label: "Dart Frog #7 · Amphibian #7" },
    ]);
  });
});
