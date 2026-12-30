// lib/mgr/location-bins-view.ts — view-model for the Bins section of
// Location detail (list_bins, plus get_bin_move_stock for the readers allowed
// to see bin stock).
import type { EmptyState } from "@/lib/mgr/empty-state";
import { plural } from "@/lib/mgr/plural";
import { SIZE_LABEL } from "@/lib/mgr/keg-labels";
import type { BinMoveStock } from "@/lib/commands/inventory";
import { hasAtMostTwoDecimals } from "@/lib/mgr/quantity-input";
import { submitReason } from "@/lib/mgr/submit-reason";

export type LocationBinsRowView = {
  key: string;
  title: string;
  detail: string;
  /** What the bin holds, one line per stock identity; empty when it holds nothing or stock was not read. */
  contents: { name: string; lot: string | null; quantity: string }[];
};

export type LocationBinsViewModel = {
  rows: LocationBinsRowView[];
  /** Nothing is stored in any bin; the view draws it in place of Move stock. */
  empty?: EmptyState;
  /** Where the empty state's Record movement goes; fixtures leave it out. */
  inventoryHref?: string;
  /** Why Move stock is not offered here; the view draws it in place of the form. */
  moveUnavailable: string | null;
};

type Option = { value: string; label: string };
/** The Move stock fields; `destinations` already exclude the source bin. */
export type MoveStockValue = { source: string; toBinId: string; qty: string; note: string };
export type MoveStockOptions = { stock: Option[]; destinations: Option[]; unit?: string; wholeUnits: boolean; max?: number };

export type LocationBinsSnapshot = {
  bins: { id: string; name: string }[];
  /** get_bin_move_stock rows, one per stock identity (SKU or material lot, keg
   *  size) a bin holds. Omitted when the reader may not see bin stock, so the
   *  rows claim neither a count nor Empty. */
  stock?: BinStock[];
  inventoryHref?: string;
};

type BinStock = Pick<BinMoveStock, "bin_id" | "kind" | "name" | "keg_size" | "lot_code" | "qty" | "unit">;

/** Why Move stock is withheld, or null. `selected` is the chosen stock in its source bin. The database refuses a
 *  move larger than that bin holds (#451), and a finished-goods move with more than two decimals; the form
 *  stops both first. */
export function moveStockReason(selected: Pick<BinMoveStock, "bin_id" | "kind" | "qty" | "unit"> | undefined, value: MoveStockValue): string | null {
  const amount = Number(value.qty);
  const missing: string[] = [];
  if (!selected) missing.push("the stock to move");
  if (!value.toBinId || value.toBinId === selected?.bin_id) missing.push("a destination bin");
  if (!(amount > 0 && Number.isFinite(amount))) missing.push("a quantity above zero");
  else if (selected && amount > Number(selected.qty)) missing.push(`a quantity of ${selected.qty} ${selected.unit} or less`);
  else if (selected?.kind === "keg" && !Number.isInteger(amount)) missing.push("a whole number of kegs");
  else if (selected?.kind === "sku" && !hasAtMostTwoDecimals(amount)) missing.push("a quantity with at most two decimal places");
  return submitReason(missing);
}

/** Which of a stock's units a bin row means: a keg size, a lot, or untracked stock. Move stock's picker names it the same way. */
export const binStockIdentity = (s: Pick<BinMoveStock, "kind" | "keg_size" | "lot_code">) =>
  s.kind === "keg" ? SIZE_LABEL[s.keg_size ?? ""] ?? s.keg_size : s.lot_code ? `Lot ${s.lot_code}` : "Untracked stock";

/** One bin's row detail, one of three labels: "N kinds of stock" (its
 *  get_bin_move_stock rows), "Empty" (stock was read and the bin has none), or
 *  "" (stock was not read because the reader may not see it, so the row claims
 *  nothing). A kind is not a unit count: 400 cases of one SKU is one kind. The
 *  page reads every get_bin_move_stock row for Move stock anyway, so the count
 *  comes from those rows rather than a second query. */
function binStockLabel(stock: LocationBinsSnapshot["stock"], binId: string): string {
  if (!stock) return "";
  const n = stock.filter((s) => s.bin_id === binId).length;
  return n ? `${plural(n, "kind")} of stock` : "Empty";
}

export function toLocationBinsViewProps({
  bins,
  stock,
  inventoryHref,
}: LocationBinsSnapshot): LocationBinsViewModel {
  return {
    rows: bins.map((b) => ({
      key: b.id, title: b.name, detail: binStockLabel(stock, b.id),
      contents: (stock ?? []).filter((s) => s.bin_id === b.id).map((s) => ({
        name: s.name, lot: binStockIdentity(s), quantity: `${s.qty} ${s.unit}`,
      })),
    })),
    empty: stock?.length === 0 ? { title: "Nothing is stored in these bins yet" } : undefined,
    inventoryHref,
    // Only once some bin holds stock: with none, the empty state shows instead.
    moveUnavailable: stock !== undefined && stock.length > 0 && bins.length < 2 ? "Moving stock needs at least two bins at this location. Add a bin first." : null,
  };
}
