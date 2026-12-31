import { SKU_HAZY, SKU_PILS, SKU_STOUT, LOC_WAREHOUSE, LOC_TAPROOM } from "./demo";
import { movementBbl, type FinishedGoodsMovements, type FinishedGoodsSnapshot } from "@/lib/mgr/finished-goods-view";
import type { RecordMovementViewModel } from "@/lib/mgr/record-movement-view";
import type { ReverseMovementSnapshot } from "@/lib/mgr/reverse-movement-view";
import { MOVEMENT_KIND_LABELS } from "@/lib/movement-form";
import { bblFixed } from "@/lib/volume";
import { formatDayHeader, formatTimeOfDay } from "@/lib/date-format";
import { DEMO_TIME_ZONE } from "./settings";

export const finishedGoodsList: FinishedGoodsSnapshot = {
  value: { cents: 1248000, uncostedUnits: 6 },
  skus: [
    { id: SKU_HAZY.sku_id, name: SKU_HAZY.name, brands: { name: SKU_HAZY.brand }, formats: { name: SKU_HAZY.format }, format_volume: { bbl_per_unit: 0.5 }, on_hand: 15, atp: 11 },
    { id: SKU_PILS.sku_id, name: SKU_PILS.name, brands: { name: SKU_PILS.brand }, formats: { name: SKU_PILS.format }, format_volume: { bbl_per_unit: 0.09677419 }, on_hand: 18, atp: -6 },
    { id: SKU_STOUT.sku_id, name: SKU_STOUT.name, brands: { name: SKU_STOUT.brand, alias: "Winter #2" }, formats: { name: SKU_STOUT.format }, format_volume: { bbl_per_unit: 0.16666667 }, on_hand: 9, atp: 7 },
  ],
};

const FESTIVAL_BBL = "0.50000000";

export const recordMovementFestival: RecordMovementViewModel = {
  kind: "Festival removal",
  kindOptions: MOVEMENT_KIND_LABELS,
  sku: SKU_HAZY.name,
  skuOptions: [{ value: SKU_HAZY.name, label: SKU_HAZY.name }],
  location: LOC_WAREHOUSE.name,
  locationOptions: [LOC_WAREHOUSE.name, LOC_TAPROOM.name],
  bin: "Cold",
  binOptions: ["Cold", "Dry", "Walk-in"],
  channel: "Taproom",
  channelOptions: ["Wholesale", "Taproom", "DTC", "Export"],
  destState: "PA · where the beer is poured",
  destStateOptions: ["PA · where the beer is poured", "OH · where the beer is poured"],
  qty: "1",
  preview: `Preview: −1 SKU unit · ${bblFixed(Number(FESTIVAL_BBL))} · Festival removal · PA · amounts are entered positive`,
  lot: "No lot (untracked)",
  lotId: "",
  lotOptions: [{ value: "", label: "No lot (untracked)" }],
};

export const reverseMovementAdjustment: ReverseMovementSnapshot = {
  qty: 1,
  type: "adjustment",
  location: "Warehouse",
  bin: "Cold",
  lot: "Untracked",
  bbl: 0.5,
  note: "Entered twice",
};

export const finishedGoodsMovements: FinishedGoodsMovements = {
  rows: [
    {
      key: "festival-removal",
      href: `/inventory/${SKU_HAZY.sku_id}?movement=festival-removal`,
      title: `-${recordMovementFestival.qty} ${SKU_HAZY.name}`,
      detail: `Festival removal · ${recordMovementFestival.location} · ${recordMovementFestival.bin} · ${movementBbl(FESTIVAL_BBL)} · PA · ${recordMovementFestival.channel} · Community festival`,
      day: formatDayHeader("2026-09-10T14:00:00Z", DEMO_TIME_ZONE),
      time: formatTimeOfDay("2026-09-10T14:00:00Z", DEMO_TIME_ZONE),
      outbound: true,
    },
    {
      key: "standalone-adjustment",
      href: `/inventory/${SKU_HAZY.sku_id}?movement=standalone-adjustment`,
      title: `+${reverseMovementAdjustment.qty} ${SKU_HAZY.name}`,
      detail: `Adjustment · ${reverseMovementAdjustment.location} · ${reverseMovementAdjustment.bin} · ${movementBbl(reverseMovementAdjustment.bbl)} · ${reverseMovementAdjustment.note}`,
      day: formatDayHeader("2026-09-10T13:00:00Z", DEMO_TIME_ZONE),
      time: formatTimeOfDay("2026-09-10T13:00:00Z", DEMO_TIME_ZONE),
      outbound: false,
    },
  ],
  type: { value: "all", options: [{ value: "all", label: "All" }, { value: "adjustment", label: "Adjustment" }, { value: "festival_removal", label: "Festival removal" }] },
};
