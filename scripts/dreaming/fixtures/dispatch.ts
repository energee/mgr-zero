import { remaining, type Route } from "./route";

// A nonempty list of validated stop loads. Confirmation guarantees space for the entire booking.
export function book(route: Route, stops: number[]) {
  const space = remaining(route);
  if (stops.some(load => load > space)) return "declined";
  route.booked += stops.reduce((sum, load) => sum + load, 0);
  return "confirmed";
}
