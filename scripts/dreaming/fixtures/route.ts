// One truck, one trip. All stops share the same cargo space; no second trip is available.
// The dispatcher holds the route lock. Loads are positive whole pallets, at most 100 per stop and 50 stops.
export type Route = { capacity: number; booked: number };
export function remaining(route: Route) {
  return route.capacity - route.booked;
}
