/** How many decimal places a number is written with, including one like 1e-7. */
function decimalPlaces(n: number): number {
  const [mantissa, exponent = "0"] = String(n).split("e");
  return Math.max(0, (mantissa.split(".")[1]?.length ?? 0) - Number(exponent));
}

/** Adds `change` to the typed number. A blank field can start from a known value; null leaves it blank. */
export function stepQuantity(value: string, change: number, min = -Infinity, max = Infinity, startingValue?: number | null): string {
  if (!value.trim() && startingValue === null) return value;
  const current = value.trim() ? Number(value) || 0 : startingValue ?? 0;
  // toFixed accepts at most 100 places, including for scientific-notation inputs.
  const next = Number((current + change).toFixed(Math.min(Math.max(decimalPlaces(current), decimalPlaces(change)), 100)));
  return String(Math.max(min, Math.min(max, next)));
}

/** A typed quantity is a number only when filled: `Number("")` is 0, and a
 *  cleared field must not submit as an explicit zero (#433). */
export const isNumber = (s: string) => /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(s.trim()) && Number.isFinite(Number(s));
export const isPositive = (s: string) => Number(s) > 0;

// Shift the typed decimal before parsing, so half ticks such as 4.0005 do not
// become 4000.4999999999995 through floating-point multiplication.
export const storedBbl = (value: string) => Math.round(Number(`${value.trim() || "0"}e3`)) / 1000;

/** SKU quantities are stored as numeric(12,2): a third decimal would be rounded away. */
export const hasAtMostTwoDecimals = (qty: number) => Math.round(qty * 100) / 100 === qty;

/** Check the typed notation before converting it: Number("1e3") loses that distinction. */
export function numberNotationError(value: string): string | undefined {
  return /[eE]/.test(value) ? "Enter a decimal number, not exponent notation (for example, 1000 instead of 1e3)." : undefined;
}

/** The largest whole number stored in a Postgres int column. */
export const PG_INT_MAX = 2_147_483_647;

/** The largest material quantity material_movements.qty, a numeric(14,4), stores. */
export const MATERIAL_QTY_MAX = 9_999_999_999.9999;

/** The smallest one above zero: a numeric(14,4) can round anything less to 0. */
export const MATERIAL_QTY_MIN = 0.0001;

/** Material quantities are numeric with 4 decimals in the database; add and
 *  compare them as integer ten-thousandths so float sums never drift. SKU
 *  quantities, with 2 decimals, use the same ticks. */
export const toTicks = (qty: number) => Math.round(qty * 10000);
export const fromTicks = (ticks: number) => ticks / 10000;

/** A stored fraction as percent field text, dropping binary float noise. */
export const percent = (fraction: number | string, precision = 12) => String(Number((Number(fraction) * 100).toPrecision(precision)));
