// tests/route-form-flow.test.ts — the Route builder's shortcuts (#1505):
// /routes/new?add={id} ticks that document as stop 1 when it is a candidate,
// and a new route's first save opens the saved route, where Depart route is.
// Saving a route that is already open leaves the page on the same fields, so it
// says Route plan saved.
import { beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
const { action, view, router, toast } = vi.hoisted(() => ({
  toast: vi.fn(),
  action: { busy: false, error: null, run: vi.fn() },
  view: { props: {} as { model: { selection: Record<string, number>; edited?: boolean; confirmDepartureDate?: string }; onSave: () => void } },
  router: { push: vi.fn(), refresh: vi.fn() },
}));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("sonner", () => ({ toast: { success: toast } }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => action }));
vi.mock("@/components/mgr/views/route", () => ({ RouteView: (props: typeof view.props) => { view.props = props; return null; } }));
import { RouteForm } from "@/app/(app)/routes/route-form";

const candidates = [{ id: "sh-1", label: "ORD-0001 · Ridgeline", detail: "2 cases", kind: "shipment" as const }];
const render = (add?: string) => renderToStaticMarkup(createElement(RouteForm, { route: null, candidates, drivers: [], today: "2026-10-27", add }));

beforeEach(() => { action.run.mockReset(); router.push.mockReset(); toast.mockReset(); });

it("appends an unassigned order without treating it as already saved", () => {
  const route = {
    id: "route-9", name: "North loop", delivery_date: "2026-10-28", driver_user_id: "u1", driver_email: "driver@example.test",
    vehicle: "Van 1", note: null, departed_at: null, returned_at: null,
    stops: [{ id: "stop", route_id: "route-9", label: "First", shipment_id: "prior", stock_transfer_id: null, stop_no: 1, delivered_at: null, invoice_timing: null }],
  };
  renderToStaticMarkup(createElement(RouteForm, { route, candidates: [{ id: "prior", label: "First", kind: "shipment", detail: "1 keg" }, ...candidates],
    drivers: [], today: "2026-10-27", add: "sh-1" }));
  expect(view.props.model).toMatchObject({ edited: true, selection: { prior: 1, "sh-1": 2 }, confirmDepartureDate: "2026-10-28" });
  expect(action.run).not.toHaveBeenCalled();
  view.props.onSave();
  expect(action.run).toHaveBeenCalledWith("save_route", expect.objectContaining({
    id: "route-9", stops: [{ shipmentId: "prior", stopNo: 1 }, { shipmentId: "sh-1", stopNo: 2 }],
  }), expect.any(Function));
});

it("holds departure until the displayed stop numbers replace gaps in the saved plan", () => {
  const route = {
    id: "route-9", name: "North loop", delivery_date: "2026-10-27", driver_user_id: "u1", driver_email: "driver@example.test",
    vehicle: null, note: null, departed_at: null, returned_at: null,
    stops: [{ id: "stop", route_id: "route-9", label: "First", shipment_id: "sh-1", stock_transfer_id: null, stop_no: 3, delivered_at: null, invoice_timing: null }],
  };
  renderToStaticMarkup(createElement(RouteForm, { route, candidates, drivers: [], today: route.delivery_date }));
  expect(view.props.model).toMatchObject({ edited: true, selection: { "sh-1": 1 } });
  view.props.onSave();
  expect(action.run).toHaveBeenCalledWith("save_route", expect.objectContaining({ stops: [{ shipmentId: "sh-1", stopNo: 1 }] }), expect.any(Function));
});

it("opens the new route after its first save", () => {
  render("sh-1");
  view.props.onSave();
  expect(action.run).toHaveBeenCalledWith("save_route", expect.objectContaining({ stops: [{ shipmentId: "sh-1", stopNo: 1 }] }), expect.any(Function));
  // Nothing is saved yet that someone else could have changed.
  expect(action.run.mock.calls[0][1].expected).toBeUndefined();
  action.run.mock.calls[0][2]({ routeId: "route-9" });
  expect(router.push).toHaveBeenCalledWith("/routes/route-9");
  expect(toast).not.toHaveBeenCalled();
});

it("says Route plan saved when an open route is saved, and stays on it", () => {
  const route = { id: "route-9", name: "North loop", delivery_date: "2026-10-27", driver_user_id: "u1", vehicle: "Van 1", note: null, stops: [{ shipment_id: "sh-1", stock_transfer_id: null, stop_no: 1, delivered_at: null }] };
  renderToStaticMarkup(createElement(RouteForm, { route, candidates, drivers: [], today: "2026-10-27" } as never));
  // The form opens on the saved plan, so nothing holds Depart route yet.
  expect(view.props.model.edited).toBe(false);
  expect(view.props.model.confirmDepartureDate).toBeUndefined();
  view.props.onSave();
  action.run.mock.calls[0][2]({ routeId: "route-9" });
  expect(toast).toHaveBeenCalledWith("Route plan saved");
  expect(router.push).not.toHaveBeenCalled();
});
