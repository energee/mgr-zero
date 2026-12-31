// Exercises the real OrderForm submit boundary with controlled hook state, without a database.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FormEvent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { writeOrderDraft } from "@/lib/mgr/order-draft";
import { beginRecovery, finishRecovery, type RecoveryAttempt } from "@/lib/commands/recovery";

const harness = vi.hoisted(() => ({ values: [] as unknown[], renderingOrder: false, sent: [] as unknown[], reset: () => {},
  state: undefined as { notice: string | null } | undefined, answer: (() => {}) as (input: unknown) => void, pending: null as RecoveryAttempt | null,
  pushed: [] as string[], submitting: () => {}, submits: true, failure: { kind: "definitive", message: "" }, unsubmitted: null as string | null,
  busy: false, options: [] as unknown[] }));
vi.mock("@/lib/brewery-provider", () => ({ useCommandContext: () => ({ actorId: "actor", breweryId: "brewery" }) }));
vi.mock("react", async importOriginal => ({ ...await importOriginal<typeof import("react")>(), useEffect: vi.fn(), useState: (initial: unknown) => {
  // Only OrderForm fields use the queue; shared child controls keep their own defaults.
  if (!harness.renderingOrder) return [typeof initial === "function" ? initial() : initial, vi.fn()];
  if (harness.values.length === 0) throw new Error("OrderForm test exhausted its field-state queue");
  // The order is the only state object; the other state is the order Save and submit has not submitted.
  return [harness.values.shift(), (next: typeof harness.state | string | null) => { if (next === null || typeof next === "string") harness.unsubmitted = next; else harness.state = next; }];
} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: (href: string) => { harness.pushed.push(href); } }) }));
vi.mock("@/components/mgr/query-provider", () => ({ useCommandQuery: () => ({ data: [
  { id: "sku-1", name: "One", brands: null, formats: { name: "Keg", package_type: "keg" } },
  { id: "sku-2", name: "Two", brands: null, formats: { name: "Case", package_type: "can" } },
] }) }));
// `answer` settles create_order: it calls harness.reset for a saved order, or leaves it refused or unanswered.
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => ({
  run: async (name: string, input: unknown, onSuccess?: (data: unknown) => void, options?: unknown) => {
    harness.options.push(options);
    if (name === "submit_order") { harness.sent.push([name, input]); harness.submitting(); if (harness.submits) onSuccess?.({}); return harness.submits; }
    harness.sent.push(input);
    let saved = false;
    harness.reset = () => { saved = true; onSuccess?.({ order_id: "order-1" }); };
    harness.answer(input);
    return saved;
  },
  busy: harness.busy, error: harness.submits ? null : harness.failure.message, failure: harness.submits ? null : harness.failure,
}) }));
import { E } from "@/components/mgr/e";
import { OrderForm } from "@/app/(app)/orders/order-form";

const tab = new Map<string, string>();
beforeEach(() => {
  harness.values = []; harness.sent = []; harness.state = undefined; harness.answer = () => {}; tab.clear();
  harness.pushed = []; harness.submitting = () => {}; harness.submits = true; harness.unsubmitted = null; harness.busy = false; harness.options = [];
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => tab.get(k) ?? null, setItem: (k: string, v: string) => { tab.set(k, v); }, removeItem: (k: string) => { tab.delete(k); } });
  return () => { vi.unstubAllGlobals(); };
});
const complete = { skuId: "sku-1", qty: "12" };
function render(lines: { skuId: string; qty: string }[], kind: "wholesale" | "taproom_transfer" = "wholesale", emptyCatalog = false, typed: { to?: string; po?: string; note?: string; fractional?: boolean; canCreateCustomer?: boolean } = {}, state?: unknown) {
  harness.values = [state ?? { notice: null, order: {
    kind, customerId: "customer", shipToId: "dock", fromLocationId: "source", toLocationId: typed.to ?? "", requestedShipDate: "",
    poNumber: typed.po ?? "", pickup: false, lines, note: typed.note ?? "",
  } }, harness.unsubmitted];
  harness.renderingOrder = true;
  // Selected SKUs must be offered options, or #714's unavailable-SKU gate blocks the save instead.
  try { return OrderForm({ timeZone: "America/Los_Angeles", fractional: typed.fractional ?? true, canCreateCustomer: typed.canCreateCustomer,
    customers: emptyCatalog ? [] : [{ id: "customer", name: "Buyer", sale_channel_id: "channel", sale_channels: { name: "Wholesale" }, shipTos: [{ id: "dock", label: "Dock" }] }],
    locations: [{ id: "source", name: "Warehouse", kind: "warehouse" }],
    skus: emptyCatalog ? [] : [{ id: "sku-1", label: "One" }, { id: "sku-2", label: "Two" }],
  }); }
  finally { harness.renderingOrder = false; }
}

it.each([false, true])("shows actionable empty-customer guidance with creation access %s", canCreateCustomer => {
  const view = render([], "wholesale", true, { canCreateCustomer }).props.children;
  const html = renderToStaticMarkup(view);
  expect(view.props.disabled).toBe(true);
  expect(html).toContain('href="/catalog"');
  expect(html.includes('href="/customers"')).toBe(canCreateCustomer);
  if (canCreateCustomer) {
    expect(html).toContain("Add a customer");
    expect(html).not.toContain("Ask an Admin or Pricing manager");
  } else {
    expect(html).toContain("No customers yet. Ask an Admin or Pricing manager to add a customer.");
    expect(html).toContain("Before creating an order, you need a customer and a SKU.");
    expect(html).not.toContain("Add a customer");
  }
});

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
  const view = render([{ skuId: "sku-2", qty: "" }]).props.children;
  const html = renderToStaticMarkup(view);
  expect(html).toContain("Still needed: a SKU with a quantity above zero (at most two decimals) on each line.");
  expect(html).not.toContain('clear the line');
  expect(html).not.toContain('remove the line');
  expect(html).not.toContain(">Remove<");
});

it("blocks both actions for a priced case fraction when the brewery requires whole units", async () => {
  const caseOrder = (qty: string) => render([{ skuId: "sku-2", qty }], "wholesale", false, { fractional: false });
  const form = caseOrder("1.5");
  expect(form.props.children.props.reason).toContain("whole units");
  await form.props.onSubmit({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
  await form.props.children.props.controls.saveAndSubmit();
  expect(harness.sent).toEqual([]);
  expect(caseOrder("2").props.children.props.reason).toBeNull();
});

it("sends neither save command after switching from a fractional case to a keg", async () => {
  const qty = "1.5";
  expect(render([{ skuId: "sku-2", qty }]).props.children.props.reason).toBeNull();
  const form = render([{ skuId: "sku-1", qty }]);
  expect(form.props.children.props.reason).toContain("whole kegs");
  await form.props.onSubmit({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
  await form.props.children.props.controls.saveAndSubmit();
  expect(harness.sent).toEqual([]);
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
  const form = render([{ skuId: "", qty: "" }], "wholesale", true, { canCreateCustomer: true });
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

it("chooses the selected customer's default ship-to without dropping the order's lines", () => {
  const form = render([complete]);
  form.props.children.props.controls.customer("customer");
  expect(harness.state).toMatchObject({ order: { customerId: "customer", shipToId: "dock", lines: [complete] } });
});
it("asks for a destination location in sentence case", () => {
  expect(render([complete], "taproom_transfer").props.children.props.reason).toBe("Still needed: a destination location.");
});

describe("Save and submit", () => {
  const event = { preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as FormEvent;
  beforeEach(() => { harness.answer = () => harness.reset(); });
  const saveAndSubmit = () => render([complete]).props.children.props.controls.saveAndSubmit();

  it("submits the saved order and opens Review and confirm, skipping the draft's page", async () => {
    await saveAndSubmit();
    expect(harness.sent).toEqual([expect.objectContaining({ customerId: "customer" }), ["submit_order", { orderId: "order-1" }]]);
    // The submit waits only for its own order's unanswered one, and the page refreshes once, after it.
    expect(harness.options).toEqual([{ refresh: false }, { target: "order-1" }]);
    expect(harness.pushed).toEqual(["/orders/order-1/confirm"]);
    expect(harness.state).toMatchObject({ order: { customerId: "", lines: [{ skuId: "", qty: "" }] } });
  });

  it("blanks the form before it submits, so a change made meanwhile neither copies the order nor is lost", async () => {
    const next = { notice: null, order: { customerId: "next" } };
    let whileSubmitting: unknown;
    harness.submitting = () => { whileSubmitting = harness.state; harness.state = next; };
    await saveAndSubmit();
    expect(whileSubmitting).toMatchObject({ order: { customerId: "", lines: [{ skuId: "", qty: "" }] } });
    expect(harness.state).toBe(next);
  });

  it("leaves Save draft as it was: the order stays a draft and its page opens", async () => {
    await render([complete]).props.onSubmit(event);
    expect(harness.sent).toHaveLength(1);
    expect(harness.options).toEqual([{ refresh: true }]);
    expect(harness.pushed).toEqual(["/orders/order-1"]);
  });

  it("does the same for a taproom transfer", async () => {
    await render([complete], "taproom_transfer", false, { to: "taproom" }).props.children.props.controls.saveAndSubmit();
    expect(harness.sent).toEqual([expect.objectContaining({ kind: "taproom_transfer", toLocationId: "taproom" }), ["submit_order", { orderId: "order-1" }]]);
    expect(harness.pushed).toEqual(["/orders/order-1/confirm"]);
  });

  it("is what its button runs, while Save draft submits the form", async () => {
    const submit = vi.spyOn(E, "submit");
    renderToStaticMarkup(render([complete]).props.children);
    const [draft, both] = submit.mock.calls;
    submit.mockRestore();
    expect(draft).toEqual(["Save draft", expect.not.objectContaining({ onClick: expect.anything() })]);
    expect(both).toEqual(["Save and submit", expect.objectContaining({ type: "button" })]);
    await both[1]!.onClick!(undefined as never);
    expect(harness.sent).toHaveLength(2);
  });

  it("submits nothing when the save is refused or the order is not ready", async () => {
    harness.answer = () => {};
    await saveAndSubmit();
    expect(harness.sent).toHaveLength(1);
    await render([{ skuId: "sku-1", qty: "" }]).props.children.props.controls.saveAndSubmit();
    expect(harness.sent).toHaveLength(1);
    expect(harness.pushed).toEqual([]);
  });

  it.each([
    ["was not submitted", { kind: "definitive", message: "The order has no price." }],
    // The answer was lost, so MGR may have submitted it.
    ["may not have been submitted", { kind: "unknown", message: "Failed to fetch" }],
  ])("says the saved order %s and links it, on a blank form that cannot save it twice", async (outcome, failure) => {
    harness.submits = false; harness.failure = failure;
    await saveAndSubmit();
    expect(harness.pushed).toEqual([]);
    expect(harness.state).toMatchObject({ order: { customerId: "", lines: [{ skuId: "", qty: "" }] } });
    const html = renderToStaticMarkup(render([complete], "wholesale", false, {}, harness.state));
    expect(html).toContain(`The order is saved, but it ${outcome}: ${failure.message}`);
    expect(html).toMatch(/<a[^>]*href="\/orders\/order-1"[^>]*>Open the order<\/a>/);
  });

  it("says the order is saved while it submits, and links it only if that fails", async () => {
    let meanwhile = "";
    harness.submitting = () => { harness.busy = true; meanwhile = renderToStaticMarkup(render([complete])); };
    await saveAndSubmit();
    expect(meanwhile).toMatch(/role="status"[^>]*>The order is saved\. Submitting it…</);
    expect(meanwhile).not.toContain("Open the order");
  });

  it("reports a refused save as it is, since no order was saved", async () => {
    harness.answer = () => {}; harness.submits = false; harness.failure = { kind: "definitive", message: "The customer is inactive." };
    await saveAndSubmit();
    const html = renderToStaticMarkup(render([complete]));
    expect(html).toContain(">The customer is inactive.<");
    expect(html).not.toContain("Open the order");
  });

  it("says an order whose save got no answer was not submitted, so its Retry does not pass for both", async () => {
    harness.answer = () => {}; harness.submits = false; harness.failure = { kind: "unknown", message: "Failed to fetch" };
    await saveAndSubmit();
    const html = renderToStaticMarkup(render([complete]));
    expect(html).toContain("The order may be saved as a draft, but it was not submitted: Failed to fetch");
    expect(html).not.toContain("Open the order");
    // Save draft never promised to submit.
    await render([complete]).props.onSubmit(event);
    expect(renderToStaticMarkup(render([complete]))).toContain(">Failed to fetch<");
  });

  it("forgets an order it could not submit once another is saved", async () => {
    harness.submits = false; harness.failure = { kind: "definitive", message: "The order has no price." };
    await saveAndSubmit();
    expect(harness.unsubmitted).toBe("order-1");
    await render([complete]).props.onSubmit(event);
    expect(harness.unsubmitted).toBeNull();
  });

  it("draws both verbs in the pinned footer, held and described by one reason", () => {
    const html = renderToStaticMarkup(render([{ skuId: "sku-1", qty: "" }]).props.children);
    expect(html).toMatch(/data-pin="true"[\s\S]*disabled=""[^>]*>Save draft<\/button>[\s\S]*disabled=""[^>]*>Save and submit<\/button>/);
    expect(html.match(/Still needed:/g)).toHaveLength(1);
    const reasonId = html.match(/<p id="([^"]+)"[^>]*>Still needed:/)?.[1];
    const verbs = html.slice(html.indexOf('data-pin="true"')).match(/<button[^>]*>/g)!;
    expect(verbs).toHaveLength(2);
    for (const verb of verbs) expect(verb).toContain(`aria-describedby="${reasonId}"`);
  });
});

describe("the order kept in the tab", () => {
  const actor = { actorId: "actor", breweryId: "brewery" };
  const key = "mgr:new-order:actor:brewery";
  const kept = () => tab.has(key) ? JSON.parse(tab.get(key)!) : null;
  const event = { preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as FormEvent;
  const send = (input: unknown) => beginRecovery(sessionStorage, actor, "/orders/new", "create_order", input).attempt;
  /** Renders with the state the last change left behind, as React would. */
  const again = () => render([complete], "wholesale", false, {}, harness.state);
  const type = (po: string) => again().props.children.props.controls.po(po);

  it("follows every change and goes once the order is saved", async () => {
    type("PO-9");
    expect(kept()).toEqual({ order: expect.objectContaining({ poNumber: "PO-9", customerId: "customer", lines: [complete] }) });
    // The callback runs once the save has answered.
    harness.answer = () => harness.reset();
    await again().props.onSubmit(event);
    expect(kept()).toBeNull();
  });

  it("goes when the form is put back to blank, which has nothing to restore", () => {
    const blank = { kind: "wholesale", customerId: "", shipToId: "", fromLocationId: "source", toLocationId: "", requestedShipDate: "", poNumber: "", pickup: false, lines: [{ skuId: "", qty: "" }], note: "" };
    harness.state = { notice: null, order: blank } as typeof harness.state;
    type("PO-9");
    expect(kept().order.poNumber).toBe("PO-9");
    type("");
    expect(kept()).toBeNull();
  });

  it("leaves an order started while a slow save was still being answered", async () => {
    type("PO-9");
    const first = again();
    harness.answer = () => { writeOrderDraft(sessionStorage, key, { order: { ...kept().order, poNumber: "NEXT" } }); harness.reset(); };
    await first.props.onSubmit(event);
    expect(kept().order.poNumber).toBe("NEXT");
  });

  it("stays through a refused save, and through one that an earlier unanswered order blocks", async () => {
    type("PO-9");
    await again().props.onSubmit(event);
    expect(kept()).toEqual({ order: expect.objectContaining({ poNumber: "PO-9" }) });
    send({ customerId: "earlier" });
    await again().props.onSubmit(event);
    expect(kept()).toEqual({ order: expect.objectContaining({ poNumber: "PO-9" }) });
  });

  it("is tied to an unanswered save, also after an edit, until that request is discarded", async () => {
    harness.answer = input => { harness.pending = send(input); };
    type("PO-9");
    await again().props.onSubmit(event);
    const sent = JSON.stringify(harness.pending!.input);
    expect(kept().sent).toBe(sent);
    // A changed save is refused while the first is unanswered, and must not untie it.
    harness.answer = () => {};
    type("PO-10");
    await again().props.onSubmit(event);
    expect(kept()).toEqual({ order: expect.objectContaining({ poNumber: "PO-10" }), sent });
    harness.state = { ...harness.state!, notice: "This order was sent, but no answer came back, so it may be saved already. Check Orders before you save it again." };
    type("PO-10");
    expect(harness.state.notice).toMatch(/may be saved already/);
    finishRecovery(sessionStorage, harness.pending!);
    type("PO-11");
    expect(harness.state.notice).toBeNull();
    expect(kept()).toEqual({ order: expect.objectContaining({ poNumber: "PO-11" }) });
  });

  it("stops warning once the order can be kept again", () => {
    const write = vi.spyOn(sessionStorage, "setItem").mockImplementationOnce(() => { throw new Error("full"); });
    type("PO-9");
    expect(harness.state?.notice).toMatch(/could not be kept/);
    type("PO-10");
    expect(harness.state?.notice).toBeNull();
    write.mockRestore();
  });
});
