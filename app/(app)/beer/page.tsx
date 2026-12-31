// app/(app)/beer/page.tsx — the Beer landing: one row per area with the count
// that area has to say for itself (get_beer_overview), each opening its
// dedicated page. Each role sees only the rows its sidebar offers (#1513), and
// Warehouse also sees Locations, which it has no sidebar entry for (#2464).
// Taproom staff see taproom-location stock, pars and beer on the way plus the live weekly count, tap
// board, and brand variance pages.
import { BeerView } from "@/components/mgr/views/beer";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import { taproomBeerView, toBeerViewProps, type BeerOverview, type TaproomStockRow } from "@/lib/mgr/beer-view";
import "@/lib/commands/all";
import { navTitle } from "@/lib/mgr/nav";

export const metadata = { title: navTitle("/beer") };

export default async function BeerPage() {
  const brewery = await getActiveBrewery();
  const o = (await runCommand("get_beer_overview", {}, await buildContext(brewery.id))) as BeerOverview | { taproomStock: TaproomStockRow[] };
  if ("taproomStock" in o) {
    return <BeerView model={taproomBeerView(o.taproomStock)} linkRows />;
  }
  return (
    <BeerView
      model={toBeerViewProps({ overview: o, roles: brewery.roles })}
      linkRows
    />
  );
}
