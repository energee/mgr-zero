import type { WorkflowDecision } from "@/lib/mgr/workflow";
import type { DeliveryOutcome, OrderStatus } from "./order-status";
import { hasAnyRole } from "./roles";

export type OrderWorkflowFacts = {
  status: OrderStatus;
  needs_restock: boolean;
  kind?: string;
  pickup?: boolean;
  repick_since?: string | null;
};

export type OrderNextStep = "put back" | "submit" | "confirm" | "pick" | "complete transfer" | "ship" | "none" | "delivered or returned";

/** Put staged excess away before counting added lines or shipping. */
export function orderNextStep(order: OrderWorkflowFacts, outcome: DeliveryOutcome | null = null): OrderNextStep {
  return order.needs_restock ? "put back" : orderLifecycleStep(order, outcome);
}

function orderLifecycleStep(order: OrderWorkflowFacts, outcome: DeliveryOutcome | null): OrderNextStep {
  switch (order.status) {
    case "draft": return "submit";
    case "submitted": return "confirm";
    case "confirmed": return "pick";
    case "picked": return order.kind === "taproom_transfer" ? "complete transfer" : "ship";
    case "shipped": return order.kind === "taproom_transfer" || order.pickup || outcome ? "none" : "delivered or returned";
    case "cancelled": return "none";
  }
}

export function orderNeedsRepick(order: OrderWorkflowFacts): boolean {
  return order.status === "confirmed" && Boolean(order.repick_since);
}

export function canReorderRefused(order: OrderWorkflowFacts, lines: readonly { qty_refused?: number }[], events: readonly { event: string }[]): boolean {
  return order.kind === "wholesale" && order.status === "shipped"
    && lines.some(line => Number(line.qty_refused ?? 0) > 0)
    && !events.some(event => event.event === "reorder_created");
}

export type WorkflowActor = { userId: string; roles: readonly string[] };

/** Without an actor, inventory previews keep their planning controls. */
export function canPlanRoute(actor?: WorkflowActor): boolean {
  return actor === undefined || hasAnyRole(actor.roles, ["admin", "warehouse"]);
}

export function driverBlock(driverId: string | null, actor?: WorkflowActor): string | undefined {
  if (!actor) return "driver_or_admin_required";
  if (actor.roles.includes("admin")) return undefined;
  if (!actor.roles.includes("warehouse")) return "warehouse_role_required";
  return driverId === actor.userId ? undefined : "not_assigned_driver";
}

export type RouteWorkflowFacts = {
  departed_at: string | null;
  returned_at: string | null;
  driver_user_id: string | null;
  stops: readonly { delivered_at: string | null }[];
};

type RouteSummaryFacts = Pick<RouteWorkflowFacts, "departed_at" | "returned_at" | "driver_user_id">;

export function routeSummaryState(route: Pick<RouteWorkflowFacts, "departed_at"> & { returned_at?: string | null }, hasOpenStop: boolean) {
  if (route.returned_at) return "returned";
  if (!route.departed_at) return "planned";
  return hasOpenStop ? "in_progress" : "ready_to_return";
}

/** Stop outcomes, not refused-stock check-in, determine when a route can return. */
export function routePhase(route: RouteWorkflowFacts): string {
  return routeSummaryState(route, route.stops.some(stop => !stop.delivered_at));
}

export function routeWorkflow(route: RouteWorkflowFacts, actor?: WorkflowActor): WorkflowDecision {
  return routeSummaryWorkflow(route, route.stops.length, route.stops.some(stop => !stop.delivered_at), actor);
}

export function routeDeparturePolicy(route: Pick<RouteWorkflowFacts, "driver_user_id">, stopCount: number, actor?: WorkflowActor) {
  const blockedBy = stopCount === 0 ? "stops_required" : driverBlock(route.driver_user_id, actor);
  let recovery = "The assigned driver or an admin can depart this route.";
  if (stopCount === 0) recovery = "Add a stop and save before departing.";
  else if (!route.driver_user_id) recovery = "Assign a driver and save before departing, or ask an admin to depart the route.";
  return { blockedBy, recovery };
}

export function routeReturnPolicy(route: Pick<RouteWorkflowFacts, "driver_user_id">, hasOpenStop: boolean, actor?: WorkflowActor) {
  return {
    blockedBy: hasOpenStop ? "open_stops" : driverBlock(route.driver_user_id, actor),
    recovery: hasOpenStop ? "Give every remaining stop an outcome, or leave an unattempted stop for later." : "The assigned driver or an admin can record the route's return.",
  };
}

export function routeSummaryWorkflow(
  route: RouteSummaryFacts,
  stopCount: number,
  hasOpenStop: boolean,
  actor?: WorkflowActor,
): WorkflowDecision {
  const state = routeSummaryState(route, hasOpenStop);
  if (state === "returned") return { state };
  if (state === "planned") {
    const { blockedBy, recovery } = routeDeparturePolicy(route, stopCount, actor);
    return {
      state: "planned",
      attention: !route.driver_user_id ? ["driver_unassigned"] : undefined,
      actions: [
        { command: "save_route", label: "Save route plan", blockedBy: canPlanRoute(actor) ? undefined : "warehouse_role_required" },
        { command: "depart_route", label: "Depart route", blockedBy },
      ],
      recovery,
    };
  }
  const { blockedBy, recovery } = routeReturnPolicy(route, hasOpenStop, actor);
  return {
    state,
    actions: [{ command: "return_route", label: "Return route", blockedBy }],
    recovery,
  };
}

/** Receive includes a pick for submitted transfers; closing a route stop is separate from receiving stock. */
export function stockTransferPolicy(status: string, hasOpenStop = false) {
  const open = status !== "received" && status !== "cancelled";
  const needsPick = status === "submitted";
  const canReceive = needsPick || status === "picked" || status === "in_transit";
  const cancelBlockedBy = canReceive && hasOpenStop ? "open_route_stop" : undefined;
  let recovery = needsPick ? "Record the pick before receiving. The Receive form does both in sequence." : undefined;
  if (open && hasOpenStop) recovery = "Remove this transfer from its planned route, or close its departed stop as refused, before cancelling.";
  return { open, needsPick, canReceive, cancelBlockedBy, recovery };
}

export function stockTransferWorkflow(status: string, hasOpenStop = false): WorkflowDecision {
  const policy = stockTransferPolicy(status, hasOpenStop);
  if (!policy.open) return { state: status };
  const actions: NonNullable<WorkflowDecision["actions"]> = [];
  if (policy.needsPick) actions.push({ command: "record_stock_transfer_pick", label: "Pick" });
  if (policy.canReceive) {
    actions.push(
      { command: "receive_stock_transfer", label: "Receive", blockedBy: policy.needsPick ? "pick_required" : undefined },
      { command: "cancel_stock_transfer", label: "Cancel transfer", blockedBy: policy.cancelBlockedBy },
    );
  }
  return { state: status, actions: actions.length ? actions : undefined, recovery: policy.recovery };
}

/** Receipt cannot exceed either the request or the physical pick, including a zero pick. */
export function stockTransferReceiptQty(ordered: number, picked: number | null): number {
  return Math.min(ordered, picked ?? ordered);
}

export type DeliveryWorkflowFacts = {
  delivered_at: string | null;
  outcome: DeliveryOutcome | null;
  routes: { departed_at: string | null; driver_user_id: string | null } | null;
  shipments: { invoice_timing: "now" | "on_delivery" } | null;
  stock_transfers: { status?: string } | null;
};

/** Query results never imply actor identity, and even an admin must depart first. */
export function deliveryBlock(delivery: Pick<DeliveryWorkflowFacts, "routes">, actor?: WorkflowActor): string | undefined {
  return delivery.routes?.departed_at ? driverBlock(delivery.routes.driver_user_id, actor) : "route_not_departed";
}

export function deliveryWorkflow(delivery: DeliveryWorkflowFacts, actor?: WorkflowActor): WorkflowDecision {
  if (delivery.delivered_at) {
    const state = delivery.outcome ?? "delivered";
    if (delivery.stock_transfers) {
      const status = delivery.stock_transfers.status;
      let recovery = "Delivery does not receive stock. Receive the transfer separately, or cancel a refused transfer.";
      if (status === "received") recovery = "The stock transfer has been received. Correct its destination with a new transfer; do not receive it again.";
      if (status === "cancelled") recovery = "The stock transfer has been cancelled. No stock moved; create a new transfer if it is still needed.";
      return { state, actions: [{ command: "get_stock_transfer", label: "Review stock transfer" }], recovery };
    }
    if (state === "partial" || state === "refused") return {
      state,
      attention: ["refused_goods"],
      actions: [{ command: "list_refused_returns", label: "Review refused beer" }],
      recovery: "A refusal does not restore stock. Review outstanding quantities before checking beer in; redelivery needs a new order.",
    };
    return { state };
  }
  const departed = Boolean(delivery.routes?.departed_at);
  const blockedBy = deliveryBlock(delivery, actor);
  return {
    state: departed ? "awaiting_outcome" : "not_departed",
    actions: [
      { command: "confirm_delivery", label: "Confirm delivery", blockedBy },
      ...(departed ? [{ command: "leave_delivery_for_later", label: "Leave for later", blockedBy }] : []),
    ],
    recovery: departed ? "The assigned driver or an admin can record this stop's outcome." : "Depart the route before confirming this stop.",
  };
}

type RefusedReturn = { invoice_timing: string; outstanding_qty: number };

/** Billing determines the correction, but only physically outstanding beer needs one. */
export function refusedReturnPolicy(lines: readonly RefusedReturn[]) {
  let outstanding = false;
  let checkIn = false;
  let credit = false;
  for (const line of lines) {
    if (!(Number(line.outstanding_qty) > 0)) continue;
    outstanding = true;
    if (line.invoice_timing === "on_delivery") checkIn = true;
    if (line.invoice_timing === "now") credit = true;
  }
  return { outstanding, checkIn, credit };
}

/** A refusal billed at ship needs a credit; deferred billing needs physical check-in only. */
export function refusedReturnsWorkflow(lines: readonly RefusedReturn[]): WorkflowDecision {
  const policy = refusedReturnPolicy(lines);
  if (!policy.outstanding) return { state: "no_outstanding_returns" };
  const actions: NonNullable<WorkflowDecision["actions"]> = [];
  if (policy.checkIn) actions.push({ command: "check_in_refused_return", label: "Check in refused beer" });
  if (policy.credit) actions.push({ command: "return_shipment", label: "Return and credit" });
  return { state: "refused_returns_pending", attention: ["physical_check_in_required"], actions,
    recovery: "Check in only beer physically returned. Beer billed at ship uses Return and credit; on-delivery refusals need no credit." };
}

export function replenishmentWorkflow(suggestions: readonly { suggested: number }[]): WorkflowDecision {
  if (suggestions.length === 0) return {
    state: "pars_not_set",
    actions: [{ command: "set_taproom_par", label: "Set taproom par" }],
    recovery: "Set a taproom par to get replenishment suggestions.",
  };
  if (!suggestions.some(suggestion => suggestion.suggested > 0)) return { state: "no_replenishment_needed" };
  return {
    state: "below_par", attention: ["replenishment_needed"],
    actions: [{ command: "create_replenishment_order", label: "Create replenishment order", blockedBy: "fulfillment_locations_required" }],
    recovery: "Choose the source and destination locations and review transfer quantities before creating the replenishment order.",
  };
}

export function shortfallsWorkflow(shortfalls: readonly unknown[]): WorkflowDecision {
  if (shortfalls.length === 0) return { state: "no_shortfalls" };
  return {
    state: "stock_shortfalls",
    attention: ["reservations_exceed_stock"],
    recovery: "Review the affected reservations and fulfillment sources. Stock on hand is below the amount reserved.",
  };
}

type OrderResult = {
  order: OrderWorkflowFacts;
  lines: { qty_picked: number | null; qty_refused?: number }[];
  events: { event: string }[];
  shipment: { deliveries: { outcome: DeliveryOutcome | null }[] } | null;
};

function orderWorkflow(data: OrderResult): WorkflowDecision {
  const { order, lines, events, shipment } = data;
  const outcome = shipment?.deliveries[0]?.outcome ?? null;
  const attention: string[] = [];
  if (order.needs_restock) attention.push("restock_pending");
  if (orderNeedsRepick(order)) attention.push("repick_required");
  const actions: NonNullable<WorkflowDecision["actions"]> = [];
  if (order.needs_restock) actions.push({ command: "confirm_restock", label: "Put back" });
  const next = orderLifecycleStep(order, outcome);
  switch (next) {
    case "submit": actions.push({ command: "submit_order", label: "Submit" }); break;
    case "confirm": actions.push({ command: "confirm_order", label: "Review and confirm" }); break;
    case "pick": actions.push({ command: "record_pick", label: "Pick", blockedBy: order.needs_restock ? "restock_pending" : undefined }); break;
    case "ship":
    case "complete transfer": {
      let blockedBy: string | undefined;
      if (order.needs_restock) blockedBy = "restock_pending";
      else if (lines.some(line => line.qty_picked == null)) blockedBy = "pick_counts_required";
      actions.push({ command: "ship_order", label: next === "ship" ? "Ship" : "Complete transfer", blockedBy });
      break;
    }
    case "delivered or returned": actions.push({ command: "list_routes", label: "Review delivery route" }); break;
  }
  if (outcome === "partial" || outcome === "refused") actions.push({ command: "list_refused_returns", label: "Review refused beer" });
  if (canReorderRefused(order, lines, events)) actions.push({ command: "reorder_refused_delivery", label: "Reorder refused beer" });
  return {
    state: order.status === "shipped" && outcome ? outcome : order.status,
    attention: attention.length ? attention : undefined,
    actions: actions.length ? actions : undefined,
    recovery: order.needs_restock ? "Put staged excess back before picking or shipping." : orderNeedsRepick(order) ? "Count the added or raised lines; the rest is already staged." : undefined,
  };
}

/** Only facts on successful authorized query results enter these decisions. */
export function fulfillmentWorkflow(name: string, data: unknown, actor?: WorkflowActor): WorkflowDecision | undefined {
  if (name === "list_refused_returns" && Array.isArray(data)) return refusedReturnsWorkflow(data);
  if (name === "replenishment_suggestions" && Array.isArray(data)) return replenishmentWorkflow(data);
  if (name === "get_shortfalls" && Array.isArray(data)) return shortfallsWorkflow(data);
  if (name === "list_stock_transfers" && Array.isArray(data)) return {
    state: data.length ? "matching_transfers" : "no_matching_transfers",
    actions: data.length ? [{ command: "get_stock_transfer", label: "Review a transfer" }] : undefined,
  };
  if (!data || typeof data !== "object") return undefined;
  if (name === "get_order" && "order" in data) return orderWorkflow(data as OrderResult);
  if (name === "list_orders" && "rows" in data && Array.isArray(data.rows)) {
    const orders = data.rows as OrderWorkflowFacts[];
    return {
      state: orders.length ? "orders_on_page" : "no_orders_on_page",
      attention: orders.some(order => order.needs_restock) ? ["restock_pending"] : undefined,
      actions: orders.length ? [{ command: "get_order", label: "Review an order" }] : undefined,
    };
  }
  if (name === "get_stock_transfer" && "transfer" in data) {
    // Registered queries supply their domain snapshots; this boundary erases only their TypeScript type.
    const result = data as { transfer: { status: string; deliveries: { delivered_at: string | null }[] } };
    return stockTransferWorkflow(result.transfer.status, result.transfer.deliveries?.some(stop => !stop.delivered_at));
  }
  if (name === "get_delivery_stop" && "delivery" in data) {
    const result = data as { delivery: DeliveryWorkflowFacts };
    return deliveryWorkflow(result.delivery, actor);
  }
  if (name === "list_routes" && "routes" in data) {
    const { routes, unassigned } = data as { routes: RouteWorkflowFacts[]; unassigned: unknown[] };
    let state = "no_matching_routes";
    if (routes.length) state = routes.some(route => !route.returned_at) ? "open_routes" : "returned_routes";
    const attention: string[] = [];
    const actions: NonNullable<WorkflowDecision["actions"]> = [];
    if (unassigned.length) {
      attention.push("unassigned_deliveries");
      actions.push({ command: "save_route", label: "Plan a route" });
    }
    let ready = false;
    let allowed = false;
    for (const route of routes) {
      if (routePhase(route) !== "ready_to_return") continue;
      ready = true;
      if (!driverBlock(route.driver_user_id, actor)) allowed = true;
    }
    if (ready) {
      attention.push("route_return_pending");
      let blockedBy: string | undefined;
      if (!allowed) blockedBy = actor ? "not_assigned_driver" : "driver_or_admin_required";
      actions.push({ command: "return_route", label: "Return a completed route", blockedBy });
    }
    return { state, attention: attention.length ? attention : undefined, actions: actions.length ? actions : undefined };
  }
  return undefined;
}
