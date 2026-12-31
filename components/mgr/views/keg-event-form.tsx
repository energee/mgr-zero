// components/mgr/views/keg-event-form.tsx — Record keg event's fields and
// command dialog/sheet.
"use client";

import { useId, useState, type FormEventHandler, type ReactNode } from "react";
import { FieldDescription } from "@/components/ui/field";
import { CommandForm, CommandFormFooter, CommandFormMessage } from "@/components/mgr/command-form";
import { E } from "@/components/mgr/e";
import { KEG_EVENT_REASONS, KEG_SIZES } from "@/lib/mgr/enums";
import { REASON_EFFECT, REASON_LABEL, SIZE_LABEL } from "@/lib/mgr/keg-labels";
import { kegEventFieldErrors, kegEventReason, mayHaveKegCustomer, needsKegCustomer, type KegEventOptions, type KegEventValue } from "@/lib/mgr/keg-fleet-view";
import { useTouchedLines } from "@/lib/mgr/touched-lines";

const SIZE_OPTIONS = KEG_SIZES.map((value) => ({ value, label: SIZE_LABEL[value] }));
const REASON_OPTIONS = KEG_EVENT_REASONS.map((value) => ({ value, label: REASON_LABEL[value] }));

/** Record keg event's fields and their dependent customer/location choices. */
export function KegEventFields({ value, options, onChange, attempted = false }: {
  value: KegEventValue; options: KegEventOptions; onChange?: (next: KegEventValue) => void; attempted?: boolean;
}) {
  const set = <K extends keyof KegEventValue>(key: K) => onChange ? (next: KegEventValue[K]) => onChange({ ...value, [key]: next }) : undefined;
  const touched = useTouchedLines(!onChange);
  const qtyError = attempted || touched.shown(0) ? kegEventFieldErrors(value, options).qty : undefined;
  return (
    <>
      {E.pick("Keg pool", value.poolId, options.pools, { id: "keg-pool", onChange: set("poolId"), placeholder: "Select a pool" })}
      {E.pick("Size", value.kegSize, SIZE_OPTIONS, { id: "keg-size", onChange: set("kegSize") as ((v: string) => void) | undefined })}
      {E.pick("Reason", value.reason, REASON_OPTIONS, {
        id: "keg-reason",
        onChange: set("reason") as ((v: string) => void) | undefined,
        "aria-describedby": "keg-reason-effect",
        description: <FieldDescription id="keg-reason-effect">{REASON_EFFECT[value.reason]}</FieldDescription>,
      })}
      {E.pick(value.reason === "shipped" ? "Shipped from" : value.reason === "returned" ? "Returned to" : "Location", value.locationId, options.locations,
        { id: "keg-location", onChange: set("locationId"), placeholder: "Select a location" })}
      {E.pick("Bin", value.binId, options.bins, { id: "keg-bin", onChange: set("binId"), disabled: !value.locationId, placeholder: "Select a bin" })}
      {mayHaveKegCustomer(value.reason) && E.pick(needsKegCustomer(value.reason) ? "Customer" : "Customer · optional", value.customerId, options.customers,
        { id: "keg-customer", onChange: set("customerId"), placeholder: "Select a customer" })}
      {E.edit("Kegs", value.qty, "number", undefined, { id: "keg-qty", min: 1, step: 1, onChange: set("qty"), onBlur: () => touched.touch(0), error: qtyError, required: true, help: "Shell counts only; no beer stock or credit changes. Beer coming back in a keg is Return shipment. Use Found afterward for a previously Lost shell missing from the bin count." })}
      {E.edit("Note", value.note, "text", undefined, { id: "keg-note", onChange: set("note") })}
    </>
  );
}

/** The shared dialog/sheet, body, error slot, and action row for every Record
 *  keg event. The error and the submit ride in CommandForm's pinned footer, so
 *  both stay on screen while the long form scrolls (#1037); the submit says why
 *  it is withheld (kegEventReason). */
export function KegEventPresentation({ open, onOpenChange, trigger, value, options, onChange, onSubmit, error, submitting }: {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger?: ReactNode;
  value: KegEventValue;
  options: KegEventOptions;
  onChange?: (next: KegEventValue) => void;
  onSubmit: FormEventHandler<HTMLFormElement>;
  error?: string | null;
  submitting?: boolean;
}) {
  const formId = useId();
  const [attempted, setAttempted] = useState(false);
  const reason = kegEventReason(value, options);
  return (
    <CommandForm open={open} onOpenChange={(next) => { setAttempted(false); onOpenChange?.(next); }} title="Record keg event" trigger={trigger}
      footer={<>
        <CommandFormMessage error={error} />
        <CommandFormFooter>
          {E.submit("Record keg event", { form: formId, reason, submitting, busy: "Recording…" })}
        </CommandFormFooter>
      </>}>
      <form id={formId} onInvalidCapture={() => setAttempted(true)} onSubmit={(event) => {
        setAttempted(true);
        if (reason) { event.preventDefault(); event.stopPropagation(); }
        else onSubmit(event);
      }} className="flex flex-col gap-4">
        <KegEventFields value={value} options={options} onChange={onChange} attempted={attempted} />
      </form>
    </CommandForm>
  );
}
