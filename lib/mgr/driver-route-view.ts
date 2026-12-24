// lib/mgr/driver-route-view.ts — view-model for Driver route (departed run).
import type { ReturnRouteStopView } from "./return-route-view";

type OpenStop = {
  key: string;
  title: string;
  next: boolean;
  deliverHref?: string;
};

export type DriverRouteViewModel = {
  backHref?: string;
  title: string;
  driverVehicle: string;
  departed: string;
  stops: (OpenStop | ReturnRouteStopView)[];
};
