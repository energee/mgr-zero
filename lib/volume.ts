// lib/volume.ts — the one place that turns a stored barrel figure into the
// unit a brewer reads (brewing-domain.md § units). Storage and TTB stay bbl.
export const GALLONS_PER_BBL = 31;
export const LITERS_PER_GALLON = 3.785411784;
export const LITERS_PER_BBL = GALLONS_PER_BBL * LITERS_PER_GALLON;
export const OUNCES_PER_BBL = 3_968;

export function parseVolumeToBbl(value: string, unit: "oz" | "gal" | "bbl") {
  const amount = Number(value);
  if (value.trim() === "" || !Number.isFinite(amount) || amount <= 0) return undefined;
  if (unit === "oz") return amount / OUNCES_PER_BBL;
  if (unit === "gal") return amount / GALLONS_PER_BBL;
  return amount;
}

/** Two-decimal barrels, the TTB report precision ("2.00 bbl"). */
export const bblFixed = (bbl: number) => `${Number(bbl).toFixed(2)} bbl`;

/** Barrels as stored, up to `digits` fraction digits with thousands separators;
 *  for variance, loss, and preview figures where a rounded glyph would hide the value. */
export const bblExact = (bbl: number, digits: number) => `${Number(bbl).toLocaleString("en-US", { maximumFractionDigits: digits, signDisplay: "negative" })} bbl`; // "negative": a rounded-away minus reads 0, not -0

/** A sale removal's volume: qty of a packaged unit times its barrels per unit.
 *  Sale-removal totals in the inventory are two-decimal bbl (2.00 / 0.87 / 0.97);
 *  formatVolume would drop the trailing zeros and turn a half-keg total into a
 *  glyph. An unknown barrels-per-unit has no volume to state, so it states none.
 */
export function saleVolume(qty: number, bblPerUnit: number | undefined) {
  return bblPerUnit === undefined ? "" : bblFixed(qty * bblPerUnit);
}

/** Keg fractions shown as glyphs, by denominator. */
const FRACTIONS = [[2, "½"], [4, "¼"], [6, "⅙"], [8, "⅛"]] as const;
const closeTo = (value: number, target: number) => Math.abs(value - target) < 0.0001;

/** Ounces describe containers, so they stop at a gallon: 0.75 bbl is a whole
 *  number of ounces (2,976) and no brewer reads it that way. */
const OUNCE_CEILING = OUNCES_PER_BBL / GALLONS_PER_BBL;

/** ≥1 bbl stays bbl; keg fractions use glyphs; smaller exact totals use whole gal, then oz; otherwise bbl.
 *  `digits` caps the decimals of a bbl figure; stored barrels have eight.
 *  Anything that is not a finite number is a dash, never a real-looking "0 bbl". */
export function formatVolume(bbl: number | string, digits = 8) {
  const value = typeof bbl === "string" && bbl.trim() === "" ? NaN : Number(bbl);
  if (!Number.isFinite(value)) return "—";
  const text = unsigned(Math.abs(value), digits);
  return value < 0 && text !== "0 bbl" ? `−${text}` : text;
}

function unsigned(amount: number, digits: number) {
  if (amount === 0 || amount >= 1) return bblExact(amount, digits);
  for (const [d, glyph] of FRACTIONS) {
    if (closeTo(amount * d, 1)) return `${glyph} bbl`;
  }
  // `> 0` or a volume below the tolerance reads as "0 gal" instead of a real figure.
  const gallons = amount * GALLONS_PER_BBL;
  if (Math.round(gallons) > 0 && closeTo(gallons, Math.round(gallons))) return `${Math.round(gallons)} gal`;
  const ounces = amount * OUNCES_PER_BBL;
  if (Math.round(ounces) > 0 && ounces <= OUNCE_CEILING && closeTo(ounces, Math.round(ounces))) return `${Math.round(ounces)} oz`;
  return bblExact(amount, digits);
}
