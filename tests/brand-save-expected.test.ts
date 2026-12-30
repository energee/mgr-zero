// tests/brand-save-expected.test.ts — Save brand sends the values its fields were filled from (#2733). The page
// refreshes after a Sells as switch or a compliance save without refilling the fields, so the newer brand it then
// holds must not be what the save is compared with.
import { beforeEach, expect, it, vi } from "vitest";
import type * as ReactModule from "react";
import type { ReactElement } from "react";

const h = vi.hoisted(() => ({ cells: [] as unknown[], at: 0, run: vi.fn(), push: vi.fn() }));
vi.mock("react", async importOriginal => ({
  ...await importOriginal<typeof ReactModule>(),
  useEffect: vi.fn(),
  // State kept between draws of one page.
  useState: (initial: unknown) => {
    const i = h.at++;
    if (!(i in h.cells)) h.cells[i] = typeof initial === "function" ? (initial as () => unknown)() : initial;
    return [h.cells[i], (next: unknown) => { h.cells[i] = typeof next === "function" ? next(h.cells[i]) : next; }];
  },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push }) }));
vi.mock("@/lib/brewery-provider", () => ({ useCommandContext: () => ({ actorId: "actor", breweryId: "brewery" }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));
vi.mock("@/components/mgr/similar-names", () => ({ useSimilarNames: () => ({ check() {}, note: null }) }));
vi.mock("@/lib/commands/use-command-form", async importOriginal => ({
  ...await importOriginal<object>(),
  useCommandAction: () => ({ busy: false, error: null, fieldErrors: {}, run: h.run }),
}));
import { BrandPage } from "@/app/(app)/catalog/brands/[id]/brand-page";
import { BrandView } from "@/components/mgr/views/brand";

type Props = Parameters<typeof BrandPage>[0];
const saved = { name: "Hazy", alias: null, style_id: "s1", abv: 6.2, description: null, category: "Core", price_group_id: "core", hops: null };
const brand = { ...saved, id: "b1", styles: { name: "IPA" }, skus: [], pours: [] };
const page = { styles: [], categories: ["Core"], priceGroups: [], compliance: undefined, cost: undefined, pools: [], canSell: true, canManageFormats: true, canPrice: true, today: "2026-12-29" } as Partial<Props>;

function draw(now: object | null = brand, canAssignPriceGroup = true) {
  h.at = 0;
  const form = BrandPage({ ...page, canAssignPriceGroup, brand: now } as Props) as ReactElement<{ onSubmit: (event: unknown) => void; children: (ReactElement | null)[] }>;
  const view = form.props.children.find(child => child?.type === BrandView)!.props as Parameters<typeof BrandView>[0];
  return {
    description: view.controls!.description as (value: string) => void,
    name: view.controls!.name as (value: string) => void,
    categories: (view.categoryAction as ReactElement<{ onSave: (name: string, previousName?: string) => void }>).props,
    save: () => { form.props.onSubmit({ preventDefault() {} }); return h.run.mock.calls.at(-1)!; },
  };
}
const answered = (call: unknown[], row: object) => (call[2] as (row: object) => void)(row);
beforeEach(() => { h.cells = []; h.run.mockReset(); });

it("compares with the values the fields were filled from after the page refreshes onto someone else's change", () => {
  draw().description("Juicy");
  const [command, input] = draw({ ...brand, price_group_id: "seasonal", skus: [] }).save();
  expect(command).toBe("upsert_brand");
  expect(input).toMatchObject({ id: "b1", priceGroupId: "core", description: "Juicy", expected: saved });
});

it("compares a second save with what the first one saved, and follows its own category rename", () => {
  const row = { ...brand, description: "Juicy" };
  answered(draw().save(), row);
  expect(draw().save()[1]).toMatchObject({ expected: { ...saved, description: "Juicy" } });
  draw().categories.onSave("Year round", "Core");
  answered(h.run.mock.calls.at(-1)!, {});
  expect(draw().save()[1]).toMatchObject({ category: "Year round", expected: { ...saved, description: "Juicy", category: "Year round" } });
});

it("sends no price group for a role that cannot assign one, and still compares it", () => {
  const input = draw(brand, false).save()[1];
  expect(input).toMatchObject({ priceGroupId: undefined, expected: saved });
});

it("a new beer has nothing to compare with", () => {
  draw(null).name("Pils");
  expect(draw(null).save()[1]).toMatchObject({ name: "Pils", expected: undefined });
});
