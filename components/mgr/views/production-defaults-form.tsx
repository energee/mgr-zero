// components/mgr/views/production-defaults-form.tsx — the Production defaults
// page's form: when a reading is overdue, days to package, and label pricing.
// Saved by Save production defaults.
"use client";

import { useId } from "react";
import { E } from "@/components/mgr/e";
import { FieldDescription, FieldSet } from "@/components/ui/field";
import { CommandFormFooter, CommandFormMessage } from "@/components/mgr/command-form";
import { optionalMoneyError } from "@/lib/mgr/money";
import { productionDefaultsReason, type ProductionDefaultsValues } from "@/lib/mgr/settings-view";
import { useSettingsValues } from "./use-settings-values";

/** `labelVendors` are the Label vendor choices, from labelVendorOptions. */
export function ProductionDefaultsFormView({ initial, labelVendors, onSave, busy = false, error = null }: {
  initial: ProductionDefaultsValues;
  labelVendors: { value: string; label: string }[];
  onSave?: (values: ProductionDefaultsValues) => void;
  busy?: boolean;
  error?: string | null;
}) {
  const [values, change] = useSettingsValues(initial);
  const id = useId();
  const reason = productionDefaultsReason(values, initial);
  return <form aria-label="Production defaults" noValidate onSubmit={(event) => { event.preventDefault(); if (!busy && !reason) onSave?.(values); }}>
    <FieldSet className="min-w-0" disabled={busy}>
      <div className="grid gap-4 @min-[24rem]:grid-cols-2">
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
      </div>
      <CommandFormMessage error={error} />
      <CommandFormFooter className="@min-[24rem]:flex-row @min-[24rem]:items-center @min-[24rem]:justify-end">{E.submit("Save production defaults", { submitting: busy, reason })}</CommandFormFooter>
    </FieldSet>
  </form>;
}
