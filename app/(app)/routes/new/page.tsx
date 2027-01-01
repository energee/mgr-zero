// app/(app)/routes/new/page.tsx — New route: the builder (route-form.tsx →
// save_route) over every shipped order and picked transfer on no route.
// ?add={id} (Add to route on Shipment done, a transfer or a Deliveries row) ticks that document.
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { runPageQuery as runCommand, requirePagePermission } from "@/lib/mgr/page-query";
import "@/lib/commands/all";
import { plannedRouteChoices, routeAddition, type RouteList } from "../labels";
import { RouteForm } from "../route-form";
import { navTitle } from "@/lib/mgr/nav";

export const metadata = { title: navTitle("/routes/new") };

export default async function NewRoutePage({ searchParams }: { searchParams: Promise<{ add?: string }> }) {
  const { add } = await searchParams;
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  requirePagePermission(ctx, "save_route");
  const list = await runCommand("list_routes", {}, ctx) as RouteList;
  const candidate = routeAddition(list, add);
  return <RouteForm key={candidate} route={null} candidates={list.unassigned} drivers={list.drivers} today={list.today}
    add={candidate} plannedRoutes={candidate ? plannedRouteChoices(list.routes, candidate) : undefined} actor={{ userId: ctx.userId, roles: ctx.roles }} />;
}
