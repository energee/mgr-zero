// lib/mgr/driver-route-view.ts — view-model for Driver route (departed run).
import type { ReturnRouteStopView } from "./return-route-view";

type OpenStop = {
  key: string;
  title: string;
  detail?: string;
  /** The lowest open stop; the driver may still deliver any other first. */
  next: boolean;
  /** Set on every open stop for the assigned driver and Admin. */
  deliverHref?: string;
};

export type DriverRouteViewModel = {
  backHref?: string;
  title: string;
  driverVehicle: string;
  departed: string;
  stops: (OpenStop | ReturnRouteStopView)[];
};
