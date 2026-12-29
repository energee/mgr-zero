import { E } from "@/components/mgr/e";
import type { ReturnRouteStopView } from "@/lib/mgr/return-route-view";

export function CompletedStop({ stop }: { stop: ReturnRouteStopView }) {
  const title = stop.href ? E.link(stop.title, stop.href) : stop.title;
  if (!stop.outstanding) return E.row(title, stop.detail, "Done", "ok");
  const checkIn = stop.returnHref ? E.act("Check in", "attention", stop.returnHref) : null;
  const status = stop.invoicedAtShip && !checkIn ? "refused · Admin or Sales records the return" : "awaiting check-in";
  return <div className="[&_[data-slot=item-description]]:line-clamp-none">
    {E.row(title, `${stop.detail} · ${stop.outstanding} ${status}`, checkIn, "w")}
  </div>;
}
