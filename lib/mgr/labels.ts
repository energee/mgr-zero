// lib/mgr/labels.ts — one humanizer for every enum an operator reads.
// Database values are snake_case (or already spaced, as the record-movement
// fixtures are); operators see sentence case. Issue #333.
import type { ImportKind } from "@/lib/import-csv";
import { COUNTRY_CODES, COUNTRY_NAMES, CUSTOMER_TYPES, LOCATION_USES, ORDER_CHANGE_REASONS, STAFF_ROLES, type BrandSort, type CountryCode, type PaymentMethod, type PaymentTerm } from "@/lib/mgr/enums";

/** "opening_balance" / "opening balance" → "Opening balance". */
export const sentenceCase = (value: string) =>
  value.replace(/_/g, " ").replace(/^./, (letter) => letter.toUpperCase());

/** Why a confirmed order changed, as a picker's options ("brewery_error" → "Brewery error"). */
export const ORDER_CHANGE_REASON_OPTIONS = ORDER_CHANGE_REASONS.map((value) => ({ value, label: sentenceCase(value) }));

/** A member's roles as staff read them, in STAFF_ROLES order: ["warehouse", "admin"] → "Admin, Warehouse". */
export const staffRolesLabel = (roles: readonly string[]) =>
  STAFF_ROLES.filter((role) => roles.includes(role)).map(sentenceCase).join(", ");

/** Import kinds carry product names the humanizer cannot derive; the staff
 *  guide's Kind column is the source of truth. */
export const IMPORT_KIND_LABELS: Record<ImportKind, string> = {
  customers: "Customers",
  ship_tos: "Ship-tos",
  products_skus: "Products / SKUs",
  channel_prices: "Channel prices",
  opening_balances: "Opening balances",
};

export const importKindLabel = (kind: ImportKind) => IMPORT_KIND_LABELS[kind];

/** How a payment term reads ("net30" → "Net 30"); the stored values are PAYMENT_TERMS in lib/mgr/enums.ts. */
export const PAYMENT_TERM_LABEL: Record<PaymentTerm, string> = { due_on_receipt: "Due on receipt", net15: "Net 15", net30: "Net 30" };

/** A stored payment term as the operator reads it; an unknown value prints as stored. */
export const paymentTermLabel = (term: string) => PAYMENT_TERM_LABEL[term as PaymentTerm] ?? term;

/** How an invoice payment's method reads; the stored values are PAYMENT_METHODS in lib/mgr/enums.ts (#1045). */
export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = { cash: "Cash", check: "Check", ach: "ACH", other: "Other" };

/** How a QuickBooks or Square connection state reads as a status (qbo_connections / pos_connections.state).
 *  "Reconnect required" names what recovery_required asks the admin to do (#1151).
 *  A Slack installation's states (chat_installations.state) read through the same function. */
const CONNECTION_STATE_LABEL: Record<string, string> = { connected: "Connected", disconnected: "Not connected", recovery_required: "Reconnect required" };

/** A stored connection state as a status. QuickBooks and Square allow only the three above; Slack's
 *  other states (active, disabled, needs_reauthorization, pending) and any future one read in sentence case. */
export const connectionStateLabel = (state: string) => CONNECTION_STATE_LABEL[state] ?? sentenceCase(state);

/** Catalog's Sort options, in BRAND_SORTS order (lib/mgr/enums.ts). */
export const BRAND_SORT_LABEL: Record<BrandSort, string> = { name: "Name", abv: "ABV", newest: "Newest" };

/** No saved COLA is evidence only of what is on file, not an approval application or requirement. */
export const COLA_NOT_ON_FILE = "None on file";

/** A record in a picker or title: its name, then its alias when it has one
 *  ("Copper Kite · Field Notes #14", "Cedar Trading · Evergreen Beer"). Brands and customers. */
export const nameWithAlias = (r: { name: string; alias?: string | null }) => (r.alias ? `${r.name} · ${r.alias}` : r.name);

/** The beer whose label a material is (brands.label_material_id), as a label line names it. */
export type LabelBrand = { name: string; alias: string | null };

/** A beer as a label order prints it: the alias, then the name in brackets ("Marsh Wren #2 (Bird #2)"), or the
 *  name alone. The vendor's invoice names beers by name and the owner's email by series, so the order carries both. */
export const labelOrderName = (b: { name: string; alias?: string | null }) => (b.alias ? `${b.alias} (${b.name})` : b.name);

/** A beer's label as a purchase order line reads it: "Bird #3 label". Read from the brand, so it follows a rename
 *  that the label item's own stored name ("Label · …") does not. */
export const labelLineName = (b: { name: string; alias?: string | null }) => `${labelOrderName(b)} label`;

/** A recipe's Brand pick: the "none" choice, then each brand as nameWithAlias. New brand is a button beside the pick. */
export const brandPickOptions = (brands: { id: string; name: string; alias?: string | null }[], none: { value: string; label: string }) =>
  [none, ...brands.map((b) => ({ value: b.id, label: nameWithAlias(b) }))];

/** A recipe as its title reads it: its own name (optional once it brews a brand) and the brand it brews. */
export type TitledRecipe = { name: string | null; brand: { name: string; alias?: string | null } | null };

/** What a recipe is called everywhere it is shown: the brand it brews, with alias ("Tree Newt #7 · Pond Series #7"),
 *  or its own name when it has no brand. The database requires a recipe to have one or the other. */
export const recipeTitle = (r: TitledRecipe) => (r.brand ? nameWithAlias(r.brand) : r.name ?? "");

/** A branded recipe's own name, shown muted beside its title, or null when it has none or it only repeats the
 *  brand's name or alias (case and outer spaces ignored). An unbranded recipe's name is its title, so it has none. */
export function recipeDescription(r: TitledRecipe): string | null {
  const name = r.name?.trim();
  if (!name || !r.brand) return null;
  const same = (other?: string | null) => other?.trim().toLowerCase() === name.toLowerCase();
  return same(r.brand.name) || same(r.brand.alias) ? null : name;
}

/** A stored country code as staff read it ("JP" → "Japan"); an unknown code prints as stored. */
export const countryName = (code: string) => COUNTRY_NAMES[code as CountryCode] ?? code;

/** The country picker's options, by name; the stored value is the code (COUNTRY_CODES). */
export const COUNTRY_OPTIONS = COUNTRY_CODES.map((value) => ({ value, label: COUNTRY_NAMES[value] }))
  .sort((a, b) => a.label.localeCompare(b.label, "en"));

/** The customer Type picker's options, shared by New customer and Customer detail; the stored value is the enum. */
export const CUSTOMER_TYPE_OPTIONS = CUSTOMER_TYPES.map((value) => ({ value, label: sentenceCase(value) }));

/** The location Uses picker's options; the stored value is the location_kind enum. */
export const LOCATION_USE_OPTIONS = LOCATION_USES.map((value) => ({ value, label: sentenceCase(value) }));

/** A location's uses as staff read them: ["storage", "taproom"] → "Storage · Taproom". */
export const locationUsesLabel = (uses: readonly string[]) => uses.map(sentenceCase).join(" · ");

/** The generic name stays readable year-round; the IANA identifier stays exact. */
export function timezoneLabel(timezone: string): string {
  try {
    const name = new Intl.DateTimeFormat("en-US", { timeZone: timezone, timeZoneName: "longGeneric" })
      .formatToParts(new Date("2026-01-01T12:00:00Z")).find((part) => part.type === "timeZoneName")!.value;
    return `${name} (${timezone})`;
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    // Keep an invalid value visible for correction; validation still blocks saving it.
    return `${timezone} (invalid timezone)`;
  }
}
