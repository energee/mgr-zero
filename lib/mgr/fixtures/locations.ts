// lib/mgr/fixtures/locations.ts — list_locations / list_bins snapshots for
// the Locations family inventory frames. Identities from demo.ts.
import { LOC_TAPROOM, LOC_WAREHOUSE } from "./demo";
import type { BinSnapshot } from "@/lib/mgr/bin-view";
import type { LocationSnapshot } from "@/lib/mgr/location-view";
import type { LocationBinsSnapshot } from "@/lib/mgr/location-bins-view";
import type { LocationsSnapshot } from "@/lib/mgr/locations-view";

const BIN_WALKIN = "00000000-0000-4000-8000-0000000000b1";
const BIN_COLD = "00000000-0000-4000-8000-0000000000b2";
const BIN_DRY = "00000000-0000-4000-8000-0000000000b3";

const TAPROOM_BINS = [
  { id: BIN_WALKIN, name: "Walk-in" },
  { id: BIN_COLD, name: "Cold" },
  { id: BIN_DRY, name: "Dry" },
] as const;

/** Settings → Locations: Warehouse units plus the Taproom, which pours, stores
 *  and ships from one building — the case a single `kind` could never say. */
export const locationsList: LocationsSnapshot = {
  locations: [
    { id: LOC_WAREHOUSE.id, name: LOC_WAREHOUSE.name, uses: ["warehouse"], units: 186 },
    { id: LOC_TAPROOM.id, name: LOC_TAPROOM.name, uses: ["storage", "taproom", "warehouse"], taps: 11, bins: 3 },
  ],
};

/** Taproom facts for Location detail. */
export const locationTaproom: LocationSnapshot = {
  location: { id: LOC_TAPROOM.id, name: LOC_TAPROOM.name, uses: ["storage", "taproom", "warehouse"] },
  timezone: "America/New_York",
};

/** Taproom Walk-in / Cold / Dry. `stock` is get_bin_move_stock's one row per
 *  stock identity: three in Walk-in, one in Cold, and Dry holds nothing. */
export const locationBinsTaproom: LocationBinsSnapshot = {
  bins: [...TAPROOM_BINS],
  stock: [
    { bin_id: BIN_WALKIN, kind: "sku", name: "Lantern Pils · Case", keg_size: null, lot_code: "L-104", qty: 24, unit: "case" },
    { bin_id: BIN_WALKIN, kind: "sku", name: "Meadow Pale · ½ bbl keg", keg_size: null, lot_code: null, qty: 3, unit: "keg" },
    { bin_id: BIN_WALKIN, kind: "keg", name: "Lantern kegs", keg_size: "sixth_bbl", lot_code: null, qty: 6, unit: "keg" },
    { bin_id: BIN_COLD, kind: "sku", name: "Nightfall Stout · Case", keg_size: null, lot_code: "N-031", qty: 8, unit: "case" },
  ],
};

/** Cold bin sheet. */
export const binCold: BinSnapshot = {
  name: "Cold",
};
