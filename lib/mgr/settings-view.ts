// lib/mgr/settings-view.ts — view-model for the Settings list (what each row
// says is set) and for its Brewery details, Production defaults and Material
// suggestions forms.
import type { ReportingBasisCorrection } from "@/lib/commands/compliance";
import type { TeamMember } from "@/lib/commands/invites";
import { connectionStateLabel, timezoneLabel } from "@/lib/mgr/labels";
import { submitReason } from "@/lib/mgr/submit-reason";
import { phoneError } from "@/lib/mgr/phone";
import { numberNotationError } from "@/lib/mgr/quantity-input";
import { dollarsInput, optionalMoneyError, toCents } from "@/lib/mgr/money";

/** The longest invoice address, as breweries.invoice_address checks it too. */
export const INVOICE_ADDRESS_MAX = 300;

export type BrewerySettings = {
  name: string; timezone: string; ttb_registry_no: string | null;
  customer_phone: string | null; invoice_address: string | null; fermentation_reading_due_hours: number; days_to_package: number;
  books_opened_on: string | null;
  /** The label vendor (get_brewery reads its name from the brewery's row, so an inactive one still shows),
   *  its price per 1,000 labels and the optional quantity break, in whole cents. */
  label_vendor: { id: string; name: string } | null;
  label_price_per_1000_cents: number | null;
  label_break_qty: number | null; label_break_price_per_1000_cents: number | null;
};

export type BasisHistoryRow = Omit<ReportingBasisCorrection, "corrected_by"> & { actor: string };

export function toBasisHistory(corrections: ReportingBasisCorrection[], team: Pick<TeamMember, "userId" | "name">[]): BasisHistoryRow[] {
  const names = new Map(team.map(member => [member.userId, member.name]));
  return corrections.map(({ corrected_by, ...row }) => ({
    ...row, actor: names.get(corrected_by) ?? "Former team member",
  }));
}

/** The Brewery details form's fields as text. */
export type BreweryDetailsValues = { name: string; timezone: string; ttb: string; phone: string; invoiceAddress: string; booksOpenedOn: string };

export function toBreweryDetailsValues(brewery: BrewerySettings): BreweryDetailsValues {
  return {
    name: brewery.name, timezone: brewery.timezone, ttb: brewery.ttb_registry_no ?? "",
    phone: brewery.customer_phone ?? "", invoiceAddress: brewery.invoice_address ?? "", booksOpenedOn: brewery.books_opened_on ?? "",
  };
}

/** The Production defaults form's fields as text. */
export type ProductionDefaultsValues = {
  hours: string; daysToPackage: string;
  /** "" is None. The prices are dollars per 1,000 labels, two decimals. */
  labelVendorId: string; labelPrice: string; breakQty: string; breakPrice: string;
};

export function toProductionDefaultsValues(brewery: BrewerySettings): ProductionDefaultsValues {
  return {
    hours: String(brewery.fermentation_reading_due_hours), daysToPackage: String(brewery.days_to_package),
    labelVendorId: brewery.label_vendor?.id ?? "", labelPrice: dollarsInput(brewery.label_price_per_1000_cents),
    breakQty: brewery.label_break_qty == null ? "" : String(brewery.label_break_qty),
    breakPrice: dollarsInput(brewery.label_break_price_per_1000_cents),
  };
}

/** The Label vendor choices: None, the active vendors (list_vendors({ active: true })), and the stored
 *  vendor as its own option when it is no longer active, so the form still names it. */
export function labelVendorOptions(active: { id: string; name: string }[], stored: { id: string; name: string } | null) {
  const vendors = stored && !active.some((vendor) => vendor.id === stored.id) ? [...active, stored] : active;
  return [{ value: "", label: "None" }, ...vendors.map((vendor) => ({ value: vendor.id, label: vendor.name }))];
}

type LabelValues = Pick<ProductionDefaultsValues, "labelVendorId" | "labelPrice" | "breakQty" | "breakPrice">;

/** The four label fields as set_brewery_operating_defaults takes them: null for None or a blank field. */
function labelInput(values: LabelValues) {
  return {
    labelVendorId: values.labelVendorId || null,
    labelPricePer1000Cents: toCents(values.labelPrice) ?? null,
    labelBreakQty: values.breakQty.trim() === "" ? null : Number(values.breakQty),
    labelBreakPricePer1000Cents: toCents(values.breakPrice) ?? null,
  };
}

/** The label fields to send, or undefined when none changed: the command then keeps the stored
 *  values, and a save of the other defaults does not take the cellar lock a label save takes. */
export function labelSettingsChange(values: LabelValues, initial: LabelValues) {
  const input = labelInput(values);
  return JSON.stringify(input) === JSON.stringify(labelInput(initial)) ? undefined : input;
}

/** What the label fields still need; the server refuses the same values. */
function labelReasons(values: LabelValues): string[] {
  const { labelVendorId, labelPricePer1000Cents: price, labelBreakQty: qty, labelBreakPricePer1000Cents: breakPrice } = labelInput(values);
  const missing: string[] = [];
  if (optionalMoneyError(values.labelPrice) || (labelVendorId && price === null)) missing.push("a label price per 1,000");
  if ((values.breakQty.trim() === "") !== (values.breakPrice.trim() === "")) missing.push("both the break quantity and its price, or neither");
  else if (qty !== null) {
    if (numberNotationError(values.breakQty) || !Number.isInteger(qty) || qty < 1) missing.push("a break quantity of 1 or more (whole numbers)");
    if (optionalMoneyError(values.breakPrice) || price === null || breakPrice === null || breakPrice >= price) missing.push("a break price below the label price");
  }
  return missing;
}

export function readingDueHoursIsValid(hours: number): boolean {
  return Number.isInteger(hours) && hours >= 1 && hours <= 168;
}

export function breweryOperatingDefaultsCommand(values: Pick<ProductionDefaultsValues, "hours" | "daysToPackage">) {
  return {
    name: "set_brewery_operating_defaults",
    input: { readingDueHours: Number(values.hours), daysToPackage: Number(values.daysToPackage) },
  };
}

/** Why Save brewery is withheld, or null. Harmless whitespace is not a change. */
export function breweryDetailsReason(values: BreweryDetailsValues, initial: BreweryDetailsValues): string | null {
  const missing: string[] = [];
  if (!values.name.trim()) missing.push("a brewery name");
  if (!values.timezone.trim()) missing.push("a timezone");
  if (phoneError(values.phone)) missing.push("a phone number, such as (503) 555-0142");
  if (values.invoiceAddress.trim().length > INVOICE_ADDRESS_MAX) missing.push(`an invoice address of ${INVOICE_ADDRESS_MAX} characters or fewer`);
  if (missing.length) return submitReason(missing);
  const changed = (Object.keys(values) as (keyof BreweryDetailsValues)[]).some(key => values[key].trim() !== initial[key].trim());
  return submitReason(changed ? [] : ["a change to brewery details"]);
}

/** Why Save production defaults is withheld, or null. Compares the numbers sent, not how they were typed. */
export function productionDefaultsReason(values: ProductionDefaultsValues, initial: ProductionDefaultsValues): string | null {
  const missing: string[] = [];
  const { readingDueHours, daysToPackage } = breweryOperatingDefaultsCommand(values).input;
  if (numberNotationError(values.hours) || !readingDueHoursIsValid(readingDueHours)) missing.push("reading overdue hours from 1 to 168 (whole numbers)");
  if (numberNotationError(values.daysToPackage) || !Number.isInteger(daysToPackage) || daysToPackage < 1 || daysToPackage > 120) missing.push("days to package from 1 to 120 (whole numbers)");
  missing.push(...labelReasons(values));
  if (missing.length) return submitReason(missing);
  const changed = labelSettingsChange(values, initial) !== undefined
    || readingDueHours !== Number(initial.hours) || daysToPackage !== Number(initial.daysToPackage);
  return submitReason(changed ? [] : ["a change to production defaults"]);
}

/** Server refreshes may arrive between independent writes. Keep locally edited fields. */
export function refreshSettingsValues<T extends Record<string, string>>(previous: T, values: T, initial: T): T {
  const refreshed = { ...values };
  for (const key of Object.keys(initial) as (keyof T)[]) {
    if (values[key] === previous[key]) refreshed[key] = initial[key];
  }
  return refreshed;
}

/** What Settings may know about the brewery's TypeSafe key (get_brewery_suggestion_settings):
 *  never the key, at most its last four characters, plus the suggestion switch. */
export type TypeSafeKeyStatus = {
  saved: boolean; last4: string | null; enabled: boolean;
  /** The last 30 days of kind suggestions; the read carries it, a key or switch save does not. */
  outcomes?: SuggestionOutcomes;
};

/** How this brewery's kind suggestions turned out (get_material_kind_suggestion_outcomes): names asked,
 *  names that got a suggestion, and of those saved as a material, how many kept that kind or have another. */
export type SuggestionOutcomes = { asked: number; suggested: number; kept: number; changed: number };

/** The Settings line for those counts, or null while no name has been asked. */
export function suggestionOutcomesLine(outcomes: SuggestionOutcomes | undefined): string | null {
  if (!outcomes || outcomes.asked === 0) return null;
  return `${outcomes.suggested} of ${outcomes.asked} names got a suggestion · ${outcomes.kept} kept · ${outcomes.changed} changed`;
}

/** A Settings row's second line, and whether an Admin has something to fix there. */
export type SettingsStatus = { detail: string; attention: boolean };

/** Connection states that stopped working. Never having connected is a choice, not a fault. */
const BROKEN_CONNECTION = ["recovery_required", "needs_reauthorization"];

/** "QuickBooks · Connected · Demo Books". `state` is undefined when it could not be read. */
export function connectionStatus(product: string, state: string | undefined, account?: string | null): SettingsStatus {
  if (state === undefined) return { detail: `${product} · status unavailable`, attention: false };
  const working = state === "connected" || state === "active";
  return {
    detail: [product, connectionStateLabel(state), ...(working && account ? [account] : [])].join(" · "),
    attention: BROKEN_CONNECTION.includes(state),
  };
}

/** COLA search and label retrieval refuse without the TTB number, so a blank one is asked for here too. */
export function breweryStatus({ timezone, ttb }: { timezone: string; ttb: string }): SettingsStatus {
  return ttb.trim() ? { detail: timezoneLabel(timezone), attention: false } : { detail: "Add your TTB registry number", attention: true };
}

/** `warehouse` is the portal fulfillment warehouse's name, undefined when none is set or it lost its Warehouse use. */
export function fulfillmentStatus(warehouse: string | undefined): SettingsStatus {
  return warehouse
    ? { detail: `Portal orders ship from ${warehouse}`, attention: false }
    : { detail: "Choose the warehouse portal orders ship from", attention: true };
}

export type SettingsViewModel = {
  name: string;
  /** Tenancy: "shared" (many breweries on one deployment) or "dedicated" (MGR_DEDICATED); not where the app runs. */
  deployment: string;
  team: string;
  locations: string;
  brewery: SettingsStatus;
  fulfillment: SettingsStatus;
  accounting: SettingsStatus;
  pos: SettingsStatus;
  chat: SettingsStatus;
};

/**
 * The set_books_opened_on input for a form save, or undefined when the date did
 * not change. It is its own command (refused after a filed period), so the form
 * sends it only on change and a refused date never blocks the other fields.
 */
export function booksOpenedChange(before: string, after: string): { booksOpenedOn: string | null } | undefined {
  if (before === after) return undefined;
  return { booksOpenedOn: after || null };
}
