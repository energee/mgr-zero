// Both delivery verbs save their request under the stop's id, so an unresolved
// request on one stop never locks another stop's actions. Either verb returns
// the driver to the route (#1505) and closes the stop in this tab (#2776), and Received by starts from the stop's
// earlier signers.
import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
const { action, targets, view, router } = vi.hoisted(() => ({
  targets: [] as unknown[],
  action: { busy: false, error: null, failure: null, run: vi.fn() },
  view: { props: {} as { onSubmit?: (input: object) => void; onLeave?: () => void; initialSignedBy?: string; receivedSuggestions?: string[] } },
  router: { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() },
}));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: (target?: string) => { targets.push(target); return action; } }));
vi.mock("@/components/mgr/views/confirm-delivery", () => ({ DeliveryOutcomeForm: (props: typeof view.props) => { view.props = props; return null; } }));
import { DeliveredForm } from "@/app/(app)/work/deliveries/[id]/delivered-form";

it("runs confirm_delivery and leave_delivery_for_later targeted at the stop, each returning to the route", () => {
  renderToStaticMarkup(createElement(DeliveredForm, { routeId: "route", deliveryId: "stop", transfer: false, lines: [], signers: [] }));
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
  action.run.mockReset(); router.replace.mockReset();
  const stop = () => renderToStaticMarkup(createElement(DeliveredForm, { routeId: "route", deliveryId: name, transfer: false, lines: [], signers: [] }));
  expect(stop()).toBe(""); // The mocked form: still open.
  send();
  expect(stop()).toBe(""); // Sent, but not answered.
  action.run.mock.calls[0][2]();
  // Replaced, not pushed, so Back does not return to the finished stop.
  expect(router.replace).toHaveBeenCalledExactlyOnceWith("/routes/route");
  expect(router.push).not.toHaveBeenCalled();
  // The stop opened twice is in the history twice. Next.js draws that copy from its cache, also without a connection.
  expect(stop()).toContain(said);
});

it("prefills Received by with the newest earlier signer and suggests the rest", () => {
  renderToStaticMarkup(createElement(DeliveredForm, { routeId: "route", deliveryId: "stop", transfer: false, lines: [], signers: ["Dana", "Chris"] }));
  expect(view.props).toMatchObject({ initialSignedBy: "Dana", receivedSuggestions: ["Dana", "Chris"] });
});
