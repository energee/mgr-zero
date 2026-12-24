// lib/mgr/routes-view.ts — view-model for the Routes / Deliveries list and
// its Open / Returned Status pick (ScopePick options; live links only with `linked`).
import type { ScopeOption } from "@/components/mgr/scope-pick";
import type { EmptyState } from "./empty-state";
import { WORK_CHIPS } from "@/lib/mgr/work-view";
import { canPlanRoute, driverBlock, routePhase, type WorkflowActor } from "./fulfillment-workflow";

export type RoutesRowView = {
  key: string;
  title: string;
  detail: string;
  /** The next action; an assigned route not yet departed has none and its row is a plain link (#1026). */
  verb?: string;
  tone?: "info" | "attention";
  warning?: boolean;
  /** Its delivery day has passed (routeOverdue): the Overdue badge. */
  overdue?: boolean;
  href?: string;
};

/** list_routes' status input: open routes (the default) or returned ones. */
export const ROUTE_STATUSES = ["open", "returned"] as const;
export type RouteStatus = (typeof ROUTE_STATUSES)[number];

export type RoutesViewModel = {
  title: string;
  status: RouteStatus;
  statusOptions: ScopeOption[];
  rows: RoutesRowView[];
  empty?: EmptyState;
  workChips: string[];
  workChipIndex: number;
};

export type RoutesSnapshot = {
  title: string;
  status?: RouteStatus;
  /** list_routes' anyReturned: an empty Open list then names Returned instead of "No routes yet". */
  anyReturned?: boolean;
  /** The live page: Status options carry hrefs. The inventory leaves them inert. */
  linked?: boolean;
  rows?: RoutesRowView[];
  empty?: EmptyState;
};

/** A route's next action: Resume once it has departed, Return once every stop
 *  has an outcome (the driver records the truck back, #1505), Assign while it
 *  has no driver. An assigned route that has not departed, or one already
 *  returned, has none, so its row is a plain link rather than an "Open" verb (#1026). */
export function routeNext(route: { departed_at: string | null; returned_at: string | null; driver_user_id: string | null; stops: { delivered_at: string | null }[] }, actor?: WorkflowActor): { verb: string; tone: "info" | "attention" } | undefined {
  const state = routePhase(route);
  if (state === "returned") return undefined;
  if (!canPlanRoute(actor) || (actor && route.departed_at && driverBlock(route.driver_user_id, actor))) return undefined;
  if (state === "ready_to_return") return { verb: "Return", tone: "attention" };
  if (state === "in_progress") return { verb: "Resume", tone: "info" };
  if (!route.driver_user_id) return { verb: "Assign", tone: "attention" };
  return undefined;
}

function emptyRoutes(status: RouteStatus, anyReturned: boolean | undefined): EmptyState {
  if (status === "returned") return { title: "No returned routes" };
  if (anyReturned) return { title: "No open routes" };
  return { title: "No routes yet" };
}

export function toRoutesViewProps(s: RoutesSnapshot): RoutesViewModel {
  const rows = s.rows ?? [];
  const status = s.status ?? "open";
  const link = (href: string) => (s.linked ? href : undefined);
  return {
    title: s.title,
    status,
    statusOptions: [
      { value: "open", label: "Open", href: link("/routes") },
      { value: "returned", label: "Returned", href: link("/routes?status=returned") },
    ],
    rows,
    empty: s.empty ?? (rows.length === 0 ? emptyRoutes(status, s.anyReturned) : undefined),
    workChips: WORK_CHIPS,
    workChipIndex: 6,
  };
}
