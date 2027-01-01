import { isUuid } from "@/lib/uuid";
// app/(app)/routes/[id]/page.tsx — one route. Planned: the builder
// (route-form.tsx → save_route, depart_route). Departed: the run (stops with
// delivered times, Deliver on every open stop, route-run.tsx →
// return_route). Returned: read-only with the return time.
import { E } from "@/components/mgr/e";
import { DriverRouteView } from "@/components/mgr/views/driver-route";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { recordEmptiesHref } from "@/lib/mgr/record-empties-link";
import { refusedReturnHref } from "@/lib/mgr/refused-return-link";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import "@/lib/commands/all";
import { notFound } from "next/navigation";
import { formatTime } from "@/lib/time-window";
import { deliveryOutcomeLabel } from "@/lib/mgr/order-status";
import { driverLabel, routeAddition, routeTitle, type RouteList } from "../labels";
import { RouteForm } from "../route-form";
import { ReturnRoute } from "../route-run";
import { cache } from "react";
import { orNotFound } from "@/lib/mgr/not-found";
import { canPlanRoute, driverBlock, routeReturnPolicy } from "@/lib/mgr/fulfillment-workflow";

const getRouteData = cache(async function getRouteData(id: string) {
  if (!isUuid(id)) notFound();
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  const list = await orNotFound(runCommand("list_routes", { id }, ctx, "this route")) as RouteList;
  const route = list.routes[0];
  if (!route) notFound();
  return { brewery, ctx, list, route };
});

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { route } = await getRouteData(id);
  return { title: routeTitle(route) };
}

export default async function RoutePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<{ add?: string }> }) {
  const { id } = await params;
  const { brewery, ctx, list, route } = await getRouteData(id);
  if (!route.departed_at) {
    const candidates = [
      ...route.stops.map((s) => ({ id: (s.shipment_id ?? s.stock_transfer_id)!, label: s.label, detail: s.detail ?? "", kind: s.shipment_id ? "shipment" as const : "transfer" as const })),
      ...list.unassigned,
    ];
    // Saving assigns the document. Keep the same form (including an open departure sheet)
    // on that refresh, but reopen it when a different Add to route link is followed.
    const requested = (await searchParams)?.add;
    const add = canPlanRoute(ctx) ? routeAddition(list, requested) : undefined;
    return <RouteForm key={`${route.id}:${requested ?? ""}`} route={route} add={add} candidates={candidates} drivers={list.drivers} today={list.today} actor={{ userId: ctx.userId, roles: ctx.roles }} />;
  }
  const openStops = route.stops.filter((s) => !s.delivered_at);
  const next = openStops[0];
  const driverVehicle = [driverLabel(route), route.vehicle].filter(Boolean).join(" · ");
  const departed = formatTime(route.departed_at, brewery.timeZone);
  const returnPolicy = routeReturnPolicy(route, openStops.length > 0, ctx);
  const action = route.returned_at ? E.status(`Returned ${formatTime(route.returned_at, brewery.timeZone)}`, "ok") : <ReturnRoute routeId={route.id} open={openStops.length} reason={returnPolicy.blockedBy && returnPolicy.blockedBy !== "open_stops" ? returnPolicy.recovery : undefined} />;
  const canDeliver = !driverBlock(route.driver_user_id, ctx);
  return (
    <DriverRouteView
      model={{
        title: routeTitle(route),
        backHref: "/routes",
        driverVehicle,
        departed,
        stops: route.stops.map((s) => {
          const stop = { key: s.id, title: `Stop ${s.stop_no} · ${s.label}` };
          if (s.delivered_at) {
            return {
              ...stop,
              detail: `${deliveryOutcomeLabel(s.outcome)} ${formatTime(s.delivered_at, brewery.timeZone)}`,
              outstanding: s.outstanding_qty,
              href: `/work/deliveries/${s.id}`,
              needsCredit: s.needs_credit,
              returnHref: s.outstanding_qty ? refusedReturnHref(ctx, s.id, s.needs_credit) : undefined,
              emptiesHref: recordEmptiesHref(ctx, s.customer_id, `/routes/${route.id}`),
            };
          }
          return { ...stop, detail: s.detail, next: s === next, deliverHref: canDeliver ? `/work/deliveries/${s.id}` : undefined };
        }),
      }}
      action={action}
    />
  );
}
