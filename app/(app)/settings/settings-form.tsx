"use client";

import { BrewerySettingsFormView } from "@/components/mgr/views/brewery-settings-form";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { toast } from "sonner";
import { booksOpenedChange, toBrewerySettingsValues, breweryOperatingDefaultsCommand, brewerySettingsReason, labelSettingsChange, labelVendorOptions, type BrewerySettings } from "@/lib/mgr/settings-view";

export type { BrewerySettings } from "@/lib/mgr/settings-view";

/** `vendors` are the active vendors (list_vendors({ active: true })) Label vendor offers. */
export function SettingsForm({ brewery, vendors, hasFiledReports = false }: { brewery: BrewerySettings; vendors: { id: string; name: string }[]; hasFiledReports?: boolean }) {
  const action = useCommandAction(undefined, ["name", "customerPhone"]);
  const initial = toBrewerySettingsValues(brewery);
  return <BrewerySettingsFormView
    basisLocked={hasFiledReports}
    initial={initial}
    labelVendors={labelVendorOptions(vendors, brewery.label_vendor)}
    busy={action.busy} error={action.error}
    fieldErrors={{ name: action.fieldErrors.name, phone: action.fieldErrors.customerPhone }}
    onSave={(v) => {
      if (action.busy || brewerySettingsReason(v, initial)) return;
      const defaults = breweryOperatingDefaultsCommand(v);
      if (!defaults.valid) return;
      // The books-opened date (frozen after any filed snapshot) has its own command,
      // so it runs only when changed, after the basics save. The label fields ride
      // with the operating defaults, also only when one of them changed.
      const books = booksOpenedChange(brewery.books_opened_on ?? "", v.booksOpenedOn);
      const label = labelSettingsChange(v, initial);
      const saved = () => toast.success("Brewery settings saved");
      const saveDefaults = () => { void action.run(defaults.name, { ...defaults.input, ...label }, books ? () => { void action.run("set_books_opened_on", books, saved); } : saved); };
      void action.run("update_brewery", { name: v.name, timezone: v.timezone, ttbRegistryNo: v.ttb, customerPhone: v.phone, readingDueHours: defaults.input.readingDueHours }, saveDefaults);
    }}
  />;
}
