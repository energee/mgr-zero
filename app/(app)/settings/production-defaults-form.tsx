// app/(app)/settings/production-defaults-form.tsx — saves Production defaults
// with set_brewery_operating_defaults.
"use client";

import { toast } from "sonner";
import { ProductionDefaultsFormView } from "@/components/mgr/views/production-defaults-form";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { breweryOperatingDefaultsCommand, labelSettingsChange, labelVendorOptions, productionDefaultsReason, toProductionDefaultsValues, type BrewerySettings } from "@/lib/mgr/settings-view";

/** `vendors` are the active vendors (list_vendors({ active: true })) Label vendor offers. */
export function ProductionDefaultsForm({ brewery, vendors }: { brewery: BrewerySettings; vendors: { id: string; name: string }[] }) {
  const action = useCommandAction();
  const initial = toProductionDefaultsValues(brewery);
  return <ProductionDefaultsFormView
    initial={initial}
    labelVendors={labelVendorOptions(vendors, brewery.label_vendor)}
    busy={action.busy} error={action.error}
    onSave={(v) => {
      if (action.busy || productionDefaultsReason(v, initial)) return;
      const defaults = breweryOperatingDefaultsCommand(v);
      // The label fields ride along only when one of them changed.
      void action.run(defaults.name, { ...defaults.input, ...labelSettingsChange(v, initial) }, () => toast.success("Production defaults saved"));
    }}
  />;
}
