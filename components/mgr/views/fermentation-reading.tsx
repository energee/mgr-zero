import type { FormEventHandler } from "react";
import type { StaffRole } from "@/lib/commands/registry";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { Button } from "@/components/ui/button";
import { gravityPlaceholder, gravityUnitShort, type GravityUnit } from "@/lib/mgr/gravity-unit";
import { E } from "@/components/mgr/e";
import { READING_BOUNDS, readingRecoveryActions } from "@/lib/composer/offline-policy";
import { batNo } from "@/lib/mgr/doc-no";
import { gravityUnitHint, readingValidation } from "@/lib/mgr/fermentation-reading-view";
import { stopEnterSubmit } from "@/components/mgr/irreversible-submit";
import { SubmitButton } from "@/components/mgr/submit-button";
import { formatDateTime } from "@/lib/date-format";

export type FermentationReadingValues = {
  observedAt: string;
  tempF: string;
  gravity: string;
  ph: string;
  note: string;
};

/** Which tank receives the reading, and its batch when the occupancy names one (#716). */
export type FermentationReadingIdentity = { vessel: string; batch?: string };

/** Names the tank and batch from list_occupancies facts; absent facts stay absent. */
export function readingIdentity(o: { vessel_name: string | null; batch_no: number | null; brand_name: string | null }): FermentationReadingIdentity {
  const batch = [o.batch_no == null ? null : batNo(o.batch_no), o.brand_name].filter(Boolean).join(" · ");
  return { vessel: o.vessel_name ?? "unknown vessel", ...(batch ? { batch } : {}) };
}

export type FermentationReadingRecovery = {
  state: "queued" | "uncertain" | "fix" | "permission_changed";
  discardLabel: string;
};

type Measurement = "tempF" | "gravity" | "ph";

/** Temperature, gravity and pH, as the reading sheet and a logged reading's Correct sheet take them. `prior` is that
 *  tank's last reading, shown as placeholders. `sheet` is the reading sheet, which needs a temperature and starts there. */
export function MeasurementFields({ values, unit, errors, prior, sheet = false, onChange }: {
  values: Record<Measurement, string>; unit: GravityUnit; errors: Partial<Record<Measurement, string>>;
  prior?: Partial<Record<Measurement, string>>; sheet?: boolean; onChange?: (field: Measurement, value: string) => void;
}) {
  const field = (name: Measurement) => ({ readOnly: !onChange, error: errors[name], onChange: onChange && ((value: string) => onChange(name, value)) });
  return <>
    {/* Prior values stay placeholders until entered; Temperature can also step from its prior value.
        Focus Temperature when the sheet opens for input. */}
    {E.edit(`Temperature (°F)${sheet ? "" : " · optional"}`, values.tempF, "number", undefined, { ...field("tempF"), id: "fr-temp", autoFocus: sheet && Boolean(onChange), required: sheet, ...READING_BOUNDS.tempF, placeholder: prior?.tempF && `Prior ${prior.tempF}`, startingValue: prior?.tempF ? Number(prior.tempF) : null, error: values.tempF ? errors.tempF : undefined })}
    {/* A phone's decimal keypad has no minus key, and a negative °P is valid, so °P gets the full keyboard. */}
    {E.edit(`Gravity (${gravityUnitShort(unit)}) · optional`, values.gravity, "text", undefined, { ...field("gravity"), id: "fr-gravity", inputMode: unit === "plato" ? undefined : "decimal", placeholder: prior?.gravity ? `Prior ${prior.gravity}` : gravityPlaceholder(unit), help: unit === "plato" ? "Fermented beer can read below 0 °P." : undefined, note: gravityUnitHint(values.gravity, unit) })}
    {E.edit("pH · optional", values.ph, "number", undefined, { ...field("ph"), compact: true, id: "fr-ph", ...READING_BOUNDS.ph, placeholder: prior?.ph && `Prior ${prior.ph}` })}
  </>;
}

export function FermentationReadingView({
  formId,
  values,
  identity,
  unit,
  timeZone,
  prior,
  priorAt,
  overdueSince,
  timeError,
  locked = false,
  busy = false,
  error,
  notice,
  onChange,
  onSubmit,
}: {
  values: FermentationReadingValues;
  formId: string;
  identity: FermentationReadingIdentity;
  unit: GravityUnit;
  timeZone: string;
  prior?: Partial<Pick<FermentationReadingValues, "tempF" | "gravity" | "ph">>;
  priorAt?: string;
  overdueSince?: string | null;
  /** Why the tank takes no reading at this time (readingTimeError). */
  timeError?: string;
  locked?: boolean;
  busy?: boolean;
  error?: string | null;
  notice?: string | null;
  onChange?: (field: keyof FermentationReadingValues, value: string) => void;
  onSubmit?: FormEventHandler<HTMLFormElement>;
}) {
  const { errors } = readingValidation(values, unit, timeError);
  const field = (name: keyof FermentationReadingValues) => ({
    readOnly: !onChange,
    onChange: onChange ? (value: string) => onChange(name, value) : undefined,
  });
  return (
    <form id={formId} onKeyDown={stopEnterSubmit} onSubmit={onSubmit} className="flex flex-col gap-4">
      <p className="text-sm">
        <span className="font-medium">{identity.vessel}</span>
        {identity.batch && <span className="text-muted-foreground"> · {identity.batch}</span>}
      </p>
      {overdueSince && E.note(`Reading overdue since ${overdueSince}`, "alert")}
      {priorAt && E.fld("Last reading", priorAt)}
      <fieldset disabled={locked || busy} className="flex flex-col gap-4">
        {/* The time defaults to now, so it stays folded until someone changes it (#1508). A refused time opens the fold;
            nothing closes it again, so it never folds away while someone types in it. */}
        <details ref={fold => { if (fold && errors.observedAt) fold.open = true; }} className="flex flex-col gap-2">
          <summary className="text-sm">Observed {values.observedAt ? formatDateTime(`${values.observedAt}Z`, "UTC") : "now"} · Change</summary>
          {E.edit(`Observed at (${timeZone})`, values.observedAt, "datetime-local", undefined, { ...field("observedAt"), id: "fr-observed", step: "1", required: true, error: errors.observedAt })}
        </details>
        <MeasurementFields sheet values={values} unit={unit} errors={errors} prior={prior} onChange={onChange} />
        {E.edit("Note · optional", values.note, "text", undefined, { ...field("note"), id: "fr-note" })}
      </fieldset>
      {notice && <p role="status" className="text-sm text-muted-foreground">{notice}</p>}
      <CommandFormMessage error={error} />
    </form>
  );
}

/** E.pin's class for these actions: on a desk row the "Still needed" line sits on its own line above the two buttons,
 *  not squeezed between them. */
export const READING_PIN = "md:flex-wrap md:[&>p]:order-first md:[&>p]:basis-full md:[&>p]:text-right";

/** `next` adds Save and next tank, a second submit named "next" that saves and opens the next occupied tank's reading
 *  in the Cellar map's tile order (#1508); the caller passes it only when such a tank exists. */
export function FermentationReadingActionsView({ formId, values, unit, timeError, recovery, roles, busy = false, next = false, onFix, onDiscard }: {
  formId: string;
  values: FermentationReadingValues;
  recovery?: FermentationReadingRecovery;
  roles?: readonly StaffRole[];
  busy?: boolean;
  unit: GravityUnit;
  timeError?: string;
  next?: boolean;
  onFix?: () => void;
  onDiscard?: () => void;
}) {
  const reason = readingValidation(values, unit, timeError).reason;
  const actions = recovery && readingRecoveryActions(recovery.state, roles);
  return recovery ? <>
    {actions?.retryable && <Button form={formId} type="submit" variant="outline" disabled={busy}>{busy ? "Retrying…" : "Retry exact reading"}</Button>}
    {actions?.fixable && <Button type="button" variant="outline" disabled={busy} onClick={onFix}>Fix as new reading</Button>}
    <Button type="button" variant="destructive" disabled={busy} onClick={onDiscard}>Discard {recovery.discardLabel}</Button>
  </> : <>
    {next && <Button form={formId} type="submit" name="next" variant="outline" disabled={busy || Boolean(reason)}>Save and next tank</Button>}
    <SubmitButton form={formId} label="Save reading" busy="Saving…" submitting={busy} reason={reason} />
  </>;
}
