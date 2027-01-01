// lib/mgr/finished-goods-view.ts — Finished goods stock and authorized get_inventory_value totals.
import type { EmptyState } from "./empty-state";
import { nameWithAlias } from "./labels";
import { money } from "./money";
import type { InventoryValue } from "@/lib/commands/inventory";
import { plural } from "./plural";
import { bblExact } from "@/lib/volume";
import type { ScopeOption } from "@/components/mgr/scope-pick";
import { inventoryAvailability, hasUncostedStock } from "./supply-workflow";
/** One SKU in the register. Counts are display text in package units; `atp`
 *  (shown as Available) uses a true minus sign when negative, and `short` says so. */
export type FinishedGoodsRowView = {
  key: string;
  /** What the row is called: the SKU's format under a brand heading, or the SKU's own name without a brand. */
  name: string;
  /** That brand, which the view reads before `name` for a screen reader, so the link is not just "Case". */
  brand?: string;
  /** Set on the first row of each brand: the heading over that brand's rows.
   *  `brand` is the name with its staff alias, as Catalog shows it. `onHand`
   *  is the brand's barrels on hand, left out when any of its SKUs has no
   *  barrels per unit. */
  group?: { brand: string; onHand?: string };
  onHand: string;
  /** How many of the kegs on hand are on tap. */
  onTap?: number;
  allocated: string;
  atp: string;
  short: boolean;
  /** SKU detail: the row's one identity link. */
  href: string;
  /** Replenishment for this SKU; the view links it only when `short`. */
  shortfallHref: string;
  /** Record movement opened on this SKU (the deep link SKU detail's header
   *  button uses); null for a retired SKU, which SKU detail withholds too. */
  movementHref: string | null;
};

export type FinishedGoodsViewModel = {
  backHref?: string;
  rows: FinishedGoodsRowView[];
  valueLine?: string;
  empty?: EmptyState;
};

export type FinishedGoodsMovements = {
  rows: {
    key: string; title: string; detail: string; outbound: boolean;
    /** Opens this exact entry on its SKU's existing correction surface. */
    href: string;
    /** The recorded day; consecutive rows of one day share a heading. */
    day: string;
    time: string;
    /** The document the movement came from; `href` when it has a staff page. */
    ref?: { label: string; href?: string };
  }[];
  /** The ledger's movement-type filter. `value` is the selected option
   *  ("all" for none); the fixture's options carry no href and stay inert. */
  type?: { value: string; options: ScopeOption[] };
};

export type FinishedGoodsSku = {
  id: string;
  name: string;
  brands?: { name: string; alias?: string | null } | null;
  /** list_skus' format, which names the row under its brand heading. */
  formats?: { name: string } | null;
  /** list_skus' flag; false withholds the row's Record movement. */
  active?: boolean;
  /** list_skus' barrels per unit, for the brand's barrels on hand. */
  format_volume?: { bbl_per_unit: number | null } | null;
  on_hand: number;
  atp: number;
  /** Our own kegs on tap: on hand, but neither allocated nor available. */
  on_tap?: number;
};

export type FinishedGoodsSnapshot = {
  skus: FinishedGoodsSku[];
  value?: { cents: number; uncostedUnits: number };
  backHref?: string;
};

/** A movement row's barrels, rounded to the nearest tenth ("0.1 bbl"). The ledger
 *  stores eight decimals, too long to read in a list. SKU detail and the lot
 *  trace show two decimals (bblFixed). */
export const movementBbl = (bbl: string | number) => bblExact(Number(bbl), 1);

type StockRow = { sku_id: string; qty: string | number };
type AvailableRow = StockRow & { on_tap?: string | number };

const round2 = (n: number) => Math.round(n * 100) / 100;

export function assembleFinishedGoods(
  skus: Omit<FinishedGoodsSku, "on_hand" | "atp">[],
  onHandRows: StockRow[],
  atpRows: AvailableRow[],
  value?: InventoryValue,
): FinishedGoodsSnapshot {
  // qty is numeric(12,2); round each running total so 0.10 + 0.20 stays 0.3.
  const sum = (rows: StockRow[]) => rows.reduce(
    (totals, row) => totals.set(row.sku_id, round2((totals.get(row.sku_id) ?? 0) + Number(row.qty))),
    new Map<string, number>(),
  );
  const onHand = sum(onHandRows);
  const available = new Map(atpRows.map((row) => [row.sku_id, row]));
  return {
    // Uncosted units contribute no dollars, but their count stays explicit.
    ...(value ? { value: { cents: Math.round(value.value_cents), uncostedUnits: round2(value.uncosted_qty) } } : {}),
    skus: skus.filter((sku) => onHand.has(sku.id) || available.has(sku.id)).map((sku) => ({
      ...sku,
      on_hand: onHand.get(sku.id) ?? 0,
      atp: Number(available.get(sku.id)?.qty ?? onHand.get(sku.id) ?? 0),
      on_tap: Number(available.get(sku.id)?.on_tap ?? 0),
    })),
  };
}

/** "Brand · SKU", unless the SKU name already leads with the brand: create_sku names a SKU "brand · format" by default. */
export const skuLabel = (sku: { name: string; brands?: { name: string } | null }) =>
  sku.brands?.name && !sku.name.startsWith(sku.brands.name) ? `${sku.brands.name} · ${sku.name}` : sku.name;

/** The packages Record movement offers. A retired one is left out, because the database refuses a new movement for it. */
export const movementSkuOptions = (skus: (Pick<FinishedGoodsSku, "id" | "name" | "brands" | "format_volume"> & { active: boolean })[]) =>
  skus.filter(sku => sku.active).map(sku => ({
    id: sku.id, label: skuLabel(sku), bblPerUnit: sku.format_volume?.bbl_per_unit == null ? null : Number(sku.format_volume.bbl_per_unit),
  }));

/** The name a SKU sorts and groups under: its brand, or its own name without one. */
const brandOf = (sku: FinishedGoodsSku) => sku.brands?.name ?? sku.name;

/** A brand's barrels on hand to the nearest tenth; undefined when any SKU has no barrels per unit. */
function brandBbl(skus: FinishedGoodsSku[]) {
  let total = 0;
  for (const sku of skus) {
    const perUnit = sku.format_volume?.bbl_per_unit;
    if (perUnit == null) return undefined;
    total += sku.on_hand * Number(perUnit);
  }
  return movementBbl(total);
}

/** What a row is called. Under a brand heading it is the format ("Case"): the skus table allows a
 *  brand one SKU per format, and a SKU keeps the name it was created with, so a renamed brand's SKUs
 *  still carry the old name. A SKU with no brand, or no format read, keeps its own name. */
const rowName = (sku: FinishedGoodsSku) => (sku.brands && sku.formats ? sku.formats.name : sku.name);

export function toFinishedGoodsViewProps({ skus, backHref, value }: FinishedGoodsSnapshot): FinishedGoodsViewModel {
  const sorted = [...skus].sort((a, b) => brandOf(a).localeCompare(brandOf(b)) || rowName(a).localeCompare(rowName(b)));
  const byBrand = Map.groupBy(sorted, sku => sku.brands?.name);
  return {
    backHref: backHref ?? "/beer",
    // Uncosted stock still needs an explicit count when there is no dollar value to show.
    valueLine: value ? [
      value.cents ? money(value.cents) : undefined,
      hasUncostedStock(value.uncostedUnits) ? `${plural(value.uncostedUnits, "unit")} without cost` : undefined,
    ].filter(Boolean).join(" · ") || undefined : undefined,
    empty: skus.length === 0 ? { title: "No finished goods yet" } : undefined,
    rows: sorted.map((s, i) => {
      const short = inventoryAvailability(s.atp) === "stock_shortfall";
      // The brand to head this row with: set on the first SKU of each brand.
      const heading = s.brands && s.brands.name !== sorted[i - 1]?.brands?.name ? s.brands : undefined;
      return {
        key: s.id,
        name: rowName(s),
        brand: s.brands?.name,
        group: heading && { brand: nameWithAlias(heading), onHand: brandBbl(byBrand.get(heading.name)!) },
        onHand: String(s.on_hand),
        onTap: s.on_tap,
        allocated: String(round2(s.on_hand - s.atp - (s.on_tap ?? 0))),
        atp: short ? `−${Math.abs(s.atp)}` : String(s.atp),
        short,
        href: `/inventory/${s.id}`,
        shortfallHref: `/replenishment?sku=${s.id}#shortfalls`,
        movementHref: s.active === false ? null : `/inventory?recordMovement=1&skuId=${s.id}`,
      };
    }),
  };
}
