// tests/route-depart-after-save.test.ts — on an open route, Depart route waits
// while the page holds an unsaved change and comes back once the save answers,
// with no reload. The form's state lives in a small store here, so the form can
// be drawn again after each update without a browser.
import { beforeEach, expect, it, vi } from "vitest";
import type * as ReactModule from "react";

const h = vi.hoisted(() => ({ cells: [] as unknown[], at: 0, run: vi.fn() }));
vi.mock("react", async importOriginal => ({
  ...await importOriginal<typeof ReactModule>(),
  useState: (initial: unknown) => {
    const i = h.at++;
    if (!(i in h.cells)) h.cells[i] = typeof initial === "function" ? (initial as () => unknown)() : initial;
    return [h.cells[i], (next: unknown) => { h.cells[i] = next; }];
  },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => ({ busy: false, error: null, run: h.run }) }));
import { RouteForm } from "@/app/(app)/routes/route-form";

type Drawn = { model: { edited?: boolean }; controls: { driverId: (value: string) => void; vehicle: (value: string) => void; name: (value: string) => void }; onSave: () => void };
const route = { id: "route-9", name: "North loop", delivery_date: "2026-10-27", driver_user_id: "u1", vehicle: "Van 1", note: null, stops: [{ shipment_id: "sh-1", stock_transfer_id: null, stop_no: 1, delivered_at: null }] };
/** Draw the form again on the stored state and return what it hands the view. */
function draw(): Drawn {
  h.at = 0;
  return (RouteForm({ route, candidates: [], drivers: [], today: "2026-10-27" } as never) as { props: Drawn }).props;
}
const saved = () => h.run.mock.calls[0][2]({ routeId: "route-9" });

beforeEach(() => { h.cells.length = 0; h.run.mockReset(); });

it("holds Depart route for an unsaved change and releases it when the save answers", () => {
  expect(draw().model.edited).toBe(false);
  draw().controls.vehicle("Van 2");
  expect(draw().model.edited).toBe(true);
  draw().onSave();
  saved();
  expect(draw().model.edited).toBe(false);
});

it("keeps holding Depart route for a change made while the save was in flight", () => {
  draw().controls.vehicle("Van 2");
  draw().onSave();
  draw().controls.name("South loop");
  saved();
  expect(draw().model.edited).toBe(true);
});

// #2774: the save names the plan it started from, so it is refused when someone else changed the route.
it("sends the plan the form opened on, then the plan it last saved", () => {
  draw().controls.driverId("");
  draw().onSave();
  expect(h.run.mock.calls[0][1].expected).toEqual({ deliveryDate: "2026-10-27", driverUserId: "u1", stops: { "sh-1": 1 } });
  saved();
  draw().onSave();
  expect(h.run.mock.calls[1][1].expected).toEqual({ deliveryDate: "2026-10-27", driverUserId: null, stops: { "sh-1": 1 } });
});
