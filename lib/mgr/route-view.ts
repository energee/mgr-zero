// lib/mgr/route-view.ts — view-model for Route (planned builder), what its
// Save route plan still needs, and whether the form has edits not yet saved.
import { submitReason } from "@/lib/mgr/submit-reason";

export type RouteStopView = {
  key: string;
  title: string;
  detail: string;
  locked?: boolean;
  warning?: boolean;
};

export type RouteViewModel = {
  backHref?: string;
  ordersHref?: string;
  title: string;
  date?: string;
  driverId?: string;
  driverOptions?: { id: string; label: string }[];
  vehicle?: string;
  name?: string;
  stops?: RouteStopView[];
  selection: Record<string, number>;
  saved?: boolean;
  savedDriverId?: string | null;
  /** The form differs from the plan last saved (routePlanEdited), so Depart route waits for a save. */
  edited?: boolean;
  /** Why Depart route waits (routeDeparturePolicy's recovery). Undefined falls back to "needs a saved
   *  driver"; null means the verified caller may depart. */
  departReason?: string | null;
  /** The caller may not change or depart this route (not Warehouse or Admin). */
  readOnly?: boolean;
};

/** The five things Save route plan writes; "" is a value not set. */
export type RoutePlan = { date: string; driverId: string; vehicle: string; name: string; selection: Record<string, number> };

/** Whether the form differs from the plan last saved. Depart route departs the saved route, so an
 *  unsaved edit would be left behind. */
export function routePlanEdited(form: RoutePlan, saved: RoutePlan): boolean {
  const stops = (plan: RoutePlan) => JSON.stringify(Object.entries(plan.selection).sort());
  return form.date !== saved.date || form.driverId !== saved.driverId || form.vehicle !== saved.vehicle
    || form.name !== saved.name || stops(form) !== stops(saved);
}

export function toggleRouteStop(selection: Record<string, number>, id: string, on: boolean) {
  const next = { ...selection };
  if (on) next[id] = Math.max(0, ...Object.values(next)) + 1; else delete next[id];
  return next;
}

/** A route plan needs its delivery date and at least one stop. */
export function routeReason({ date, selection }: Pick<RouteViewModel, "date" | "selection">): string | null {
  const missing: string[] = [];
  if (!date) missing.push("a delivery date");
  if (Object.keys(selection).length === 0) missing.push("a stop");
  return submitReason(missing);
}
