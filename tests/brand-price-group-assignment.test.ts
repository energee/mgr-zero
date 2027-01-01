import type * as React from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { E } from "@/components/mgr/e";
import { UNPRICED } from "@/lib/mgr/brand-view";
import { useCommandForm } from "@/lib/commands/use-command-form";
import { BrandPriceGroupAssignment } from "@/app/(app)/catalog/brand-price-group-assignment";

// Keep the dialog mounted across page refreshes and successive assignments.
const hooks = vi.hoisted(() => ({ at: 0, cells: [] as unknown[] }));
vi.mock("react", async original => ({
  ...await original<typeof React>(),
  useState(initial: unknown) {
    const index = hooks.at++;
    if (!(index in hooks.cells)) hooks.cells[index] = initial;
    return [hooks.cells[index], (value: unknown) => { hooks.cells[index] = value; }];
  },
}));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandForm: vi.fn(() => ({})) }));
const brand = vi.spyOn(E, "searchPick");
const group = vi.spyOn(E, "pick");
const lager = (price_group_id: string | null) => ({ id: "lager", name: "Example Lager", price_group_id });
function draw(brands: React.ComponentProps<typeof BrandPriceGroupAssignment>["brands"]) {
  hooks.at = 0;
  BrandPriceGroupAssignment({ brands, groups: [] });
  return {
    ...vi.mocked(useCommandForm).mock.lastCall![1],
    selectBrand: brand.mock.lastCall![3]!.onChange!,
    selectGroup: group.mock.lastCall![3]!.onChange!,
    shownGroup: group.mock.lastCall![1],
  };
}
beforeEach(() => { hooks.cells = []; });

it.each([null, "A"])("keeps the reviewed group %s and the typed choice across refreshed props", original => {
  const page = [lager(original)];
  draw(page).selectBrand("lager");
  draw(page).selectGroup("C");
  const refreshed = [lager("B")];
  const input = draw(refreshed).build();
  expect(input).toEqual({ brandId: "lager", priceGroupId: "C", expected: { price_group_id: original } });
  expect(draw(refreshed).shownGroup).toBe("C");
});

it.each(["B", null])("starts an immediate second assignment from the successful save of %s until refresh", saved => {
  const page = [lager("A")];
  draw(page).selectBrand("lager");
  draw(page).selectGroup(saved ?? UNPRICED);
  const form = draw(page);
  form.onSuccess?.(lager(saved));
  form.reset();
  draw(page).selectBrand("lager");
  const reopened = draw(page);
  expect(reopened.shownGroup).toBe(saved ?? UNPRICED);
  reopened.selectGroup("C");
  expect(draw(page).build()).toEqual({ brandId: "lager", priceGroupId: "C", expected: { price_group_id: saved } });
  const refreshed = [lager("D")];
  draw(refreshed).reset();
  draw(refreshed).selectBrand("lager");
  expect(draw(refreshed).build()).toMatchObject({ expected: { price_group_id: "D" } });
});
