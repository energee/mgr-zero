// tests/replenishment-source.test.ts — new suggestions refill Transfer qty and leave the chosen source alone.
// Hooks run on plain slots, so the form is called like a function, without a DOM.
import { expect, it, vi } from "vitest";
import type { ReactElement } from "react";

const hooks = vi.hoisted(() => ({ slots: [] as unknown[], at: 0, changed: false }));
vi.mock("react", async original => ({
  ...await original<typeof import("react")>(),
  useState: (initial: unknown) => {
    const slot = hooks.at++;
    if (!(slot in hooks.slots)) hooks.slots[slot] = typeof initial === "function" ? initial() : initial;
    return [hooks.slots[slot], (next: unknown) => { hooks.slots[slot] = next; hooks.changed = true; }];
  },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandForm: () => ({ error: null, submitting: false, submit: () => {} }) }));
import { ReplenishForm } from "@/app/(app)/replenishment/replenish-form";

function draw(onOrder: number, suggested: number) {
  let view: ReactElement<{ fromLocationId: string; qtys: Record<string, string>; onSource: (id: string) => void }>;
  do {
    hooks.at = 0; hooks.changed = false;
    view = ReplenishForm({ skus: [], workHrefs: {}, model: { locationId: "tap", locationName: "Taproom", locations: [], allocations: [], shortfalls: [], canEdit: false,
      sources: [{ id: "main", name: "Main" }, { id: "shed", name: "Shed" }], suggestions: [{ skuId: "pils", sku: "Pils · Case", par: 6, onHand: 0, onOrder, suggested }] } }) as typeof view;
  } while (hooks.changed);
  return view.props;
}

it("keeps the chosen source when an order changes the suggestions", () => {
  draw(0, 6).onSource("shed");
  expect(draw(0, 6)).toMatchObject({ fromLocationId: "shed", qtys: { pils: "6" } });
  expect(draw(4, 2)).toMatchObject({ fromLocationId: "shed", qtys: { pils: "2" } });
});
