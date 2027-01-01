import { OUNCES_PER_BBL } from "@/lib/volume";
import { branded, LOC_TAPROOM, LOC_WAREHOUSE, LOCATIONS, RIDGELINE, SKU_HAZY, SKU_PILS, SKU_STOUT } from "./demo";
import type { PickSnapshot } from "@/lib/mgr/pick-view";
import type { ReturnCreditSnapshot } from "@/lib/mgr/return-credit-view";
import type { ShipSnapshot } from "@/lib/mgr/ship-view";
import type { ShipmentDoneSnapshot } from "@/lib/mgr/shipment-done-view";
import type { ShortPickSnapshot } from "@/lib/mgr/short-pick-view";

const ORDER_231 = "00000000-0000-4000-8000-000000000231";

const BBL_HAZY = 0.5;

const BBL_PILS = (24 * 16) / OUNCES_PER_BBL;

const ridgeline = {
  id: ORDER_231,
  order_no: 231,
  from_location_id: LOC_WAREHOUSE.id,
  customers: { name: RIDGELINE.name },
  ship_tos: { label: "Main", country: "US", city: "Phoenixville", state: "PA" },
};

const line = (
  id: string,
  sku: { sku_id: string; name: string; unit_price_cents: number },
  qty_ordered: number,
  qty_picked: number | null,
  qty_shipped: number | null = null,
  bbl_per_unit?: number,
) => ({
  id,
  sku_id: sku.sku_id,
  qty_ordered,
  qty_picked,
  qty_shipped,
  unit_price_cents: sku.unit_price_cents,
  bbl_per_unit,
  skus: { name: sku.name },
});

export const orderPick: PickSnapshot = {
  order: { id: ORDER_231, order_no: 231, from_location_id: LOC_WAREHOUSE.id, requested_ship_date: "2026-09-10", customers: { name: RIDGELINE.name } },
  lines: [
    { ...line("l-hazy", SKU_HAZY, 4, null), skus: branded(SKU_HAZY) },
    { ...line("l-pils", SKU_PILS, 10, null), skus: branded(SKU_PILS) },
    { ...line("l-stout", SKU_STOUT, 2, null), skus: branded(SKU_STOUT) },
  ],
  sourceOnHand: [SKU_HAZY, SKU_PILS, SKU_STOUT].map(({ sku_id }) => ({ sku_id, qty: 40 })),
  locations: LOCATIONS,
};

export const orderShortPick: ShortPickSnapshot = {
  order: {
    id: ORDER_231,
    order_no: 231,
    from_location_id: LOC_WAREHOUSE.id,
    customers: { name: RIDGELINE.name },
  },
  line: { ...line("l-pils", SKU_PILS, 10, 7), unit: "cases" },
  locations: LOCATIONS,
};

export const orderShipInvoice: ShipSnapshot = {
  order: ridgeline,
  lines: [
    line("l-hazy", SKU_HAZY, 4, 4, 4, BBL_HAZY),
    line("l-pils", SKU_PILS, 10, 10, 9, BBL_PILS),
  ],
  locations: LOCATIONS,
  invoiceTiming: "now",
};

export const orderShipOnDelivery: ShipSnapshot = {
  order: ridgeline,
  lines: [
    line("l-hazy", SKU_HAZY, 4, 4, 4, BBL_HAZY),
    line("l-pils", SKU_PILS, 10, 10, 10, BBL_PILS),
  ],
  locations: LOCATIONS,
  invoiceTiming: "on_delivery",
};

export const orderShipmentDone: ShipmentDoneSnapshot = {
  warnings: [{ pool: "Owned", keg_size: "half_bbl", location: "Warehouse", short: 2 }],
  routeHref: "#",
  order: { id: ORDER_231, order_no: 231, ship_tos: ridgeline.ship_tos },
  invoice: { invoice_no: 1042 },
  lines: [
    { id: "l-hazy", qty_ordered: 4, qty_picked: 4, qty_shipped: 4, bbl_per_unit: BBL_HAZY, skus: { name: SKU_HAZY.name } },
    { id: "l-pils", qty_ordered: 9, qty_picked: 9, qty_shipped: 9, bbl_per_unit: BBL_PILS, skus: { name: SKU_PILS.name } },
  ],
};

export const orderReturnCredit: ReturnCreditSnapshot = {
  order: { id: ORDER_231, order_no: 231, from_location_id: LOC_WAREHOUSE.id },
  invoice: { invoice_no: 1042 },
  lines: [{
    id: "l-hazy",
    qty_shipped: 4,
    qty_returning: 1,
    unit_price_cents: SKU_HAZY.unit_price_cents,
    skus: { name: SKU_HAZY.name },
  }, {
    id: "l-hazy-deposit",
    qty_shipped: 4,
    qty_returning: 1,
    unit_price_cents: 3000,
    skus: { name: "Keg deposit · ½ bbl" },
    kind: "keg_deposit",
  }],
  locations: [LOC_WAREHOUSE, LOC_TAPROOM],
  reason: "damaged",
};
