// app/(app)/routes/route-form.tsx — the Route builder (screen record Route):
// date, driver, vehicle, name, and the stops as a checklist of this route's
// documents plus every shipped order and picked transfer on no route, each
// checked stop with its stop number. Save route plan → save_route, and a new
// route's first save opens /routes/{id}, where Depart route waits; a later
// save stays on the page and says Route plan saved. Depart route →
// depart_route once the route is saved and the form holds no unsaved edit
// (routePlanEdited). A valid `add` appends one unsaved stop, on a new
// route or after a saved plan's last stop. A departed route is
// read-only here; route-run.tsx takes over.
"use client";

import { useState } from "react";
import { RouteView } from "@/components/mgr/views/route";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useCommandAction } from "@/lib/commands/use-command-form";
import type { StopDoc } from "@/lib/commands/delivery";
import { numberStops, routePlanEdited, toggleRouteStop, type RouteViewModel } from "@/lib/mgr/route-view";
import { driverOptions, routeTitle, type Driver, type Route } from "./labels";
import { canPlanRoute, routeDeparturePolicy, type WorkflowActor } from "@/lib/mgr/fulfillment-workflow";

export function RouteForm({ route, candidates, drivers, today, add, plannedRoutes, actor }: {
  route: Route | null; candidates: StopDoc[]; drivers: Driver[]; today: string;
  add?: string; plannedRoutes?: RouteViewModel["plannedRoutes"]; actor?: WorkflowActor;
}) {
  const router = useRouter();
  const [deliveryDate, setDeliveryDate] = useState(route?.delivery_date ?? today);
  const [driverUserId, setDriverUserId] = useState(route?.driver_user_id ?? "");
  const [vehicle, setVehicle] = useState(route?.vehicle ?? "");
  const [name, setName] = useState(route?.name ?? "");
  const [savedPlan, setSavedPlan] = useState(() => ({
    date: deliveryDate, driverId: driverUserId, vehicle, name,
    selection: Object.fromEntries((route?.stops ?? []).map(s => [(s.shipment_id ?? s.stock_transfer_id)!, s.stop_no])),
  }));
  // Older plans can have gaps. Save the displayed numbers before letting the driver depart.
  const [stops, setStops] = useState(() => add ? toggleRouteStop(savedPlan.selection, add, true) : numberStops(Object.keys(savedPlan.selection)));
  const { busy, pending, error, run } = useCommandAction(route?.id ?? "new-route");
  const delivered = new Set((route?.stops ?? []).filter((s) => s.delivered_at).map((s) => s.shipment_id ?? s.stock_transfer_id));
  const departure = route ? routeDeparturePolicy({ driver_user_id: savedPlan.driverId || null }, Object.keys(savedPlan.selection).length, actor) : undefined;
  const departReason = departure?.blockedBy ? departure.recovery : null;
  const readOnly = !canPlanRoute(actor);

  const input = () => ({
    id: route?.id, name: name || undefined, deliveryDate, driverUserId: driverUserId || undefined, vehicle: vehicle || undefined, note: route?.note ?? undefined,
    stops: candidates.filter((c) => c.id in stops).map((c) => ({ [c.kind === "shipment" ? "shipmentId" : "stockTransferId"]: c.id, stopNo: stops[c.id] })),
    // The plan this edit started from: the save is refused if someone else has changed the route since.
    expected: route ? { deliveryDate: savedPlan.date, driverUserId: savedPlan.driverId || null, stops: savedPlan.selection } : undefined,
  });
  // Depart route departs the saved route, so it waits while the form differs from the plan last saved:
  // the one the page opened on, then each one a save sent. The refreshed route arrives after the save
  // answers, so comparing with it would hold Depart route for a moment under the saved message.
  const plan = { date: deliveryDate, driverId: driverUserId, vehicle, name, selection: stops };
  const edited = route !== null && routePlanEdited(plan, savedPlan);
  function save() {
    void run("save_route", input(), (data) => {
      if (!route) return router.push(`/routes/${(data as { routeId: string }).routeId}`);
      setSavedPlan(plan);
      // An open route stays on the same fields after a save, so the message is the sign it saved.
      toast.success("Route plan saved");
    });
  }
  return <RouteView model={{
    title: route ? routeTitle(route) : "New route", backHref: "/routes",
    // Shipped delivery orders become stops, so the empty builder points to orders waiting to ship.
    ordersHref: "/orders?status=picked",
    ...plan, saved: Boolean(route), savedDriverId: route?.driver_user_id, edited,
    departReason, readOnly, plannedRoutes,
    confirmDepartureDate: savedPlan.date === today ? undefined : savedPlan.date,
    driverOptions: driverOptions(drivers, route),
    stops: candidates.map(candidate => ({ key: candidate.id, title: candidate.label, detail: candidate.detail, locked: delivered.has(candidate.id), warning: !(candidate.id in stops) })),
  }} controls={{ date: setDeliveryDate, driverId: setDriverUserId, vehicle: setVehicle, name: setName, selection: setStops }} busy={busy} blocked={Boolean(pending)} error={error}
    onSave={save} onDepart={route ? () => run("depart_route", { routeId: route.id }) : undefined}
  />;
}
