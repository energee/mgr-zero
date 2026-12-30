// tests/edit-draft-pickup.test.ts — Edit draft sends Pickup only when it was changed there (#2756). The order page
// has its own Pickup switch, so sending the value this page opened on would turn that change back.
import { beforeEach, expect, it, vi } from "vitest";
import type * as ReactModule from "react";
import type { ReactElement } from "react";

const h = vi.hoisted(() => ({ cells: [] as unknown[], at: 0 }));
vi.mock("react", async importOriginal => ({
  ...await importOriginal<typeof ReactModule>(),
  // State kept between draws of one form.
  useState: (initial: unknown) => {
    const i = h.at++;
    if (!(i in h.cells)) h.cells[i] = typeof initial === "function" ? (initial as () => unknown)() : initial;
    return [h.cells[i], (next: unknown) => { h.cells[i] = typeof next === "function" ? next(h.cells[i]) : next; }];
  },
  useId: () => "id",
}));
import { EditDraftOrderView } from "@/components/mgr/views/edit-draft-order";
import { PickupSwitch } from "@/components/mgr/views/new-order";
import { editDraftOrder } from "./fixtures/edit-draft-order";

type Node = ReactElement<Record<string, unknown> & { children?: unknown }>;
/** The first drawn element of `type` under `node`. */
function find(node: unknown, type: unknown): Node | undefined {
  if (Array.isArray(node)) return node.map(child => find(child, type)).find(Boolean);
  if (!node || typeof node !== "object" || !("props" in node)) return undefined;
  const element = node as Node;
  return element.type === type ? element : find(element.props.children, type);
}
const onSave = vi.fn();
function draw(model = editDraftOrder) {
  h.at = 0;
  const form = EditDraftOrderView({ model, onSave });
  return {
    pickup: find(form, PickupSwitch)?.props.onChange as (on: boolean) => void,
    submit: () => (form.props as { onSubmit: (event: unknown) => void }).onSubmit({ preventDefault() {} }),
  };
}
beforeEach(() => { h.cells = []; onSave.mockReset(); });

it.each([true, false])("leaves an untouched Pickup out of the save, and sends a changed one (saved as %s)", pickup => {
  const model = { ...editDraftOrder, pickup };
  draw(model).submit();
  expect(onSave.mock.calls[0][0].pickup).toBeUndefined();
  draw(model).pickup(!pickup);
  draw(model).submit();
  expect(onSave.mock.calls[1][0].pickup).toBe(!pickup);
});
