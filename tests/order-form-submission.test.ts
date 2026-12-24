// Exercises the real OrderForm submit boundary with controlled hook state, without a database.
import { beforeEach, expect, it, vi } from "vitest";
import type { FormEvent } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const harness = vi.hoisted(() => ({ values: [] as unknown[], renderingOrder: false, sent: [] as unknown[], reset: () => {}, failure: null as { kind: string } | null }));
vi.mock("@/lib/brewery-provider", () => ({ useCommandContext: () => ({ actorId: "actor", breweryId: "brewery" }) }));
vi.mock("react", async importOriginal => ({ ...await importOriginal<typeof import("react")>(), useEffect: (run: () => void) => { if (harness.renderingOrder) run(); }, useState: (initial: unknown) => {
  // Only OrderForm fields use the queue; shared child controls keep their own defaults.
  if (!harness.renderingOrder) return [typeof initial === "function" ? initial() : initial, vi.fn()];
  if (harness.values.length === 0) throw new Error("OrderForm test exhausted its field-state queue");
  return [harness.values.shift(), vi.fn()];
} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/components/mgr/query-provider", () => ({ useCommandQuery: () => ({ data: [
  { id: "sku-1", name: "One", brands: null }, { id: "sku-2", name: "Two", brands: null },
] }) }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandForm: (_name: string, opts: { build: () => unknown; reset: () => void }) => {
  harness.reset = opts.reset;
  return { submit: () => { harness.sent.push(opts.build()); }, submitting: false, error: null, failure: harness.failure };
} }));
import { OrderForm } from "@/app/(app)/orders/order-form";

const tab = new Map<string, string>();
beforeEach(() => {
  harness.values = []; harness.sent = []; harness.failure = null; tab.clear();
  vi.stubGlobal("sessionStorage", { setItem: (k: string, v: string) => { tab.set(k, v); }, removeItem: (k: string) => { tab.delete(k); } });
  return () => { vi.unstubAllGlobals(); };
});
const complete = { skuId: "sku-1", qty: "12" };
function render(lines: { skuId: string; qty: string }[], kind: "wholesale" | "taproom_transfer" = "wholesale", emptyCatalog = false, typed: { to?: string; po?: string; note?: string } = {}) {
  harness.values = [{ notice: null, order: {
    kind, customerId: "customer", shipToId: "dock", fromLocationId: "source", toLocationId: typed.to ?? "", requestedShipDate: "",
    poNumber: typed.po ?? "", pickup: false, lines, note: typed.note ?? "",
  } }];
  harness.renderingOrder = true;
  // Selected SKUs must be offered options, or #714's unavailable-SKU gate blocks the save instead.
  try { return OrderForm({ timeZone: "America/Los_Angeles",
    customers: emptyCatalog ? [] : [{ id: "customer", name: "Buyer", sale_channel_id: "channel", shipTos: [{ id: "dock", label: "Dock" }] }],
    locations: [{ id: "source", name: "Warehouse", kind: "warehouse" }],
    skus: emptyCatalog ? [] : [{ id: "sku-1", label: "One" }, { id: "sku-2", label: "Two" }],
  }); }
  finally { harness.renderingOrder = false; }
}

it.each([
  { skuId: "sku-2", qty: "" }, { skuId: "", qty: "3" },
  { skuId: "sku-2", qty: "0" }, { skuId: "sku-2", qty: "-1" },
  { skuId: "sku-2", qty: "bad" }, { skuId: "sku-2", qty: "Infinity" },
])("prevents actual submission and shows feedback for an entered invalid row: %j", partial => {
  const form = render([complete, partial]);
  const event = { preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as FormEvent;
  form.props.onSubmit(event);
  expect(harness.sent).toEqual([]);
  const view = form.props.children;
  expect(view.props.reason).toBeTruthy();
  expect(event.preventDefault).toHaveBeenCalledOnce();
  expect(event.stopPropagation).toHaveBeenCalledOnce();
  // Save draft names what is still needed at once; the line's own field error
  // waits until the user leaves its quantity (#1121, #1122; tests/form-feedback.test.ts).
  expect(view.props.reason).toBe("Still needed: a SKU with a quantity above zero (at most two decimals) on each line.");
  const html = renderToStaticMarkup(view);
  const reasonId = html.match(/<p id="([^"]+)"[^>]*>Still needed: a SKU with a quantity above zero \(at most two decimals\) on each line\.<\/p>/)?.[1];
  expect(reasonId).toBeTruthy();
  expect(html).toMatch(new RegExp(`<button[^>]*type="submit"[^>]*disabled=""[^>]*aria-describedby="${reasonId}"`));
});

it("asks to complete the only row without offering nonexistent clearing or Remove actions", () => {
  const view = render([{ skuId: "sku-1", qty: "" }]).props.children;
  const html = renderToStaticMarkup(view);
  expect(html).toContain("Still needed: a SKU with a quantity above zero (at most two decimals) on each line.");
  expect(html).not.toContain('clear the line');
  expect(html).not.toContain('remove the line');
  expect(html).not.toContain(">Remove<");
});

it("sends every valid line and ignores only wholly blank spare rows", () => {
  const form = render([complete, { skuId: "", qty: "" }, { skuId: "sku-2", qty: "2.5" }]);
  form.props.onSubmit({ preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as FormEvent);
  expect(harness.sent).toEqual([expect.objectContaining({ lines: [{ skuId: "sku-1", qty: 12 }, { skuId: "sku-2", qty: 2.5 }] })]);
});

it.each(["wholesale", "taproom_transfer"] as const)("keeps untouched blank lines quiet for %s", kind => {
  const html = renderToStaticMarkup(render([{ skuId: "", qty: "" }], kind).props.children);
  expect(html).not.toMatch(/Line 1:|aria-invalid="true"/);
});

it("shows one setup message and keeps saving disabled on an empty catalog", () => {
  const form = render([{ skuId: "", qty: "" }], "wholesale", true);
  const html = renderToStaticMarkup(form);
  expect(html).toContain("Before creating an order, add a customer and a SKU.");
  expect(html).not.toContain("Still needed:");
  expect(html).toMatch(/type="submit"[^>]*disabled=""/);
  expect(html).toContain('href="/customers"');
  expect(html).toContain('href="/catalog"');
  form.props.onSubmit({ preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as FormEvent);
  expect(harness.sent).toEqual([]);
});

it("sends the Note, and a Customer PO only on a wholesale order, which alone shows the field", () => {
  const event = { preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as FormEvent;
  render([complete], "wholesale", false, { po: "PO-7", note: "Back door" }).props.onSubmit(event);
  const transfer = render([complete], "taproom_transfer", false, { to: "taproom", po: "PO-7", note: "Back door" });
  transfer.props.onSubmit(event);
  expect(harness.sent).toEqual([
    expect.objectContaining({ poNumber: "PO-7", note: "Back door" }),
    expect.objectContaining({ poNumber: undefined, note: "Back door" }),
  ]);
  const html = renderToStaticMarkup(transfer.props.children);
  expect(html).not.toContain("Customer PO");
  expect(html).toContain(">Note<");
  expect(renderToStaticMarkup(render([complete]).props.children)).toContain("Customer PO");
});

it("asks for a destination location in sentence case", () => {
  expect(render([complete], "taproom_transfer").props.children.props.reason).toBe("Still needed: a destination location.");
});

it("keeps the order in the tab on every change, until it is saved or sent without an answer", () => {
  const controls = render([complete]).props.children.props.controls;
  controls.po("PO-9");
  const kept = () => [...tab.values()].map(value => JSON.parse(value).order);
  expect(kept()).toEqual([expect.objectContaining({ poNumber: "PO-9", customerId: "customer", lines: [complete] })]);
  // useCommandForm runs reset once the save has answered.
  harness.reset();
  expect(kept()).toEqual([]);

  controls.lineQty(0, "3");
  expect(kept()).toEqual([expect.objectContaining({ lines: [{ skuId: "sku-1", qty: "3" }] })]);
  harness.failure = { kind: "definitive" };
  render([complete]);
  expect(kept()).toHaveLength(1);
  // The order may be saved already; Retry saved request holds it from here.
  harness.failure = { kind: "unknown" };
  render([complete]).props.children.props.controls.po("PO-10");
  expect(kept()).toEqual([]);
});
