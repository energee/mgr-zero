"use client";

import { useId } from "react";
import { E, fieldLabel } from "@/components/mgr/e";
import { Field, FieldDescription, FieldSet } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { CommandFormFooter, CommandFormMessage } from "@/components/mgr/command-form";
import { phoneError } from "@/lib/mgr/phone";
import { breweryDetailsReason, type BreweryDetailsValues } from "@/lib/mgr/settings-view";
import { useSettingsValues } from "./use-settings-values";
import { TimezonePicker } from "@/components/mgr/timezone-picker";

/** The Brewery details page's form, saved by Save brewery. `basisLocked` is true once a report is
 *  filed: the server then refuses a new timezone or books-opened date, so neither can be edited. */
export function BrewerySettingsFormView({ initial, onSave, busy = false, error = null, basisLocked = false, fieldErrors = {} }: {
  initial: BreweryDetailsValues;
  onSave?: (values: BreweryDetailsValues) => void;
  busy?: boolean;
  error?: string | null;
  basisLocked?: boolean;
  fieldErrors?: Partial<Record<keyof BreweryDetailsValues, string>>;
}) {
  const [values, change] = useSettingsValues(initial);
  const id = useId();
  const reason = breweryDetailsReason(values, initial);
  const field = (key: keyof BreweryDetailsValues, label: string, type = "text", required = false) => (
    E.edit(label, values[key], type, undefined, { onChange: (nextValue: string) => change(key, nextValue), id: `${id}-${key}`, required, error: fieldErrors[key] })
  );
  return <form aria-label="Brewery details" noValidate onSubmit={(event) => { event.preventDefault(); if (!busy && !reason && event.currentTarget.checkValidity()) onSave?.(values); }}>
    <FieldSet className="min-w-0" disabled={busy}>
      <div className="grid gap-4 @min-[24rem]:grid-cols-2">
        {field("name", "Brewery name", "text", true)}
        <div className="flex min-w-0 flex-col gap-2">
          <TimezonePicker id={`${id}-timezone`} label="Timezone" value={values.timezone} disabled={basisLocked} onChange={(timezone) => change("timezone", timezone)} />
          {basisLocked && <FieldDescription>Locked since your first filed report.</FieldDescription>}
        </div>
        {/* A blank number only warns (#1500): COLA search and label retrieval refuse without it, nothing else does. */}
        <div className="flex min-w-0 flex-col gap-2">
          {field("ttb", "TTB registry number")}
          {!values.ttb.trim() && <FieldDescription className="text-warning-foreground">COLA search and label retrieval need this number.</FieldDescription>}
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          {E.edit("Customer-facing phone", values.phone, "tel", undefined, { onChange: (nextValue: string) => change("phone", nextValue), id: `${id}-phone`, placeholder: "(503) 555-0142", error: fieldErrors.phone ?? phoneError(values.phone), "aria-describedby": `${id}-phone-help` })}
          <FieldDescription id={`${id}-phone-help`}>Shown to buyers in the portal and in order confirmation emails. Leave empty for none.</FieldDescription>
        </div>
        <Field className="@min-[24rem]:col-span-2">
          {fieldLabel("Invoice address", "Prints under the brewery name at the top of invoices and credit memos. Leave empty to print only the name.", { htmlFor: `${id}-invoiceAddress` })}
          <Textarea id={`${id}-invoiceAddress`} rows={3} value={values.invoiceAddress} onChange={(event) => change("invoiceAddress", event.target.value)} />
        </Field>
        <div className="flex min-w-0 flex-col gap-2 @min-[24rem]:col-span-2">
          {E.edit("Books opened on · optional", values.booksOpenedOn, "date", undefined, { onChange: (nextValue: string) => change("booksOpenedOn", nextValue), id: `${id}-booksOpenedOn`, disabled: basisLocked, "aria-describedby": `${id}-booksOpenedOn-help` })}
          <FieldDescription id={`${id}-booksOpenedOn-help`}>{basisLocked ? "Filed reporting basis. Use Correct reporting basis below to record a correction and flag affected periods." : "Set or clear before your first filed snapshot. Later changes require a recorded admin correction."}</FieldDescription>
        </div>
      </div>
      <CommandFormMessage error={error} />
      <CommandFormFooter className="@min-[24rem]:flex-row @min-[24rem]:items-center @min-[24rem]:justify-end">{E.submit("Save brewery", { submitting: busy, reason })}</CommandFormFooter>
    </FieldSet>
  </form>;
}
