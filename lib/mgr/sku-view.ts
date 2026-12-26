// lib/mgr/sku-view.ts — view-model for the SKU sheet. create_sku / list_skus
// plus packaged formats and keg pools paint format, pool, active, and optional UPC.
import { isNumber, numberNotationError, percent, toTicks } from "./quantity-input";
import { submitReason } from "./submit-reason";
import { UPC_NEED, upcError } from "./upc";

export type SkuViewModel = {
  kind?: "packaged" | "poured";
  pourName?: string;
  ounces?: string;
  format: string;
  formatOptions: string[];
  active: boolean;
  /** Portal buyers can order this SKU from packaged stock (update_sku portalFromStock). */
  portalFromStock: boolean;
  upc: string;
  /** Percentage text for existing packaged SKUs; undefined on creation. Blank clears the share. */
  batchSharePercent?: string;
  volumeInfo: string;
  showKegPool?: boolean;
  kegPool?: string;
  kegPoolOptions?: { value: string; label: string; disabled?: boolean }[];
};

export const VOLUME_INFO =
  "Volume and packaging come from the format. To sell in a different one, create another SKU.";

/** The warning on a SKU's row for a keg with no pool: its kegs go out with no deposit. */
export function kegPoolWarning(packageType: string | null | undefined, kegPoolId: string | null | undefined): string | undefined {
  return packageType === "keg" && !kegPoolId ? "No keg pool, no deposit" : undefined;
}

export type SkuSnapshot = {
  sku?: {
    id: string;
    name: string;
    upc: string | null;
    active: boolean;
    format_id: string;
    keg_pool_id?: string | null;
    batch_share?: number | string | null;
    portal_from_stock?: boolean;
    formats: { name: string; package_type?: string | null } | null;
  };
  /** Packaged formats from list_formats for the Format pick. */
  formats: { id: string; name: string; package_type?: string | null }[];
  pools?: KegPoolOption[];
};

export type KegPoolOption = { id: string; name: string; active: boolean };

export function toSkuViewProps({ sku, formats, pools = [] }: SkuSnapshot): SkuViewModel {
  const fromJoin = sku?.formats?.name;
  // Preserve the existing first-format default; saved live edits supply their joined format.
  const selectedFormat = formats.find(f => f.id === sku?.format_id) ?? formats[0];
  const fromList = selectedFormat?.name;
  return {
    format: fromJoin ?? fromList ?? formats[0]?.name ?? "",
    formatOptions: formats.map((f) => f.name),
    active: sku?.active ?? true,
    portalFromStock: sku?.portal_from_stock ?? true,
    upc: sku?.upc ?? "",
    batchSharePercent: sku ? (sku.batch_share == null ? "" : percent(sku.batch_share, 15)) : undefined,
    volumeInfo: VOLUME_INFO,
    showKegPool: (sku?.formats ?? selectedFormat)?.package_type === "keg",
    kegPool: sku?.keg_pool_id ?? "",
    kegPoolOptions: [{ value: "", label: "None" }, ...pools.filter(p => p.active || p.id === sku?.keg_pool_id).map(p => ({ value: p.id, label: p.name, disabled: !p.active }))],
  };
}

/** New SKU is one brand in one packaged format; pours are added on the price group (PourForm). */
export function skuCreateCommand(fields: { brandId: string; formatId: string; name: string; upc: string; kegPoolId?: string | null }) {
  return { name: "create_sku", input: { brandId: fields.brandId, formatId: fields.formatId, name: fields.name || undefined, upc: fields.upc || undefined, kegPoolId: fields.kegPoolId }, valid: Boolean(fields.formatId) };
}

/** The smallest batch share (0.01%) that skus.batch_share, a numeric(5,4), stores above zero. */
export const BATCH_SHARE_MIN = 0.0001;

/** Why a batch package share percent is out of range, or undefined; blank clears the share. */
export function batchShareError(percent: string): string | undefined {
  if (percent.trim() === "") return undefined;
  const share = Number(percent) / 100;
  return share >= BATCH_SHARE_MIN && share <= 1 ? undefined : "Enter a share from 0.01% to 100%, or clear it.";
}

/** An edit saves one command; `reason` (submitReason) withholds Save SKU while the UPC or share is invalid.
 *  Creation deliberately leaves the optional share unset. */
export function skuUpdateCommand(fields: { skuId: string; active: boolean; upc: string; batchSharePercent: string; kegPoolId?: string | null; portalFromStock?: boolean }) {
  const batchShare = fields.batchSharePercent.trim() === "" ? null : Number(fields.batchSharePercent) / 100;
  return {
    name: "update_sku",
    input: {
      skuId: fields.skuId, active: fields.active, upc: fields.upc, batchShare,
      ...(fields.kegPoolId === undefined ? {} : { kegPoolId: fields.kegPoolId }),
      ...(fields.portalFromStock === undefined ? {} : { portalFromStock: fields.portalFromStock }),
    },
    reason: submitReason([
      ...(upcError(fields.upc) ? [UPC_NEED] : []),
      ...(batchShareError(fields.batchSharePercent) ? ["a batch package share from 0.01% to 100%"] : []),
    ]),
  };
}

export const pourSkuName = (name: string, ounces: string) => name.trim() || `${Number(ounces)} oz pour`;

/** What is wrong with a typed serving size, or undefined. */
export function pourOuncesError(value: string): string | undefined {
  const notation = numberNotationError(value);
  if (notation) return notation;
  if (!isNumber(value)) return "Enter a serving size in ounces.";
  return ouncesRangeError(Number(value));
}

/** Why a serving size is out of range, for the Pour form and upsert_format. It keeps the
 *  table's bounds (more than 0, under 1000 oz) as stored: numeric(12,4) rounds to four
 *  decimals, so 0.00004 stores as 0 and 999.99995 as 1000, and both are refused. */
export function ouncesRangeError(ounces: number): string | undefined {
  if (ounces <= 0) return "Enter a serving size above 0 oz.";
  const ticks = toTicks(ounces);
  if (ticks <= 0) return "Enter at least 0.0001 oz: serving sizes are stored to four decimal places.";
  if (ticks >= toTicks(1000)) return "Enter a serving size under 1000 oz.";
}

/** Why Save pour is withheld, from the same check as the field error. */
export const pourReason = (ounces: string) =>
  submitReason(pourOuncesError(ounces) ? ["a serving size from 0.0001 to 999.9999 oz (no exponent notation)"] : []);
