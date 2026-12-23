import { E } from "@/components/mgr/e";
import type { ReturnRouteStopView } from "@/lib/mgr/return-route-view";

export function CompletedStop({ stop }: { stop: ReturnRouteStopView }) {
  if (!stop.outstanding) return E.row(stop.title, stop.detail, "Done", "ok");
  const checkIn = stop.returnHref ? E.act("Check in", "attention", stop.returnHref) : null;
  return E.row(stop.title, `${stop.detail} · ${stop.outstanding} awaiting check-in`, checkIn, "w");
}
