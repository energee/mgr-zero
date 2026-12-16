// The empty state Weekly count, Tap board and Variance by brand share when the
// brewery has no taproom location.
import { E } from "@/components/mgr/e";

/** `locationsHref` is Locations for a user who may add a location, else null or
 *  absent: an admin gets the way to add one, everyone else is told who to ask. */
export const noTaproomLocations = (locationsHref: string | null | undefined) => locationsHref
  ? E.blank("No taproom locations yet.", undefined, E.btn("Add a location", "p", locationsHref))
  : E.blank("No taproom locations yet. Ask Admin to add one under Locations.");
