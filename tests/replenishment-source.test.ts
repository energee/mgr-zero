// Refreshing suggestions must preserve deliberate edits, including zero and blank.
// Hooks run on plain slots, so the form is called like a function, without a DOM.
import { beforeEach, expect, it, vi } from "vitest";
import type { ReactElement } from "react";

type OrderForm = { reset: () => void; build: () => unknown };
const hooks = vi.hoisted(() => ({ slots: [] as unknown[], at: 0, form: null as OrderForm | null }));

beforeEach(() => { hooks.slots = []; });
vi.mock("react", async original => ({
  ...await original<typeof import("react")>(),
  useState: (initial: unknown) => {
    const slot = hooks.at++;
    if (!(slot in hooks.slots)) hooks.slots[slot] = typeof initial === "function" ? initial() : initial;
    return [hooks.slots[slot], (next: unknown) => {
      hooks.slots[slot] = typeof next === "function" ? next(hooks.slots[slot]) : next;
    }];
  },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock("@/lib/commands/use-command-form", () => ({
  useCommandForm: (_name: string, opts: OrderForm) => {
    hooks.form = opts;
    return { error: null, submitting: false, submit: () => {} };
  },
}));
import { ReplenishForm } from "@/app/(app)/replenishment/replenish-form";

function draw(suggested: Record<string, number>) {
  hooks.at = 0;
  const view = ReplenishForm({ skus: [], workHrefs: {}, model: {
    locationId: "tap", locationName: "Taproom", locations: [], allocations: [], shortfalls: [], canEdit: true,
    sources: [{ id: "main", name: "Main" }, { id: "shed", name: "Shed" }],
    suggestions: Object.entries(suggested).map(([skuId, qty]) => ({ skuId, sku: skuId, par: qty, onHand: 0, onOrder: 0, suggested: qty })),
  } }) as ReactElement<{
    fromLocationId: string; qtys: Record<string, string>;
    onSource: (id: string) => void; onQuantity: (skuId: string, qty: string) => void;
  }>;
  return view.props;
}

it("keeps the chosen source when an order changes the suggestions", () => {
  draw({ pils: 6 }).onSource("shed");
  expect(draw({ pils: 6 })).toMatchObject({ fromLocationId: "shed", qtys: { pils: "6" } });
  expect(draw({ pils: 2 })).toMatchObject({ fromLocationId: "shed", qtys: { pils: "2" } });
});

it("keeps edits across par changes, sends only current positive rows and resets after creation", () => {
  const form = draw({ pils: 1, porter: 8, ipa: 3, stout: 5 });
  form.onQuantity("pils", "4");
  form.onQuantity("porter", "0");
  form.onQuantity("ipa", "");
  const updated = { pils: 1, porter: 8, ipa: 3, stout: 2, saison: 1 };
  expect(draw(updated).qtys).toEqual({ pils: "4", porter: "0", ipa: "", stout: "2", saison: "1" });
  expect(draw({ porter: 8, ipa: 3, stout: 2 }).qtys).toEqual({ porter: "0", ipa: "", stout: "2" });
  expect(hooks.form!.build()).toMatchObject({ lines: [{ skuId: "stout", qty: 2 }] });
  hooks.form!.reset();
  expect(draw({ porter: 8, ipa: 3, stout: 0 }).qtys).toEqual({ porter: "8", ipa: "3", stout: "0" });
});
