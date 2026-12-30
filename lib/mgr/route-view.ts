// lib/mgr/route-view.ts — view-model for Route (planned builder), what its
// Save route plan still needs, and whether the form has edits not yet saved.
import { submitReason } from "@/lib/mgr/submit-reason";
import { moveItem } from "@/lib/mgr/recipe-process-view";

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
  plannedRoutes?: { href: string; title: string; driver: string }[];
  confirmDepartureDate?: string;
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

/** The server returns saved stops in driving order, including plans with gaps. */
export function numberStops(ids: string[]): Record<string, number> {
  return Object.fromEntries(ids.map((id, index) => [id, index + 1]));
}

function orderedStops(selection: Record<string, number>) {
  return Object.keys(selection).sort((a, b) => selection[a] - selection[b]);
}

export function toggleRouteStop(selection: Record<string, number>, id: string, on: boolean) {
  const ids = orderedStops(selection);
  return numberStops(on ? [...ids, id] : ids.filter(key => key !== id));
}

export function moveRouteStop(selection: Record<string, number>, index: number, by: -1 | 1) {
  return numberStops(moveItem(orderedStops(selection), index, by));
}

/** A route plan needs its delivery date and at least one stop. */
export function routeReason({ date, selection }: Pick<RouteViewModel, "date" | "selection">): string | null {
  const missing: string[] = [];
  if (!date) missing.push("a delivery date");
  if (Object.keys(selection).length === 0) missing.push("a stop");
  return submitReason(missing);
}
