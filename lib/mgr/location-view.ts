// lib/mgr/location-view.ts — view-model for Location detail's facts
// (list_locations); its Bins section is LocationBinsView's (#1507).
import type { LocationUse } from "./enums";
import { locationUsesLabel, timezoneLabel } from "./labels";

/** What Taproom bin reads when none is named: all stock here is the taproom's. */
export const EVERY_BIN = "Every bin here";

export type LocationViewModel = {
  backHref?: string;
  name: string;
  /** Every use this place is put to, as stored; the Uses picker selects these. */
  uses: LocationUse[];
  /** The same uses as staff read them: "Storage · Taproom · Warehouse". */
  usesLabel: string;
  timezone: string;
  /** The bin holding the taproom's beer, or EVERY_BIN; absent when the place is no taproom. */
  taproomBin?: string;
};

export type LocationSnapshot = {
  location: { id: string; name: string; uses: LocationUse[] };
  /** The brewery's IANA zone (Settings → Brewery details); a location has none of its own. */
  timezone: string;
  taproomBin?: string;
  backHref?: string;
};

/** Whether saving these uses stops every buyer from ordering: portal orders ship from here, which needs Warehouse,
 *  and the edit takes it away. False when Warehouse was already gone, which Settings reports. */
export function stopsPortalOrders(shipsPortalOrders: boolean, saved: LocationUse[], chosen: LocationUse[]): boolean {
  return shipsPortalOrders && saved.includes("warehouse") && !chosen.includes("warehouse");
}

export function toLocationViewProps({
  location,
  timezone,
  taproomBin,
  backHref,
}: LocationSnapshot): LocationViewModel {
  return {
    backHref,
    name: location.name,
    uses: location.uses,
    usesLabel: locationUsesLabel(location.uses),
    timezone: `Brewery default · ${timezoneLabel(timezone)}`,
    taproomBin,
  };
}
