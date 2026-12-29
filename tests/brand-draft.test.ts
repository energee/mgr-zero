import { expect, it } from "vitest";
import { brandDraftKey, readBrandDraft } from "@/lib/mgr/brand-draft";

const brand = { name: "Sunrise", alias: "#15", style: "Pale ale", abv: "5.", description: "Dry", category: "Core", priceGroupId: "west", hops: "Mosaic" };

it("keeps the typed text without recreating a removed group or a renamed category", () => {
  const saved = JSON.stringify(brand);
  const groups = [{ id: "new" }, { id: "west" }];
  expect(readBrandDraft(saved, groups, ["Core"])).toEqual(brand);
  expect(readBrandDraft(saved, [{ id: "new" }], ["Core"])).toEqual({ ...brand, priceGroupId: "" });
  expect(readBrandDraft(saved, groups, ["Seasonal"])).toEqual({ ...brand, category: "" });
  expect(readBrandDraft(null, [], [])).toBeNull();
  expect(() => readBrandDraft(JSON.stringify({ ...brand, abv: 5 }), [], [])).toThrow();
});

it("does not restore a colleague’s draft or the same user’s draft at another brewery", () => {
  const kept = new Map([[brandDraftKey({ actorId: "a", breweryId: "one" }), JSON.stringify(brand)]]);
  for (const context of [{ actorId: "b", breweryId: "one" }, { actorId: "a", breweryId: "two" }]) {
    expect(readBrandDraft(kept.get(brandDraftKey(context)) ?? null, [], [])).toBeNull();
  }
});
