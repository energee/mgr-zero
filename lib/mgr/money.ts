import { isNumber, numberNotationError, PG_INT_MAX } from "@/lib/mgr/quantity-input";
// lib/mgr/money.ts — cents to a display string, and a dollars field back to cents. Negatives (credit memos) get a
// true minus sign ahead of the dollar sign, so a credit reads as a credit
// wherever it is shown.
export const money = (cents: number) =>
  `${cents < 0 ? "−" : ""}$${(Math.abs(cents) / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;

/** Decimal places a purchase price is typed to: dollars to six places are cents to four, so labels priced per
 *  thousand are typed 0.0825 for 8.25 cents. Every other dollars field takes two. */
export const PRICE_DECIMALS = 6;
type Decimals = 2 | typeof PRICE_DECIMALS;
/** How a price with a fraction of a cent is written: four to six places. */
const FRACTION_PLACES = { minimumFractionDigits: 4, maximumFractionDigits: PRICE_DECIMALS };

/** Cents as the text of a dollars input: "12.50", or "" for no value. Only a purchase price can hold a fraction
 *  of a cent; it shows four to six places, so 8.25 cents reads "0.0825". */
export const dollarsInput = (cents: number | null | undefined): string => {
  if (cents == null) return "";
  if (Number.isInteger(cents)) return (cents / 100).toFixed(2);
  return (cents / 100).toLocaleString("en-US", { useGrouping: false, ...FRACTION_PLACES });
};

/** Cents to a display string that keeps a purchase price's fraction of a cent: "$1,450.00", and "$0.0825" for 8.25. */
export const priceText = (cents: number) =>
  Number.isInteger(cents) ? money(cents) : `$${(cents / 100).toLocaleString("en-US", FRACTION_PLACES)}`;

/** Shift the decimal point before parsing: multiplying a float can turn $1.005 into 100.499… cents. The result
 *  keeps `decimals - 2` places of a cent: whole cents by default, four for a price typed to PRICE_DECIMALS. */
export const toCents = (dollars: string, decimals: Decimals = 2) =>
  dollars === "" ? undefined : Math.round(Number(`${dollars.trim()}e${decimals}`)) / 10 ** (decimals - 2);

/** Prices, costs, fees and deposits are stored as cents of at most PG_INT_MAX, so a dollars field holds at most
 *  $21,474,836.47. Returns the field message naming that limit, or undefined within it. `what` reads "a cost",
 *  "a fee" or "an amount"; `decimals` is the field's places, as in toCents. */
export const centsMaxError = (dollars: string, what: string, decimals: Decimals = 2) =>
  (toCents(dollars, decimals) ?? 0) > PG_INT_MAX ? `Enter ${what} no greater than $21,474,836.47.` : undefined;

/** The message for a dollars value typed past `decimals` places, or undefined. A price field passes PRICE_DECIMALS. */
export function decimalsError(value: string, decimals: Decimals): string | undefined {
  if ((value.trim().split(".")[1]?.length ?? 0) <= decimals) return undefined;
  return decimals === PRICE_DECIMALS ? "Enter a price with at most six decimal places, such as 0.0825."
    : "Enter dollars and cents, with at most two decimal places.";
}

/** Convert cents per purchase unit to the vendor's whole cents per 1,000 labels. */
export function centsPer1000(cents: number | null | undefined, factor = 1): number | undefined {
  if (cents == null || !Number.isFinite(cents) || cents < 0 || !(factor > 0)) return undefined;
  return Math.round(cents * 1000 / factor);
}

export function per1000(cents: number | null | undefined, factor = 1): string | undefined {
  const price = centsPer1000(cents, factor);
  return price === undefined ? undefined : `${money(price)} per 1,000`;
}

/** Restate a valid purchase price in dollars per 1,000 labels below the input. */
export function per1000Hint(dollars: string, factor = 1): string | undefined {
  const reading = optionalMoneyError(dollars, PRICE_DECIMALS) ? undefined : per1000(toCents(dollars, PRICE_DECIMALS), factor);
  return reading && `= ${reading}`;
}

/** An optional dollars field's message: blank is fine, but a filled value must be an amount its column holds.
 *  A keg pool's fee and deposit use two decimal places; a material's price passes PRICE_DECIMALS. */
export function optionalMoneyError(value: string, decimals: Decimals = 2): string | undefined {
  if (value === "") return undefined;
  const notation = numberNotationError(value);
  if (notation) return notation;
  if (!isNumber(value) || Number(value) < 0) return "Enter an amount of zero or more.";
  return decimalsError(value, decimals) ?? centsMaxError(value, "an amount", decimals);
}
