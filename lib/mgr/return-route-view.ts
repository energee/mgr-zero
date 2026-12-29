// A stop with an outcome, whether or not the rest of the route is complete.
export type ReturnRouteStopView = {
  key: string;
  title: string;
  detail: string;
  href?: string;
  invoicedAtShip?: boolean;
  returnHref?: string;
  outstanding?: number;
};

