import { remaining, type Route } from "./route";

// Quote a single stop in isolation. No space is held until the customer confirms all stops together.
export function quoteStop(route: Route, load: number) {
  return { fitsOnItsOwn: load <= remaining(route), binding: false };
}

// The route lock covers this check and update. The list is nonempty and validated upstream.
export function confirm(route: Route, stops: number[]) {
  const total = stops.reduce((sum, load) => sum + load, 0);
  if (total > remaining(route)) return "declined";
  route.booked += total;
  return "confirmed";
}
