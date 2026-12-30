// A stop with an outcome, whether or not the rest of the route is complete.
export type ReturnRouteStopView = {
  key: string;
  title: string;
  detail: string;
  href?: string;
  needsCredit?: boolean;
  returnHref?: string;
  outstanding?: number;
  /** Customer keg balance, on a customer stop for a role that can open it (recordEmptiesHref). */
  emptiesHref?: string;
};

