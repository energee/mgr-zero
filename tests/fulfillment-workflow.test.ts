import { describe, expect, it } from "vitest";
import { fulfillmentWorkflow, deliveryWorkflow, orderNextStep, canPlanRoute, routeDeparturePolicy, routePhase, routeReturnPolicy, stockTransferWorkflow, type DeliveryWorkflowFacts, type OrderWorkflowFacts, type RouteWorkflowFacts } from "@/lib/mgr/fulfillment-workflow";
import { nextAction, shownState } from "@/lib/mgr/order-status";
import { toTransferDetailViewProps } from "@/lib/mgr/transfer-detail-view";
import { toOrderViewProps } from "@/lib/mgr/order-view";
import { orderPickedRestock } from "./fixtures/orders";

const picker = { userId: "driver", roles: ["warehouse"] };
const otherDriver = { userId: "other", roles: ["warehouse"] };
const admin = { userId: "admin", roles: ["admin"] };

function orderResult(order: Partial<OrderWorkflowFacts> = {}) {
  return {
    order: { status: "confirmed", needs_restock: false, kind: "wholesale", pickup: false, ...order } satisfies OrderWorkflowFacts,
    lines: [{ qty_picked: 2, qty_refused: 0 }] as { qty_picked: number | null; qty_refused: number; qty_refusal_corrected?: number }[], events: [] as { event: string }[], shipment: null as { deliveries: { outcome: "delivered" | "partial" | "refused" | null }[] } | null,
  };
}

const route: RouteWorkflowFacts = {
  departed_at: "departed", returned_at: null, driver_user_id: "driver", stops: [{ delivered_at: null }],
};
const stop: DeliveryWorkflowFacts = {
  delivered_at: null, outcome: null, routes: route,
  shipments: { invoice_timing: "on_delivery" }, stock_transfers: null,
};

describe("fulfillment order decisions", () => {
  it("puts staged excess before a repick without replacing the lifecycle state", () => {
    const data = orderResult({ needs_restock: true, repick_since: "changed" });
    const decision = fulfillmentWorkflow("get_order", data)!;
    expect(decision.state).toBe("confirmed");
    expect(decision.attention).toEqual(["restock_pending", "repick_required"]);
    expect(decision.actions).toEqual([
      { command: "confirm_restock", label: "Put back" },
      { command: "record_pick", label: "Pick", blockedBy: "restock_pending" },
    ]);
    expect(orderNextStep(data.order)).toBe("put back");
    expect(fulfillmentWorkflow("get_order", orderResult({ repick_since: "changed" }))?.actions)
      .toContainEqual({ command: "record_pick", label: "Pick", blockedBy: undefined });
  });

  it("keeps Complete transfer consistent between detail, list and guidance", () => {
    const data = orderResult({ status: "picked", kind: "taproom_transfer" });
    expect(shownState("picked", false, null, false, "taproom_transfer").next).toBe("complete transfer");
    const model = toOrderViewProps({ ...orderPickedRestock, order: { ...orderPickedRestock.order, needs_restock: false, kind: "taproom_transfer" } });
    expect(model.next).toBe("Next: Complete transfer");
    expect(nextAction("picked", false, "order", ["warehouse"], true).verb).toBe("Complete transfer");
    expect(fulfillmentWorkflow("get_order", data)?.actions).toContainEqual({ command: "ship_order", label: "Complete transfer", blockedBy: undefined });
    expect(shownState("shipped", false, null, false, "taproom_transfer").next).toBe("none");
  });

  it("does not allow shipping before put-back or before every picked count exists", () => {
    const data = orderResult({ status: "picked", needs_restock: true });
    data.lines.push({ qty_picked: null, qty_refused: 0 });
    expect(fulfillmentWorkflow("get_order", data)?.actions).toContainEqual({ command: "ship_order", label: "Ship", blockedBy: "restock_pending" });
    data.order.needs_restock = false;
    expect(fulfillmentWorkflow("get_order", data)?.actions).toContainEqual({ command: "ship_order", label: "Ship", blockedBy: "pick_counts_required" });
  });

  it("keeps restock work on cancelled orders and delivered pickups", () => {
    for (const status of ["cancelled", "shipped"] as const) {
      const decision = fulfillmentWorkflow("get_order", orderResult({ status, pickup: true, needs_restock: true }))!;
      expect(decision.state).toBe(status);
      expect(decision.actions).toContainEqual({ command: "confirm_restock", label: "Put back" });
      expect(decision.actions?.some(action => action.command === "ship_order")).toBe(false);
    }
  });

  it("retires a refused reorder after its event and does not treat delivery as stock check-in", () => {
    const data = orderResult({ status: "shipped" });
    data.lines[0].qty_refused = 1;
    data.shipment = { deliveries: [{ outcome: "partial" }] };
    expect(fulfillmentWorkflow("get_order", data)?.actions).toContainEqual({ command: "reorder_refused_delivery", label: "Reorder refused beer" });
    // Beer an Admin corrected to delivered is not reordered.
    data.lines[0].qty_refusal_corrected = 1;
    expect(fulfillmentWorkflow("get_order", data)?.actions).not.toContainEqual(expect.objectContaining({ command: "reorder_refused_delivery" }));
    data.lines[0].qty_refusal_corrected = 0;
    data.events.push({ event: "reorder_created" });
    const decision = fulfillmentWorkflow("get_order", data)!;
    expect(decision.state).toBe("partial");
    expect(decision.actions).toEqual([{ command: "list_refused_returns", label: "Review refused beer" }]);
  });
});

describe("delivery and route decisions", () => {
  it("requires departure and verified driver identity without calling a closed stop actionable", () => {
    expect(deliveryWorkflow({ ...stop, routes: null }, admin).actions?.[0].blockedBy).toBe("route_not_departed");
    expect(deliveryWorkflow(stop).actions?.[0].blockedBy).toBe("driver_or_admin_required");
    expect(fulfillmentWorkflow("get_delivery_stop", { delivery: stop, lines: [], invoice: null, signers: [] }, otherDriver)?.actions?.[0].blockedBy).toBe("not_assigned_driver");
    expect(deliveryWorkflow(stop, picker).actions?.[0].blockedBy).toBeUndefined();
    expect(deliveryWorkflow(stop, admin).actions?.[0].blockedBy).toBeUndefined();
    expect(deliveryWorkflow({ ...stop, delivered_at: "closed", outcome: null }, picker)).toEqual({ state: "delivered" });
  });

  it("requires the current Warehouse role even when the assigned driver's identity still matches", () => {
    const formerDriver = { userId: picker.userId, roles: ["sales"] };
    expect(deliveryWorkflow(stop, formerDriver).actions?.[0].blockedBy).toBe("warehouse_role_required");
    expect(routeReturnPolicy(route, false, formerDriver).blockedBy).toBe("warehouse_role_required");
    expect(canPlanRoute(formerDriver)).toBe(false);
    expect(routeDeparturePolicy(route, 1, formerDriver).blockedBy).toBe("warehouse_role_required");
    expect(deliveryWorkflow(stop, { ...formerDriver, roles: ["sales", "warehouse"] }).actions?.[0].blockedBy).toBeUndefined();
  });

  it("sends refused transfers to their own detail, never to beer check-in", () => {
    const decision = deliveryWorkflow({ ...stop, delivered_at: "closed", outcome: "refused", stock_transfers: { status: "in_transit" }, shipments: null });
    expect(decision.actions).toEqual([{ command: "get_stock_transfer", label: "Review stock transfer" }]);
    expect(decision.recovery).toContain("does not receive stock");
  });

  it("does not describe received or cancelled transfers as still in transit", () => {
    for (const status of ["received", "cancelled"]) {
      const decision = deliveryWorkflow({ ...stop, delivered_at: "closed", outcome: "refused", shipments: null, stock_transfers: { status } });
      expect(decision.recovery).toContain(`has been ${status}`);
      expect(decision.actions).toEqual([{ command: "get_stock_transfer", label: "Review stock transfer" }]);
    }
  });

  it("returns only after stop outcomes, regardless of outstanding refused beer", () => {
    expect(routeReturnPolicy(route, true, picker).blockedBy).toBe("open_stops");
    expect(routeReturnPolicy(route, true, admin).blockedBy).toBe("open_stops");
    const completed = { ...route, stops: [{ delivered_at: "closed", outstanding_qty: 3 }] };
    expect(routePhase(completed)).toBe("ready_to_return");
    expect(routeReturnPolicy(completed, false, picker).blockedBy).toBeUndefined();
    expect(routeReturnPolicy(completed, false, otherDriver).blockedBy).toBe("not_assigned_driver");
    expect(routePhase({ ...completed, returned_at: "returned" })).toBe("returned");
  });

  it("requires stops and permits an admin to depart without an assigned driver", () => {
    expect(routeDeparturePolicy({ driver_user_id: null }, 1, admin).blockedBy).toBeUndefined();
    expect(routeDeparturePolicy({ driver_user_id: null }, 1, picker).blockedBy).toBe("not_assigned_driver");
    expect(routeDeparturePolicy(route, 0, picker).blockedBy).toBe("stops_required");
    expect(routeDeparturePolicy(route, 1, picker).blockedBy).toBeUndefined();
  });

  it("treats route lists as aggregates and does not confuse filtered returned rows with no open routes overall", () => {
    const decision = fulfillmentWorkflow("list_routes", { routes: [{ ...route, returned_at: "returned" }], unassigned: [] }, picker)!;
    expect(decision.state).toBe("returned_routes");
    expect(decision.actions).toBeUndefined();
    const multiple = fulfillmentWorkflow("list_routes", { routes: [route, { ...route, stops: [{ delivered_at: "closed" }] }], unassigned: [] }, picker)!;
    expect(multiple.actions).toEqual([{ command: "return_route", label: "Return a completed route", blockedBy: undefined }]);
  });
});

describe("stock and replenishment decisions", () => {
  it("counts kegs on tap in the reason for a shortfall", () => {
    expect(fulfillmentWorkflow("get_shortfalls", [])?.state).toBe("no_shortfalls");
    expect(fulfillmentWorkflow("get_shortfalls", [{}])?.recovery).toContain("less our own kegs on tap");
  });
  it("keeps list guidance scoped to returned rows and uses detail reads instead of blind writes", () => {
    const orders = fulfillmentWorkflow("list_orders", { rows: [{ status: "cancelled", needs_restock: true }], nextCursor: "next" })!;
    expect(orders.attention).toEqual(["restock_pending"]);
    expect(orders.actions).toEqual([{ command: "get_order", label: "Review an order" }]);
    expect(fulfillmentWorkflow("list_orders", { rows: [], total: 5, page: 2 })?.state).toBe("no_orders_on_page");
    expect(fulfillmentWorkflow("list_stock_transfers", [{ status: "submitted" }, { status: "received" }])?.actions)
      .toEqual([{ command: "get_stock_transfer", label: "Review a transfer" }]);
  });

  it("keeps the submitted Receive UI while telling machines to pick first", () => {
    const decision = fulfillmentWorkflow("get_stock_transfer", { transfer: { status: "submitted" }, lines: [], bins: [] })!;
    expect(decision.actions).toContainEqual({ command: "receive_stock_transfer", label: "Receive", blockedBy: "pick_required" });
    const model = toTransferDetailViewProps({ timeZone: "America/New_York", transfer: { id: "transfer", transfer_no: 1, status: "submitted", created_at: "2026-12-25T02:00:00Z", received_at: null, from_name: "Warehouse", to_name: "Storage" }, lines: [] });
    expect(model.nextVerb).toBe("Receive");
    expect(stockTransferWorkflow("received").actions).toBeUndefined();
    expect(stockTransferWorkflow("cancelled").actions).toBeUndefined();
  });

  it("blocks cancelling an open route stop but allows cancellation after refusal", () => {
    const transfer = { status: "in_transit", deliveries: [{ delivered_at: null as string | null }] };
    const decision = fulfillmentWorkflow("get_stock_transfer", { transfer })!;
    expect(decision.actions).toContainEqual({ command: "cancel_stock_transfer", label: "Cancel transfer", blockedBy: "open_route_stop" });
    transfer.deliveries[0].delivered_at = "refused";
    expect(fulfillmentWorkflow("get_stock_transfer", { transfer })?.actions).toContainEqual({ command: "cancel_stock_transfer", label: "Cancel transfer", blockedBy: undefined });
    expect(stockTransferWorkflow("received", true).actions).toBeUndefined();
    expect(stockTransferWorkflow("cancelled", true).actions).toBeUndefined();
  });

  it("handles mixed refusal billing without selecting the first row", () => {
    const lines = [{ outstanding_qty: 2, invoice_timing: "on_delivery" }, { outstanding_qty: 1, invoice_timing: "now" }];
    expect(fulfillmentWorkflow("list_refused_returns", lines)?.actions).toEqual([
      { command: "check_in_refused_return", label: "Check in refused beer" },
      { command: "return_shipment", label: "Return and credit" },
    ]);
    expect(fulfillmentWorkflow("list_refused_returns", [{ outstanding_qty: 0, invoice_timing: "now" }])?.state).toBe("no_outstanding_returns");
  });

  it("distinguishes missing pars from satisfied pars and asks for fulfillment locations before creating", () => {
    expect(fulfillmentWorkflow("replenishment_suggestions", [])?.state).toBe("pars_not_set");
    expect(fulfillmentWorkflow("replenishment_suggestions", [{ suggested: 0 }])?.state).toBe("no_replenishment_needed");
    expect(fulfillmentWorkflow("replenishment_suggestions", [{ suggested: 0 }, { suggested: 3 }])?.actions?.[0].blockedBy).toBe("fulfillment_locations_required");
  });
});
