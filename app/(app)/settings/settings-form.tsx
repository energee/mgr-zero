// app/(app)/settings/settings-form.tsx — saves Brewery details with
// update_brewery, then the books-opened date with its own command.
"use client";

import { BrewerySettingsFormView } from "@/components/mgr/views/brewery-settings-form";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { toast } from "sonner";
import { booksOpenedChange, breweryDetailsReason, toBreweryDetailsValues, type BrewerySettings } from "@/lib/mgr/settings-view";

export function SettingsForm({ brewery, hasFiledReports = false }: { brewery: BrewerySettings; hasFiledReports?: boolean }) {
  const action = useCommandAction(undefined, ["name", "customerPhone"]);
  const initial = toBreweryDetailsValues(brewery);
  return <BrewerySettingsFormView
    basisLocked={hasFiledReports}
    initial={initial}
    busy={action.busy} error={action.error}
    fieldErrors={{ name: action.fieldErrors.name, phone: action.fieldErrors.customerPhone }}
    onSave={(v) => {
      if (action.busy || breweryDetailsReason(v, initial)) return;
      // The books-opened date (frozen after any filed snapshot) has its own command,
      // so it runs only when changed, after the basics save.
      const books = booksOpenedChange(brewery.books_opened_on ?? "", v.booksOpenedOn);
      const saved = () => toast.success("Brewery details saved");
      // update_brewery requires the reading hours, which Production defaults edits: send the stored value back.
      void action.run("update_brewery", { name: v.name, timezone: v.timezone, ttbRegistryNo: v.ttb, customerPhone: v.phone, readingDueHours: brewery.fermentation_reading_due_hours },
        books ? () => { void action.run("set_books_opened_on", books, saved); } : saved);
    }}
  />;
}
