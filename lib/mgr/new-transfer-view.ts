// lib/mgr/new-transfer-view.ts — view-model for the New transfer sheet, and
// what its Create transfer still needs. Lines follow the order-line rules
// (lib/order-form-rules.ts): a wholly blank spare row is ignored, and any other
// row needs a SKU and a quantity above zero. A line can also be empty kegs of
// one pool and size; its picked value is then the pool id and size together.
import { SIZE_LABEL } from "@/lib/mgr/keg-labels";
import { submitReason } from "@/lib/mgr/submit-reason";
import { isBlankLine, isCompleteLine, orderLineError, orderLineErrors, type LineErrors } from "@/lib/order-form-rules";
// Live create stays new-transfer-form.tsx: E.pick / E.stq are not a controlled CommandForm.
/** sku is the picked option's value (the live form's SKU id, or kegValue); title is its label.
 *  heldKegs is set on a line of empty kegs: how many the From bin holds. */
export type NewTransferLineView = { sku?: string; title: string; qty: number | string; heldKegs?: number; stockNote?: string };

/** One bin's kegs of a pool and size: a get_keg_fleet row with its pool's name. */
export type EmptyKegStock = { pool_id: string; pool_name: string; keg_size: string; location_id: string; bin_id: string; bin_name: string; qty: number };

/** A SKU line's value is a bare id, so the bar marks a line of empty kegs. */
const kegValue = (kegs: Pick<EmptyKegStock, "pool_id" | "keg_size">) => `${kegs.pool_id}|${kegs.keg_size}`;

/** The empty kegs the From location holds: one option per pool and size, naming how many each bin has. */
export function emptyKegOptions(stock: EmptyKegStock[], locationId: string): { id: string; label: string }[] {
  const held = stock.filter(kegs => kegs.location_id === locationId && kegs.qty > 0);
  return [...Map.groupBy(held, kegValue)].map(([id, bins]) => {
    const { pool_name, keg_size } = bins[0];
    const counts = bins.map(bin => `${bin.qty} in ${bin.bin_name}`).join(", ");
    return { id, label: `Empty kegs · ${pool_name} ${SIZE_LABEL[keg_size]} · ${counts}` };
  }).sort((a, b) => a.label.localeCompare(b.label));
}

/** How many of a line's empty kegs the From bin holds; undefined on a SKU line. */
export function heldKegs(value: string, stock: EmptyKegStock[], fromBinId: string): number | undefined {
  if (!value.includes("|")) return undefined;
  return stock.find(kegs => kegValue(kegs) === value && kegs.bin_id === fromBinId)?.qty ?? 0;
}

type TransferLine = { skuId: string; qty: string; heldKegs?: number };

/** A line's corrections. Empty kegs are whole, and picking refuses more than the From bin holds. */
export function transferLineError({ heldKegs, ...line }: TransferLine, index: number, count: number): LineErrors {
  if (heldKegs === undefined) return orderLineError(line, index, count);
  const errors = orderLineError({ ...line, whole: "kegs" }, index, count);
  if (errors.qty || Number(line.qty) <= heldKegs) return errors;
  return { qty: `Line ${index + 1}: the From bin holds ${heldKegs} of these kegs. Enter fewer, or choose another From bin.` };
}

export type NewTransferViewModel = {
  /** Where SKUs are made, for a user who may make one (create_sku). null when
   *  this user may not, so the empty note names who can; the inventory leaves
   *  it out and the link stays inert. */
  skusHref?: string | null;
  from: string;
  fromOptions: string[];
  fromBin: string;
  fromBinOptions: string[];
  to: string;
  toOptions: string[];
  toBin: string;
  toBinOptions: string[];
  /** SKUs, then the empty kegs the From location holds. SKU names are not unique, so the live form keys them by id. */
  skuOptions: { value: string; label: string }[];
  lines: NewTransferLineView[];
};

/** Each entry in get_bin_on_hand is for one SKU in one bin. */
export function transferBinStock(rows: { bin_id: string; sku_id: string; qty: number | string }[], binId: string) {
  if (!binId) return;
  const stock = new Map<string, number>();
  for (const row of rows) if (row.bin_id === binId) stock.set(row.sku_id, Number(row.qty));
  return stock;
}

/** The form's lines with their labels. A SKU line says what the From bin holds;
 *  the label of an empty-keg line already does. */
export function transferDraftLines(
  lines: TransferLine[],
  items: { id: string; label: string }[],
  stock: ReadonlyMap<string, number> | undefined,
  binName: string,
): NewTransferLineView[] {
  // Repeated SKUs draw from the same bin. Add whole hundredths so 0.1 + 0.2 fits 0.3.
  const requested = new Map<string, number>();
  for (const line of lines) {
    if (!isCompleteLine(line)) continue;
    requested.set(line.skuId, (requested.get(line.skuId) ?? 0) + Math.round(Number(line.qty) * 100));
  }
  return lines.map(({ skuId, qty, heldKegs }) => {
    const title = items.find(item => item.id === skuId)?.label ?? "";
    if (heldKegs !== undefined) return { sku: skuId, title, qty, heldKegs };
    if (!stock || !skuId) return { sku: skuId, title, qty };
    const onHand = stock.get(skuId) ?? 0;
    const available = `${onHand} on hand in ${binName}`;
    const stockNote = (requested.get(skuId) ?? 0) / 100 > onHand
      ? `Only ${available}. You can still create this transfer.` : available;
    return { sku: skuId, title, qty, stockNote };
  });
}

/** What Create transfer waits for: both locations, a bin at each, and every
 *  entered line sendable. The form picks a location's first bin itself, so a
 *  missing bin means the location has none: that is setup, named as such. */
export function newTransferReason(i: { fromId: string; toId: string; fromBinId: string; toBinId: string; lines: TransferLine[] }): string | null {
  const missing: string[] = [];
  if (!i.fromId) missing.push("a From location");
  else if (!i.fromBinId) missing.push("a From location that has a bin");
  if (!i.toId) missing.push("a To location");
  else if (i.toId === i.fromId) missing.push("a To location other than the From location");
  else if (!i.toBinId) missing.push("a To location that has a bin");
  if (!i.lines.some(isCompleteLine) || orderLineErrors(i.lines).length > 0) missing.push("a SKU with a quantity above zero (at most two decimals) on each line");
  else if (i.lines.some((line, index) => Object.keys(transferLineError(line, index, i.lines.length)).length > 0)) missing.push("whole empty kegs, no more than the From bin holds");
  return submitReason(missing);
}

/** create_stock_transfer's lines. Only a wholly blank spare row is left out:
 *  an entered line is never dropped, so one that cannot be sent is refused
 *  with the rest (newTransferReason withholds the button first). */
export function transferPayloadLines(lines: { skuId: string; qty: string }[], fromBinId: string, toBinId: string) {
  return lines.filter((l) => !isBlankLine(l)).map((l) => {
    const [id, kegSize] = l.skuId.split("|");
    return { ...(kegSize ? { kegPoolId: id, kegSize } : { skuId: id }), qty: Number(l.qty), fromBinId, toBinId };
  });
}

/** The To location to preselect: the only location other than From, or ""
 *  when there are several to choose from. */
export function onlyOtherLocation(locations: { id: string }[], fromId: string): string {
  const others = locations.filter((l) => l.id !== fromId);
  return others.length === 1 ? others[0].id : "";
}
