"use client";

import { useId, useState } from "react";
import { E } from "@/components/mgr/e";
import { FieldDescription, FieldLegend, FieldSet } from "@/components/ui/field";
import { CommandFormFooter, CommandFormMessage } from "@/components/mgr/command-form";
import { phoneError } from "@/lib/mgr/phone";
import { optionalMoneyError } from "@/lib/mgr/money";
import { brewerySettingsReason, refreshBrewerySettingsValues, type BrewerySettingsValues } from "@/lib/mgr/settings-view";
import { TimezonePicker } from "@/components/mgr/timezone-picker";

/** The Brewery details section of Settings: its own form, named by its legend, saved only by Save brewery.
 *  `labelVendors` are the Label vendor choices, from labelVendorOptions. */
export function BrewerySettingsFormView({ initial, labelVendors, onSave, busy = false, error = null, basisLocked = false, fieldErrors = {} }: {
  initial: BrewerySettingsValues;
  labelVendors: { value: string; label: string }[];
  onSave?: (values: BrewerySettingsValues) => void;
  busy?: boolean;
  error?: string | null;
  basisLocked?: boolean;
  fieldErrors?: Partial<Record<keyof BrewerySettingsValues, string>>;
}) {
  const [values, setValues] = useState(initial);
  const [source, setSource] = useState(initial);
  if ((Object.keys(initial) as (keyof BrewerySettingsValues)[]).some(key => initial[key] !== source[key])) {
    setValues(refreshBrewerySettingsValues(source, values, initial));
    setSource(initial);
  }
  const id = useId();
  const change = (key: keyof BrewerySettingsValues, value: string) => setValues((current) => ({ ...current, [key]: value }));
  const reason = brewerySettingsReason(values, initial);
  const field = (key: keyof BrewerySettingsValues, label: string, type = "text", required = false) => (
    E.edit(label, values[key], type, undefined, { onChange: (nextValue: string) => change(key, nextValue), id: `${id}-${key}`, required, error: fieldErrors[key] })
  );
  return <form noValidate onSubmit={(event) => { event.preventDefault(); if (!busy && !reason && event.currentTarget.checkValidity()) onSave?.(values); }}>
    <FieldSet className="min-w-0" disabled={busy}>
      <FieldLegend><h2 className="font-heading text-xl font-semibold">Brewery details</h2></FieldLegend>
      <div className="grid gap-4 @min-[24rem]:grid-cols-2">
        {field("name", "Brewery name", "text", true)}
        <TimezonePicker id={`${id}-timezone`} label="Timezone" value={values.timezone} onChange={(timezone) => change("timezone", timezone)} />
        {/* A blank number only warns (#1500): COLA search and label retrieval refuse without it, nothing else does. */}
        <div className="flex min-w-0 flex-col gap-2">
          {field("ttb", "TTB registry number")}
          {!values.ttb.trim() && <FieldDescription className="text-warning-foreground">COLA search and label retrieval need this number.</FieldDescription>}
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          {E.edit("Customer-facing phone", values.phone, "tel", undefined, { onChange: (nextValue: string) => change("phone", nextValue), id: `${id}-phone`, placeholder: "(503) 555-0142", error: fieldErrors.phone ?? phoneError(values.phone), "aria-describedby": `${id}-phone-help` })}
          <FieldDescription id={`${id}-phone-help`}>Printed on the portal when online payment is unavailable. Leave empty for none.</FieldDescription>
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          {E.edit("Reading overdue after (hours)", values.hours, "number", undefined, { required: true, id: `${id}-hours`, onChange: value => change("hours", value), min: 1, max: 168, step: 1, "aria-describedby": `${id}-hours-help` })}
          <FieldDescription id={`${id}-hours-help`}>Required: a whole number from 1 to 168. It cannot be blank or 0.</FieldDescription>
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          {E.edit("Days to package", values.daysToPackage, "number", undefined, { onChange: (value) => change("daysToPackage", value), id: `${id}-daysToPackage`, min: 1, max: 120, step: 1, required: true, "aria-describedby": `${id}-daysToPackage-help` })}
          <FieldDescription id={`${id}-daysToPackage-help`}>Required: a whole number from 1 to 120. Expected days from brewing to packaging. Planning uses this for projected batch packaging materials.</FieldDescription>
        </div>
        {E.pick("Label vendor", values.labelVendorId, labelVendors, { id: `${id}-labelVendorId`, onChange: (value) => change("labelVendorId", value) })}
        {E.edit("Label price per 1,000 ($)", values.labelPrice, "number", undefined, { id: `${id}-labelPrice`, onChange: (value) => change("labelPrice", value), min: 0, step: 0.01, error: optionalMoneyError(values.labelPrice) })}
        {E.edit("Break quantity (labels)", values.breakQty, "number", undefined, { id: `${id}-breakQty`, onChange: (value) => change("breakQty", value), min: 1, step: 1, "aria-describedby": `${id}-break-help` })}
        {E.edit("Break price per 1,000 ($)", values.breakPrice, "number", undefined, { id: `${id}-breakPrice`, onChange: (value) => change("breakPrice", value), min: 0, step: 0.01, error: optionalMoneyError(values.breakPrice), "aria-describedby": `${id}-break-help` })}
        <FieldDescription id={`${id}-break-help`} className="@min-[24rem]:col-span-2">An order of this many labels or more uses the break price.</FieldDescription>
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
