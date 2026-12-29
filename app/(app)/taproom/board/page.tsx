import { TapBoardView } from "@/components/mgr/views/tap-board";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { canRun } from "@/lib/commands/registry";
import { requirePagePermission, runPageQuery as runCommand } from "@/lib/mgr/page-query";
import { tapBoardSkus, type TapBoardSnapshot, type TapHistory, type TapInterval, type TapSkuSource } from "@/lib/mgr/tap-board-state";
import "@/lib/commands/all";
import { TapBoard } from "./tap-board";
import { navTitle } from "@/lib/mgr/nav";

export const metadata = { title: navTitle("/taproom/board") };

type Location = { id: string; name: string; uses: string[] };

export default async function TapBoardPage({ searchParams }: { searchParams: Promise<{ location?: string }> }) {
  const selected = await searchParams;
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  requirePagePermission(ctx, "list_open_taps", "Tap board");
  const [locations, kegSkus] = await Promise.all([
    runCommand("list_locations", { use: "taproom" }, ctx) as Promise<Location[]>,
    runCommand("list_skus", { packageType: "keg" }, ctx) as Promise<TapSkuSource[]>,
  ]);
  const location = locations.find((item) => item.id === selected.location) ?? locations[0];
  if (!location) return <TapBoardView state={{ snapshot: { open: [], history: [] }, sheet: null }} skus={[]} timeZone={brewery.timeZone} navigation={{ backHref: "/beer", locations: [], location: "", locationsHref: canRun(ctx, "create_location") ? "/locations" : null }} />;
  const [open, history, bins, stock] = await Promise.all([
    runCommand("list_open_taps", { locationId: location.id }, ctx) as Promise<TapInterval[]>,
    runCommand("list_tap_history", { locationId: location.id }, ctx) as Promise<TapHistory[]>,
    runCommand("list_bins", { locationId: location.id }, ctx) as Promise<{ name: string; for_taproom: boolean }[]>,
    runCommand("get_beer_overview", { taproomLocationId: location.id }, ctx) as Promise<{ taproomStock: { skuId: string; qty: number }[] }>,
  ]);
  const skus = tapBoardSkus(kegSkus, stock.taproomStock, open);
  const initial: TapBoardSnapshot = { open, history };

  return <TapBoard key={location.id} breweryId={brewery.id} locationId={location.id} initial={initial} skus={skus} timeZone={brewery.timeZone} navigation={{
    backHref: "/beer", countHref: `/taproom?location=${location.id}`, varianceHref: `/taproom/variance?location=${location.id}`,
    moveStockHref: canRun(ctx, "move_stock_bin") ? `/locations/${location.id}?moveStock=1` : undefined,
    skusHref: canRun(ctx, "create_sku") ? "/catalog" : null, taproomBin: bins.find(bin => bin.for_taproom)?.name,
    locations: locations.map(item => ({ value: item.id, label: item.name, href: `/taproom/board?location=${item.id}` })), location: location.id,
  }} />;
}
