// What Weekly count, Tap board and Variance by brand share: the page header,
// and the empty state when the brewery has no taproom location.
import type { ReactNode } from "react";
import Link from "next/link";
import { E } from "@/components/mgr/e";
import { ScopePick, type ScopeOption } from "@/components/mgr/scope-pick";

/** Back link, title, links to the other two pages, then the taproom. A page leaves out its own href.
 *  `moveStockHref` opens the location's Move stock form, for staff who may restock the taproom.
 *  A lone taproom is named, not offered as a pick with a single option. */
export function TaproomHeader({ title, help, backHref, countHref, boardHref, varianceHref, moveStockHref, locations = [], location = "" }: {
  title: string; help?: ReactNode; backHref?: string; countHref?: string; boardHref?: string; varianceHref?: string; moveStockHref?: string; locations?: ScopeOption[]; location?: string;
}) {
  const links = [["Weekly count", countHref], ["Tap board", boardHref], ["Variance by brand", varianceHref], ["Move stock", moveStockHref]].filter(([, href]) => href);
  return <>
    {E.back("Beer", title, links.length > 0 && <div className="flex flex-wrap gap-3 text-sm">{links.map(([label, href]) => <Link key={label} className="underline" href={href!}>{label}</Link>)}</div>, backHref, help)}
    {locations.length > 1 ? <div className="md:w-64"><ScopePick label="Location" value={location} options={locations} /></div>
      : locations.length === 1 && <p className="text-sm text-muted-foreground">{locations[0].label}</p>}
  </>;
}

/** `locationsHref` is Locations for a user who may add a location, else null or
 *  absent: an admin gets the way to add one, everyone else is told who to ask. */
export const noTaproomLocations = (locationsHref: string | null | undefined) => locationsHref
  ? E.blank("No taproom locations yet.", undefined, E.btn("Add a location", "p", locationsHref))
  : E.blank("No taproom locations yet. Ask Admin to add one under Locations.");
