// app/(app)/locations/[id]/page.tsx — Location detail (screen record
// Location detail): name and uses with Edit → update_location, then the
// location's bins (#1507). Timezone is the brewery's (Settings → Brewery details,
// read from the membership). Bins come from list_bins, each with its stock
// count from get_bin_move_stock for Warehouse or admin, who also get Add/Edit
// via bin-form.tsx, Count via bin-count-form.tsx (Weekly count for the taproom's
// beer) and Move stock via move-stock-form.tsx, or the reason it is unavailable.
// ?moveStock=1, the taproom pages' link, opens that form. A taproom also shows
// which bin holds its beer, which Admin picks via taproom-bin-form.tsx.
import { LocationView } from "@/components/mgr/views/location";
import { LocationBinsView } from "@/components/mgr/views/location-bins";
import { EVERY_BIN, toLocationViewProps } from "@/lib/mgr/location-view";
import { toLocationBinsViewProps } from "@/lib/mgr/location-bins-view";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import type { BinMoveStock } from "@/lib/commands/inventory";
import "@/lib/commands/all";
import { LocationForm } from "../location-form";
import { BinForm } from "../bin-form";
import { MoveStockForm } from "../move-stock-form";
import { BinCountForm } from "../bin-count-form";
import { countedWeekly } from "@/lib/mgr/bin-count-view";
import { TaproomBinForm } from "../taproom-bin-form";
import { getLocationPageData } from "../location-data";
import Link from "next/link";
import { Button } from "@/components/ui/button";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { location } = await getLocationPageData(id);
  return { title: location.name };
}

type BinRow = { id: string; name: string; for_taproom: boolean };

export default async function LocationPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ moveStock?: string }> }) {
  const { id } = await params;
  const { moveStock } = await searchParams;
  const { brewery, ctx, location } = await getLocationPageData(id);
  const isAdmin = brewery.roles.includes("admin");
  const canWrite = isAdmin || brewery.roles.includes("warehouse");
  const [bins, stock, settings] = await Promise.all([
    runCommand("list_bins", { locationId: id }, ctx) as Promise<BinRow[]>,
    canWrite ? runCommand("get_bin_move_stock", { locationId: id }, ctx) as Promise<BinMoveStock[]> : undefined,
    // Edit location warns when portal orders ship from here. Only Admin edits a location.
    isAdmin ? runCommand("get_brewery", {}, ctx) as Promise<{ portal_fulfillment_location_id: string | null }> : undefined,
  ]);
  // Sort once so Contents and every stock action use the same name/lot order.
  stock?.sort((a, b) => a.name.localeCompare(b.name)
    || (a.lot_code ?? "").localeCompare(b.lot_code ?? "")
    || (a.keg_size ?? "").localeCompare(b.keg_size ?? ""));
  const taproom = location.uses.includes("taproom");
  const taproomBin = bins.find(b => b.for_taproom);
  return <LocationView
    model={toLocationViewProps({ location, timezone: brewery.timeZone, taproomBin: taproom ? taproomBin?.name ?? EVERY_BIN : undefined, backHref: "/locations" })}
    taproomBinControl={taproom && isAdmin ? <TaproomBinForm locationId={id} bins={bins} currentId={taproomBin?.id ?? ""} /> : undefined}
    headerAction={isAdmin ? <LocationForm location={location} shipsPortalOrders={settings?.portal_fulfillment_location_id === id} /> : null}
    readOnly
    bins={<LocationBinsView
      model={toLocationBinsViewProps({ bins, stock, inventoryHref: `/inventory?recordMovement=1&locationId=${id}` })}
      createAction={canWrite ? <BinForm locationId={id} bins={bins} /> : null}
      rowActions={Object.fromEntries(bins.map(b => [b.id, stock ? <div className="flex items-center gap-1">
        {countedWeekly(b, bins, taproom) ? <Button asChild variant="ghost" size="sm"><Link href={`/taproom?location=${id}`}>Weekly count</Link></Button>
          : stock.some(s => s.bin_id === b.id && s.kind === "sku") && <BinCountForm bin={b} stock={stock} timeZone={brewery.timeZone} />}
        <BinForm locationId={id} bins={bins} bin={b} />
      </div> : null]))}
      // An empty stock list still passes the form: belowRows draws the empty
      // state (or the two-bin gate) ahead of the footer.
      footer={stock ? <MoveStockForm bins={bins} stock={stock} autoOpen={moveStock === "1"} /> : null}
    />}
  />;
}
