import type { ParsViewModel } from "./pars-view";

export type ReplenishmentSuggestion = { skuId: string; sku: string; par: number; onHand: number; onOrder: number; suggested: number };
export type ReplenishmentAllocation = { id: string; skuId: string; sku: string; qty: number };
/** What the order is checked against: on hand by location and SKU, and what can still be promised by SKU. */
export type ReplenishmentStock = { onHand: { location_id: string; sku_id: string; qty: number }[]; available: { sku_id: string; qty: number }[] };
export type ReplenishmentShortfall = { skuId: string; onHand: number; onTap?: number; allocated: number; atp: number; detail: ParsViewModel };

export type ReplenishmentViewModel = {
  backHref?: string;
  locationId: string | null;
  locationName: string | null;
  locations: { value: string; label: string; href?: string }[];
  /** Where the stock can come from: every location but the taproom being replenished. */
  sources: { id: string; name: string }[];
  suggestions: ReplenishmentSuggestion[];
  /** The suggested SKUs' stock. Without it nothing is called short. */
  stock?: ReplenishmentStock;
  allocations: ReplenishmentAllocation[];
  shortfalls: ReplenishmentShortfall[];
  /** May set pars and set or release standing allocations. Every role that opens the page can create the order. */
  canEdit: boolean;
  skuFilter?: string;
  locationsHref?: string;
  allShortfallsHref?: string;
};
