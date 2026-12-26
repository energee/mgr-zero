// Active and returned routes use the same rows for stops with outcomes.
import { Fragment, type ReactNode } from "react";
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
        const deliver = row.deliverHref ? E.act("Deliver", "info", row.deliverHref) : null;
        return <Fragment key={row.key}>{E.row(row.title, row.next ? "Next" : "Later", deliver, row.next ? "w" : "")}</Fragment>;
      })}
      {E.sp()}
      {action !== undefined ? action : E.btn("Return route")}
    </>
  );
}
