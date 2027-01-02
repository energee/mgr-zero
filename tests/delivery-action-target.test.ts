// Both delivery verbs save their request under the stop's id, so an unresolved
// request on one stop never locks another stop's actions. Either verb returns
// the driver to the route (#1505) and closes the stop in this tab (#2776).
import { afterEach, expect, it, vi } from "vitest";
import { deliveryDraftKey } from "@/lib/mgr/confirm-delivery-view";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
const { action, targets, view, router } = vi.hoisted(() => ({
  targets: [] as unknown[],
  action: { busy: false, error: null, failure: null, run: vi.fn() },
  view: { props: {} as { onSubmit?: (input: object) => void; onLeave?: () => void } },
  router: { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() },
}));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));
import { toast } from "sonner";
const context = { actorId: "driver", breweryId: "wharf" };
const props = { routeId: "route", deliveryId: "stop", transfer: false, lines: [], heading: "Dock", document: "ORD-0034", invoicedAtShip: false };
vi.mock("@/lib/brewery-provider", () => ({ useCommandContext: () => context }));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); targets.length = 0; });
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: (target?: string) => { targets.push(target); return action; } }));
vi.mock("@/components/mgr/views/confirm-delivery", () => ({ DeliveryOutcomeForm: (props: typeof view.props) => { view.props = props; return null; } }));
import { DeliveredForm } from "@/app/(app)/work/deliveries/[id]/delivered-form";
import { RefusedReturnForm } from "@/app/(app)/work/deliveries/[id]/return/return-form";

it("totals the checked-in sources and replaces the spent form only after success", () => {
  const form = RefusedReturnForm({ routeId: "dock", deliveryId: "stop", model: {
    title: "Check in", locationId: "wharf", locations: [], bins: [], lines: [],
  } });
  const source = (movementId: string, qty: number) => ({ movementId, qty, binId: "cold", damaged: false });
  form.props.onSubmit({ locationId: "wharf", lines: [
    { orderLineId: "line", sources: [source("a", 0.1), source("b", 0.2)] },
    { orderLineId: "other", sources: [source("c", 2)] },
  ] });
  expect(router.replace).not.toHaveBeenCalled();
  expect(toast.success).not.toHaveBeenCalled();
  action.run.mock.calls[0][2]();
  expect(toast.success).toHaveBeenCalledWith("Checked in 2.3");
  expect(router.replace).toHaveBeenCalledWith("/routes/dock");
});

it("runs confirm_delivery and leave_delivery_for_later targeted at the stop, each returning to the route", () => {
  renderToStaticMarkup(createElement(DeliveredForm, { ...props, signers: [] }));
  view.props.onSubmit?.({ signedBy: "Ann", refused: [], note: "", transferRefused: false });
  view.props.onLeave?.();
  // The shared lock tells this form's own send from an earlier unresolved one, so a refusal keeps its message and the typed quantities.
  expect(targets).toEqual(["stop"]);
  expect(action.run).toHaveBeenNthCalledWith(1, "confirm_delivery", expect.objectContaining({ deliveryId: "stop" }), expect.any(Function), { refresh: false });
  expect(action.run).toHaveBeenNthCalledWith(2, "leave_delivery_for_later", { routeId: "route", deliveryId: "stop" }, expect.any(Function), { refresh: false });
});

it.each([
  ["confirm_delivery", () => view.props.onSubmit?.({ signedBy: "Ann", refused: [], note: "", transferRefused: false }), "You recorded this stop"],
  ["leave_delivery_for_later", () => view.props.onLeave?.(), "You left this stop for a later route"],
])("after %s, Back skips the stop, and an older copy of it further back offers nothing (#2776)", (name, send, said) => {
  const removeItem = vi.fn();
  vi.stubGlobal("sessionStorage", { removeItem });
  const stop = () => renderToStaticMarkup(createElement(DeliveredForm, { ...props, deliveryId: name, signers: [] }));
  expect(stop()).toBe(""); // The mocked form: still open.
  send();
  expect(stop()).toBe(""); // Sent, but not answered.
  expect(removeItem).not.toHaveBeenCalled();
  action.run.mock.calls[0][2]();
  expect(removeItem).toHaveBeenCalledWith(deliveryDraftKey(context, name));
  // Replaced, not pushed, so Back does not return to the finished stop.
  expect(router.replace).toHaveBeenCalledExactlyOnceWith("/routes/route");
  expect(router.push).not.toHaveBeenCalled();
  // The stop opened twice is in the history twice. Next.js draws that copy from its cache, also without a connection.
  expect(stop()).toContain(said);
});

it("keeps previous signers available without treating the first as a typed name", () => {
  renderToStaticMarkup(createElement(DeliveredForm, { ...props, signers: ["Dana", "Chris"] }));
  expect(view.props).toMatchObject({ receivedSuggestions: ["Dana", "Chris"] });
  expect(view.props).not.toHaveProperty("initial.signedBy");
});
