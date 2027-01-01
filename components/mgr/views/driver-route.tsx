// Active and returned routes use the same rows for stops with outcomes.
import type { ReactNode } from "react";
import { E } from "@/components/mgr/e";
import type { DriverRouteViewModel } from "@/lib/mgr/driver-route-view";
import { CompletedStop } from "./return-route";

export function DriverRouteView({
  model,
  action,
}: {
  model: DriverRouteViewModel;
  action?: ReactNode;
}) {
  return (
    <>
      {E.back("Deliveries", model.title, undefined, model.backHref)}
      {E.fld("Driver · vehicle", model.driverVehicle)}
      {E.fld("Departed", model.departed)}
      {model.stops.map(row => {
        if (!("next" in row)) return <CompletedStop key={row.key} stop={row} />;
        const deliver = row.deliverHref ? E.act(E.verb("Deliver", row.title), "info", row.deliverHref) : null;
        return <div key={row.key} className="wrap-anywhere [&_[data-slot=item-description]]:line-clamp-none">
          {E.row(row.title, <><span>{row.next ? "Next" : "Later"}</span>{row.detail && ` · ${row.detail}`}</>, deliver, row.next ? "w" : "")}
        </div>;
      })}
      {E.sp()}
      {action !== undefined ? action : E.btn("Return route")}
    </>
  );
}
