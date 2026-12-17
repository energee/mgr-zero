// lib/mgr/settings-view.ts — view-model for Settings (get_brewery extras).
import type { GatewayModelOption } from "@/lib/chat/models";
import type { ReportingBasisCorrection } from "@/lib/commands/compliance";
import { submitReason } from "@/lib/mgr/submit-reason";
import { phoneError } from "@/lib/mgr/phone";
import type { UnitsViewModel } from "@/lib/mgr/units-view";
import type { ReleaseSettingsValues, ReleaseShareRow } from "@/lib/mgr/release-settings-view";
import type { PalletRulesValues } from "@/lib/mgr/pallet-rules-view";
import { dollarsInput, optionalMoneyError, toCents } from "@/lib/mgr/money";

export type BrewerySettings = {
  name: string; timezone: string; ttb_registry_no: string | null;
  customer_phone: string | null; fermentation_reading_due_hours: number; days_to_package: number;
  books_opened_on: string | null;
  /** The label vendor (get_brewery reads its name from the brewery's row, so an inactive one still shows),
   *  its price per 1,000 labels and the optional quantity break, in whole cents. */
  label_vendor: { id: string; name: string } | null;
  label_price_per_1000_cents: number | null;
  label_break_qty: number | null; label_break_price_per_1000_cents: number | null;
};

export type BrewerySettingsValues = {
  name: string; timezone: string; ttb: string; phone: string; hours: string;
  daysToPackage: string; booksOpenedOn: string;
  /** "" is None. The prices are dollars per 1,000 labels, two decimals. */
  labelVendorId: string; labelPrice: string; breakQty: string; breakPrice: string;
};

export function toBrewerySettingsValues(brewery: BrewerySettings): BrewerySettingsValues {
  return {
    name: brewery.name, timezone: brewery.timezone, ttb: brewery.ttb_registry_no ?? "",
    phone: brewery.customer_phone ?? "",
    hours: String(brewery.fermentation_reading_due_hours), daysToPackage: String(brewery.days_to_package),
    booksOpenedOn: brewery.books_opened_on ?? "",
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

type LabelValues = Pick<BrewerySettingsValues, "labelVendorId" | "labelPrice" | "breakQty" | "breakPrice">;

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
 *  values, and a save of the other details does not take the cellar lock a label save takes. */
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
    if (!Number.isInteger(qty) || qty < 1) missing.push("a break quantity of 1 or more (whole numbers)");
    if (optionalMoneyError(values.breakPrice) || price === null || breakPrice === null || breakPrice >= price) missing.push("a break price below the label price");
  }
  return missing;
}

export function readingDueHoursIsValid(hours: number): boolean {
  return Number.isInteger(hours) && hours >= 1 && hours <= 168;
}

export function breweryOperatingDefaultsCommand(values: Pick<BrewerySettingsValues, "hours" | "daysToPackage">) {
  const readingDueHours = Number(values.hours);
  const daysToPackage = Number(values.daysToPackage);
  return {
    name: "set_brewery_operating_defaults",
    input: { readingDueHours, daysToPackage },
    valid: readingDueHoursIsValid(readingDueHours)
      && Number.isInteger(daysToPackage) && daysToPackage >= 1 && daysToPackage <= 120,
  };
}

/** Compare the values sent by Settings, not harmless whitespace or numeric formatting. */
export function brewerySettingsReason(values: BrewerySettingsValues, initial: BrewerySettingsValues): string | null {
  const missing: string[] = [];
  if (!values.name.trim()) missing.push("a brewery name");
  if (!values.timezone.trim()) missing.push("a timezone");
  if (phoneError(values.phone)) missing.push("a phone number, such as (503) 555-0142");
  const { readingDueHours, daysToPackage } = breweryOperatingDefaultsCommand(values).input;
  if (!readingDueHoursIsValid(readingDueHours)) missing.push("reading overdue hours from 1 to 168 (whole numbers)");
  if (!Number.isInteger(daysToPackage) || daysToPackage < 1 || daysToPackage > 120) missing.push("days to package from 1 to 120 (whole numbers)");
  missing.push(...labelReasons(values));
  if (missing.length) return submitReason(missing);
  // The label fields compare as the command values they send (labelSettingsChange); the rest compare here.
  const labelKeys: (keyof BrewerySettingsValues)[] = ["labelVendorId", "labelPrice", "breakQty", "breakPrice"];
  const otherKeys = (Object.keys(values) as (keyof BrewerySettingsValues)[]).filter(key => !labelKeys.includes(key));
  const changed = labelSettingsChange(values, initial) !== undefined || otherKeys.some(key => {
    if (key === "hours" || key === "daysToPackage") return Number(values[key]) !== Number(initial[key]);
    return values[key].trim() !== initial[key].trim();
  });
  return submitReason(changed ? [] : ["a change to brewery details"]);
}

/** Server refreshes may arrive between independent writes. Keep locally edited fields. */
export function refreshBrewerySettingsValues(previous: BrewerySettingsValues, values: BrewerySettingsValues, initial: BrewerySettingsValues): BrewerySettingsValues {
  const refreshed = { ...values };
  for (const key of Object.keys(initial) as (keyof BrewerySettingsValues)[]) {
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

export type SettingsViewModel = {
  backHref?: string;
  name: string;
  timezone: string;
  timezoneOptions: string[];
  ttb: string;
  phone: string;
  overdueHours: string;
  daysToPackage: string;
  /** The day compliance reports start counting (YYYY-MM-DD), or "" when unset. */
  booksOpenedOn: string;
  hasFiledReports?: boolean;
  basisCorrections?: ReportingBasisCorrection[];
  aiModel: string;
  aiModels: GatewayModelOption[];
  /** Whether outside agents such as Claude or ChatGPT may connect. */
  agentsEnabled: boolean;
  /** The TypeSafe key status and the "Suggest kinds for new materials" switch. */
  suggestions: TypeSafeKeyStatus;
  /** Tenancy: "shared" (many breweries on one deployment) or "dedicated" (MGR_DEDICATED); not where the app runs. */
  deployment: string;
  /** Portal fulfillment location id, or null when none is set. */
  warehouseId: string | null;
  warehouseOptions: { id: string; name: string }[];
  locations: string;
  team: string;
  /** The brewery gravity unit chips; live passes GravityUnitForm in their place. */
  units?: UnitsViewModel;
  /** The Releases section and each customer's limit; live passes ReleaseSettingsForm in their place. */
  releases?: ReleaseSettingsValues;
  releaseShares?: ReleaseShareRow[];
  /** The Pallets section and its keg size columns; live passes PalletRulesForm in its place. */
  pallets?: { values: PalletRulesValues; sizes: string[] };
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
