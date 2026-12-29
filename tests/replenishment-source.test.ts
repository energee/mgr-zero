// Refreshing suggestions must preserve deliberate edits, including zero and blank.
// Hooks run on plain slots, so the form is called like a function, without a DOM.
import { afterEach, expect, it, vi } from "vitest";
import { beginRecovery, discardRecovery } from "@/lib/commands/recovery";
import type { ReactElement } from "react";

type OrderForm = { reset: () => void; build: () => unknown };
const hooks = vi.hoisted(() => ({
  slots: [] as unknown[], at: 0, form: null as OrderForm | null,
  failure: null as { kind: string } | null, cleanup: undefined as (() => void) | undefined,
}));

afterEach(() => {
  hooks.cleanup?.();
  hooks.slots = [];
  hooks.failure = null;
  vi.unstubAllGlobals();
});
vi.mock("react", async original => ({
  ...await original<typeof import("react")>(),
  useEffect: (effect: () => (() => void) | undefined) => {
    hooks.cleanup?.();
    hooks.cleanup = effect();
  },
  useState: (initial: unknown) => {
    const slot = hooks.at++;
    if (!(slot in hooks.slots)) hooks.slots[slot] = typeof initial === "function" ? initial() : initial;
    return [hooks.slots[slot], (next: unknown) => {
      hooks.slots[slot] = typeof next === "function" ? next(hooks.slots[slot]) : next;
    }];
  },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock("@/lib/brewery-provider", () => ({ useCommandContext: () => ({ actorId: "staff" }) }));
vi.mock("@/lib/commands/use-command-form", () => ({
  useCommandForm: (_name: string, opts: OrderForm) => {
    hooks.form = opts;
    return { error: null, failure: hooks.failure, setError: () => { hooks.failure = null; }, submitting: false, submit: () => {} };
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

it("does not resubmit a possibly committed order after discarding its saved request", () => {
  const records = new Map<string, string>();
  const storage = {
    getItem: (key: string) => records.get(key) ?? null,
    setItem: (key: string, value: string) => records.set(key, value),
    removeItem: (key: string) => records.delete(key),
  };
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("sessionStorage", storage);
  const context = { actorId: "staff" };
  const view = draw({ pils: 1 });
  view.onSource("shed");
  view.onQuantity("pils", "4");
  draw({ pils: 1 });
  const { attempt } = beginRecovery(storage, context, "/replenishment", "create_replenishment_order", hooks.form!.build());
  hooks.failure = { kind: "unknown" };
  draw({ pils: 0 });
  const other = beginRecovery(storage, context, "/replenishment", "set_taproom_par", {});
  discardRecovery(storage, context, other.attempt.requestId);
  expect(draw({ pils: 0 }).qtys.pils).toBe("4");
  discardRecovery(storage, context, attempt.requestId);
  expect(draw({ pils: 0 })).toMatchObject({ fromLocationId: "shed", qtys: { pils: "0" } });
  expect(hooks.form!.build()).toMatchObject({ lines: [] });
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
