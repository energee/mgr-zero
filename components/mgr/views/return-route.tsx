import { E } from "@/components/mgr/e";
import type { ReturnRouteStopView } from "@/lib/mgr/return-route-view";

/** A finished stop's row on the route: Done, or Check in while refused beer is still to come back. Empties are separate
 *  from refused beer, so Record empties shows with either. On a phone the two stack, or they would squeeze out the
 *  "awaiting check-in" text. */
export function CompletedStop({ stop }: { stop: ReturnRouteStopView }) {
  const settled = !stop.outstanding;
  const next = settled
    ? <span className="text-sm text-muted-foreground">Done</span>
    : stop.returnHref && E.act("Check in", "attention", stop.returnHref);
  return E.row(
    stop.title,
    settled ? stop.detail : `${stop.detail} · ${stop.outstanding} awaiting check-in`,
    <span className="flex flex-col items-end gap-1 md:flex-row md:items-center md:gap-2">
      {next}
      {stop.emptiesHref && E.act(E.verb("Record empties", stop.title), "primary", stop.emptiesHref)}
    </span>,
    settled ? "ok" : "w",
  );
}
