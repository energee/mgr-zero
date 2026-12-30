// tests/order-cancel-dialog.test.ts — #768: the shared Cancel order dialog
// (cancel-order-dialog.tsx), as mounted by the Confirm order review, shows
// cancel_order's error inside the dialog, labels its busy state, and resets the
// reason and error on close. Complete batch
// says why it is disabled when no batch is open.
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

const action = { busy: false, error: null as string | null, setError: vi.fn(), run: vi.fn() };
let form: { open: boolean; onOpenChange: (open: boolean) => void; children: ReactElement<{ children: ReactElement[] }> };
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, refresh() {} }) }));
vi.mock("@/lib/brewery-provider", () => ({ useBrewery: () => "b", useCommandContext: () => ({ actorId: "a", breweryId: "b" }) }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => action }));
vi.mock("@/components/mgr/command-form", async (original) => {
  const real = await original<typeof import("@/components/mgr/command-form")>();
  return { ...real, CommandForm: (props: typeof form & { trigger: unknown }) => { form = props; return createElement("div", { "data-dialog": true }, props.trigger as never, props.children as never); } };
});
import { ConfirmOrderForm } from "@/app/(app)/orders/[id]/confirm/confirm-buttons";
import { orderSubmittedRidgeline } from "./fixtures/orders";
import { BatchCompletionForm } from "@/app/(app)/cellar/batch-completion-form";
import { CancelOrderDialog } from "@/app/(app)/orders/[id]/cancel-order-dialog";
import { CancelOrderAction, LifecycleButtons, OrderActionScope } from "@/app/(app)/orders/[id]/lifecycle-buttons";
import { E } from "@/components/mgr/e";

beforeEach(() => { action.busy = false; action.error = null; action.setError.mockClear(); action.run.mockReset(); });

it.each([false, true])("returns the live cancellation result %s without inventing success", async success => {
  action.run.mockResolvedValue(success);
  const onCancelled = vi.fn();
  const live = CancelOrderDialog({ orderId: "order", action: action as never, trigger: null, onCancelled });
  expect(await live.props.onCancel("Customer changed plans")).toBe(success);
  expect(action.run).toHaveBeenCalledExactlyOnceWith("cancel_order", { orderId: "order", reason: "Customer changed plans" }, onCancelled);
});

it.each(["draft", "submitted", "confirmed", "picked", "shipped", "cancelled"] as const)("only offers live cancellation to permitted staff before shipping: %s", status => {
  const render = (canCancel: boolean) => renderToStaticMarkup(createElement(OrderActionScope, null,
    createElement(CancelOrderAction, { orderId: "order", status, canCancel })));
  expect(render(false)).not.toContain("Cancel order");
  if (status === "shipped" || status === "cancelled") expect(render(true)).not.toContain("Cancel order");
  else expect(render(true)).toContain("Cancel order");
});

it("holds Submit only for its own order's unanswered submit, not another order's", () => {
  const button = vi.spyOn(E, "btn");
  renderToStaticMarkup(createElement(OrderActionScope, null, createElement(LifecycleButtons, { orderId: "order", status: "draft", canSell: true, canFulfill: false })));
  const submit = button.mock.calls.find(([label]) => label === "Submit")![3]!;
  button.mockRestore();
  submit();
  expect(action.run).toHaveBeenCalledExactlyOnceWith("submit_order", { orderId: "order" }, expect.any(Function), { target: "order" });
});

it("renders the cancel error inside the dialog, not only behind it", () => {
  action.error = "Order already shipped";
  const html = renderToStaticMarkup(createElement(ConfirmOrderForm, { snapshot: orderSubmittedRidgeline }));
  const dialog = html.slice(html.indexOf("data-dialog"));
  expect(dialog).toContain("Order already shipped");
});

it("labels the cancel submit and disables confirmation, cancellation and its reason while busy", () => {
  action.busy = true;
  const html = renderToStaticMarkup(createElement(ConfirmOrderForm, { snapshot: orderSubmittedRidgeline }));
  expect(html).toContain("Cancelling…");
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Cancel order<\/button>/);
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Confirming…<\/button>/);
  expect(html).toMatch(/<input[^>]*disabled=""/);
  const footer = form.children.props.children.at(-1)!;
  expect(renderToStaticMarkup(footer)).toMatch(/<button[^>]*disabled=""/);
});

it("clears the error when the dialog closes, and a stale confirm error when it opens", () => {
  renderToStaticMarkup(createElement(ConfirmOrderForm, { snapshot: orderSubmittedRidgeline }));
  form.onOpenChange(false);
  expect(action.setError).toHaveBeenCalledWith(null);
  action.setError.mockClear();
  form.onOpenChange(true);
  expect(action.setError).toHaveBeenCalledWith(null);
});

it("draws Cancel order as the order page's quiet trigger and keeps Confirm order in the sticky footer (#1503)", () => {
  const html = renderToStaticMarkup(createElement(ConfirmOrderForm, { snapshot: orderSubmittedRidgeline }));
  expect(html).toContain(">Confirm order<");
  // The trigger is the ghost CancelOrderButton; only the dialog's own submit is solid red.
  expect(html).toMatch(/<button[^>]*data-variant="ghost"[^>]*>Cancel order<\/button>/);
  expect(html.match(/data-variant="destructive"/g)).toHaveLength(1);
  // Confirm order sits in the footer that sticks to the bottom of the phone's scroll.
  expect(html).toMatch(/<div class="sticky [^"]*">(?:(?!<\/div>).)*>Confirm order<\/button>/);
});

it("says why Complete batch is disabled when no batch is open", () => {
  const html = renderToStaticMarkup(createElement(BatchCompletionForm, { batches: [] }));
  expect(html).toContain("No brewed batch is open to complete.");
  expect(renderToStaticMarkup(createElement(BatchCompletionForm, { batches: [{ id: "x", label: "Batch 1" }] }))).not.toContain("No brewed batch is open");
});
