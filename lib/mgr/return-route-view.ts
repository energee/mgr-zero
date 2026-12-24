// A stop with an outcome, whether or not the rest of the route is complete.
export type ReturnRouteStopView = {
  key: string;
  title: string;
  detail: string;
  returnHref?: string;
  outstanding?: number;
};

