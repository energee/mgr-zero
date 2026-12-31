// tests/edit-draft-pickup.test.ts — Edit draft sends Pickup only when it was changed there (#2756). The order page
// has its own Pickup switch, so sending the value this page opened on would turn that change back. The form's
// other values that depend on what was typed are here too, as this file keeps state between draws.
import { beforeEach, expect, it, vi } from "vitest";
import type * as ReactModule from "react";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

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
import { OrderQuantity, PickupSwitch } from "@/components/mgr/views/new-order";
import { editDraftOrder } from "./fixtures/edit-draft-order";

type Node = ReactElement<Record<string, unknown> & { children?: unknown }>;
/** The first drawn element under `node` that `matches`. */
function find(node: unknown, matches: (element: Node) => boolean): Node | undefined {
  if (Array.isArray(node)) return node.map(child => find(child, matches)).find(Boolean);
  if (!node || typeof node !== "object" || !("props" in node)) return undefined;
  const element = node as Node;
  return matches(element) ? element : find(element.props.children, matches);
}
const onSave = vi.fn();
function draw(model = editDraftOrder) {
  h.at = 0;
  const form = EditDraftOrderView({ model, onSave });
  return {
    pickup: find(form, element => element.type === PickupSwitch)?.props.onChange as (on: boolean) => void,
    quantity: find(form, element => element.type === OrderQuantity)?.props.onChange as (qty: string) => void,
    sums: renderToStaticMarkup(find(form, element => element.type === "dl" && renderToStaticMarkup(element).includes("Items estimate"))),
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

// A save takes the fraction the draft already had and refuses a new one (private.assert_whole_order_qty).
it("counts the keg fraction the draft holds, and not one typed over it", () => {
  const model = { ...editDraftOrder, skus: [{ id: "keg", label: "Pils - keg", unitPriceCents: 6000, whole: "kegs" as const }], lines: [{ skuId: "keg", qty: "2.5" }] };
  expect(draw(model).sums).toContain("$150.00");
  draw(model).quantity("1.5");
  expect(draw(model).sums).toBe("");
  draw(model).quantity("2");
  expect(draw(model).sums).toContain("$120.00");
  draw(model).quantity("2.50");
  expect(draw(model).sums).toContain("$150.00");
});
