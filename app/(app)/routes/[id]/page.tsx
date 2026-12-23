import { isUuid } from "@/lib/uuid";
// app/(app)/routes/[id]/page.tsx — one route. Planned: the builder
// (route-form.tsx → save_route, depart_route). Departed: the run (stops with
// delivered times, Deliver on the next open stop, route-run.tsx →
// return_route). Returned: read-only with the return time.
import { E } from "@/components/mgr/e";
import { DriverRouteView } from "@/components/mgr/views/driver-route";
import { ReturnRouteView } from "@/components/mgr/views/return-route";
import { getActiveBrewery } from "@/lib/brewery";
import { formatDate } from "@/lib/date-format";
import { buildContext } from "@/lib/commands/context";
import { canRun } from "@/lib/commands/registry";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import "@/lib/commands/all";
import { notFound } from "next/navigation";
import { formatTime } from "@/lib/time-window";
import { deliveryOutcomeLabel } from "@/lib/mgr/order-status";
import { driverLabel, type RouteList, type Stop } from "../labels";
import { RouteForm } from "../route-form";
import { ReturnRoute } from "../route-run";
import { navTitle } from "@/lib/mgr/nav";
import { cache } from "react";
import { orNotFound } from "@/lib/mgr/not-found";
import { routeReturnPolicy } from "@/lib/mgr/fulfillment-workflow";

const getRouteData = cache(async function getRouteData(id: string) {
  if (!isUuid(id)) notFound();
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  const list = await orNotFound(runCommand("list_routes", { id }, ctx)) as RouteList;
  const route = list.routes[0];
  if (!route) notFound();
  return { brewery, ctx, list, route };
});

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await getRouteData(id);
  return { title: navTitle("/routes") };
}

export default async function RoutePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { brewery, ctx, list, route } = await getRouteData(id);
  const title = `${route.name ?? "Route"} · ${formatDate(route.delivery_date)}`;
  if (!route.departed_at) {
    const candidates = [
      ...route.stops.map((s) => ({ id: (s.shipment_id ?? s.stock_transfer_id)!, label: s.label, kind: s.shipment_id ? "shipment" as const : "transfer" as const })),
      ...list.unassigned,
    ];
    return <RouteForm key={route.id} route={route} candidates={candidates} drivers={list.drivers} today={list.today} actor={{ userId: ctx.userId, roles: ctx.roles }} />;
  }
  const openStops = route.stops.filter((s) => !s.delivered_at);
  const next = openStops[0];
  const driverVehicle = [driverLabel(route), route.vehicle].filter(Boolean).join(" · ");
  const departed = formatTime(route.departed_at, brewery.timeZone);
  function checkInHref(stop: Stop): string | undefined {
    if (!stop.outstanding_qty) return;
    const command = stop.invoice_timing === "now" ? "return_shipment" : "check_in_refused_return";
    if (canRun(ctx, command)) return `/work/deliveries/${stop.id}/return`;
  }
  const returnPolicy = routeReturnPolicy(route, openStops.length > 0, ctx);
  const action = route.returned_at ? E.status(`Returned ${formatTime(route.returned_at, brewery.timeZone)}`, "ok") : <ReturnRoute routeId={route.id} open={openStops.length} reason={returnPolicy.blockedBy && returnPolicy.blockedBy !== "open_stops" ? returnPolicy.recovery : undefined} />;
  if (openStops.length === 0) {
    return (
      <ReturnRouteView
        model={{
          title,
          backHref: "/routes",
          driverVehicle,
          departed,
          stops: route.stops.map((s) => ({
            key: s.id,
            title: `Stop ${s.stop_no} · ${s.label}`,
            outstanding: s.outstanding_qty,
            returnHref: checkInHref(s),
            detail: s.delivered_at ? `${deliveryOutcomeLabel(s.outcome)} ${formatTime(s.delivered_at, brewery.timeZone)}` : "",
          })),
        }}
        action={action}
      />
    );
  }
  return (
    <DriverRouteView
      model={{
        title,
        backHref: "/routes",
        driverVehicle,
        departed,
        stops: route.stops.map((s) => {
          const isNext = s.id === next?.id;
          if (s.delivered_at) {
            const outstanding = s.outstanding_qty ? ` · ${s.outstanding_qty} awaiting check-in` : "";
            const done = { key: s.id, title: `Stop ${s.stop_no} · ${s.label}`, detail: `${deliveryOutcomeLabel(s.outcome)} ${formatTime(s.delivered_at, brewery.timeZone)}${outstanding}` };
            const href = checkInHref(s);
            return s.outstanding_qty
              ? { ...done, verb: href ? "Check in" : undefined, href, warning: true }
              : { ...done, trailing: "Done", ok: true };
          }
          return {
            key: s.id,
            title: `Stop ${s.stop_no} · ${s.label}`,
            detail: isNext ? "Next" : "Later",
            verb: isNext ? "Deliver" : undefined,
            href: isNext ? `/work/deliveries/${s.id}` : undefined,
            warning: isNext,
          };
        }),
      }}
      linkRows
      action={action}
    />
  );
}
