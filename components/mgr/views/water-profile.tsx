// components/mgr/views/water-profile.tsx — Water profile sheet: a name, six
// required, nonnegative ions in ppm, then optional alkalinity as CaCO3, water
// pH (0–14, the water's own, not mash pH) and notes (#1205). The form wraps it in water-profile-form.tsx around
// upsert_water_profile.
"use client";
import { E } from "@/components/mgr/e";
import { FieldDescription } from "@/components/ui/field";
import { IONS, waterPpmError, waterPhError, waterProfileSaveReason, type WaterProfileFields } from "@/lib/mgr/water-profiles-view";
import { useTouchedLines } from "@/lib/mgr/touched-lines";
import type { ReactNode } from "react";
import { Fragment, useId, useState } from "react";

export function WaterProfileView({ fields, onChange, validationAttempted = false, messages, footer, submitting = false, nameError }: {
  fields: WaterProfileFields; onChange?: (patch: Partial<WaterProfileFields>) => void; validationAttempted?: boolean; messages?: ReactNode; footer?: ReactNode; submitting?: boolean;
  /** Live: the save's refusal of the name, such as a duplicate. */
  nameError?: string;
}) {
  const id = useId();
  const [internalFields, setInternalFields] = useState(fields);
  const values = onChange ? fields : internalFields;
  const touched = useTouchedLines(!onChange || validationAttempted);
  const set = (key: keyof WaterProfileFields) => (nextValue: string) => {
    const patch = { [key]: nextValue };
    if (onChange) onChange(patch);
    else setInternalFields(previous => ({ ...previous, ...patch }));
  };
  const ion = ([key, label]: (typeof IONS)[number], index: number) => (
    <Fragment key={key}>{E.edit(`${label} (ppm)`, values[key], "number", undefined, { id: `${id}-${key}`, onChange: set(key), onBlur: () => touched.touch(index), error: touched.shown(index) ? waterPpmError(values[key]) : undefined, required: true, min: "0", max: "999999.9", step: "any" })}</Fragment>
  );
  return <>
    <fieldset disabled={submitting} className="flex flex-col gap-3">
      {E.edit("Profile name", values.name, "text", undefined, { id: `${id}-name`, onChange: set("name"), required: true, error: nameError })}
      {E.ttl("Ions", undefined, E.help("ppm is the same as mg/L. Enter 0 to 999,999.9; values are kept to one decimal place.", "About Ions"))}
      {E.cols(ion(IONS[0], 0), ion(IONS[1], 1))}
      {E.cols(ion(IONS[2], 2), ion(IONS[3], 3))}
      {E.cols(ion(IONS[4], 4), ion(IONS[5], 5))}
      {E.cols(
        E.edit("Alkalinity as CaCO3 (ppm) · optional", values.alkalinity_ppm, "number", undefined, { id: `${id}-alkalinity`, onChange: set("alkalinity_ppm"), onBlur: () => touched.touch(IONS.length), error: touched.shown(IONS.length) ? waterPpmError(values.alkalinity_ppm, true) : undefined, min: "0", max: "999999.9", step: "any" }),
        E.edit("Water pH · optional", values.water_ph, "number", undefined, { id: `${id}-ph`, onChange: set("water_ph"), onBlur: () => touched.touch(IONS.length + 1), error: touched.shown(IONS.length + 1) ? waterPhError(values.water_ph) : undefined, min: "0", max: "14", step: "any", help: "The water’s own pH, 0 to 14, not a recipe’s target mash pH." }),
      )}
      {E.edit("Notes · optional", values.note, "text", undefined, { id: `${id}-note`, onChange: set("note"), maxLength: 2000, "aria-describedby": values.note.length >= 1800 ? `${id}-note-count` : undefined })}
      {values.note.length >= 1800 && <FieldDescription id={`${id}-note-count`}><output htmlFor={`${id}-note`}>{values.note.length} / 2000</output> characters</FieldDescription>}
    </fieldset>
    {messages}
    {footer !== undefined ? footer : E.submit("Save water profile", { reason: waterProfileSaveReason(values), submitting })}
  </>;
}
