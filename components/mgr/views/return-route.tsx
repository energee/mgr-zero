import { E } from "@/components/mgr/e";
import type { ReturnRouteStopView } from "@/lib/mgr/return-route-view";

/** A finished stop's row on the route: Done, or Check in while refused beer is still to come back. Empties are separate
 *  from refused beer, so Record empties shows with either. On a phone the two stack, or they would squeeze out the
 *  "awaiting check-in" text. */
export function CompletedStop({ stop }: { stop: ReturnRouteStopView }) {
  const title = stop.href ? E.link(stop.title, stop.href) : stop.title;
  const checkIn = stop.outstanding && stop.returnHref ? E.act(E.verb("Check in", stop.title), "attention", stop.returnHref) : null;
  const status = stop.needsCredit && !checkIn ? "refused · Admin or Sales records the return" : "awaiting check-in";
  const actions = <span className="flex flex-col items-end gap-1 md:flex-row md:items-center md:gap-2">
    {stop.outstanding ? checkIn : <span className="text-sm text-muted-foreground">Done</span>}
    {stop.emptiesHref && E.act(E.verb("Record empties", stop.title), "primary", stop.emptiesHref)}
  </span>;
  if (!stop.outstanding) return E.row(title, stop.detail, actions, "ok");
  return <div className="[&_[data-slot=item-description]]:line-clamp-none">
    {E.row(title, `${stop.detail} · ${stop.outstanding} ${status}`, actions, "w")}
  </div>;
}
