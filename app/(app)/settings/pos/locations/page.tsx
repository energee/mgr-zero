import { redirect } from "next/navigation";
import { requireAdminContext } from "@/lib/brewery";
import { E } from "@/components/mgr/e";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import type { PosLocationRow } from "@/lib/mgr/pos-view";
import "@/lib/commands/all";
import { PosRouteSheet, SquareLocationsControl } from "@/components/mgr/views/pos-controls";
import { navTitle } from "@/lib/mgr/nav";

export const metadata = { title: navTitle("/settings/pos/locations") };

type ObservedLocation = { externalLocationId: string; name: string | null; status: string | null; available: boolean; mappingLabel: string | null; mgrLocationId: string | null };

export default async function SquareLocationsPage() {
  const { ctx } = await requireAdminContext("Square locations");
  const { connected } = await runCommand("get_square_connected", {}, ctx) as { connected: boolean };
  if (!connected) redirect("/settings/pos");
  const [observed, locations] = await Promise.all([
    runCommand("list_pos_locations", {}, ctx) as Promise<ObservedLocation[]>,
    runCommand("list_locations", {}, ctx) as Promise<{ id: string; name: string }[]>,
  ]);
  const rows: PosLocationRow[] = observed.map(row => ({
    externalLocationId: row.externalLocationId, name: row.name ?? row.externalLocationId,
    mgrLocationId: row.mgrLocationId ?? "",
  }));
  return <>{E.back("Point of sale", "Square locations", undefined, "/settings/pos")}<PosRouteSheet title="Square locations" backHref="/settings/pos"><SquareLocationsControl rows={rows} locations={locations} posHref="/settings/pos" /></PosRouteSheet></>;
}
