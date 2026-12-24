// app/(app)/cellar/void-reading-form.tsx — Correct on one logged reading
// (void_fermentation_reading): Fix the values voids it and records the right ones
// at the same time and tank; Void only is for a reading of some other beer.
"use client";

import { CommandForm, CommandFormFooter, CommandFormMessage } from "@/components/mgr/command-form";
import { E } from "@/components/mgr/e";
import { MeasurementFields } from "@/components/mgr/views/fermentation-reading";
import { Button } from "@/components/ui/button";
import { useCommandForm, useFields } from "@/lib/commands/use-command-form";
import { correctionValues, readingCorrection } from "@/lib/mgr/fermentation-reading-view";
import type { GravityUnit } from "@/lib/mgr/gravity-unit";
import { submitReason } from "@/lib/mgr/submit-reason";
import { formatVesselReading, type VesselReading } from "@/lib/mgr/vessel-detail-view";

const MODES = ["Fix the values", "Void only"];

/** `canReadAgain` is false once the reading's tank stopped holding the beer, or when it names no tank: a void alone is then final here. */
export function VoidReadingForm({ reading, takenAt, unit, canReadAgain }: { reading: VesselReading; takenAt: string; unit: GravityUnit; canReadAgain: boolean }) {
  const { v, set, reset } = useFields({ ...correctionValues(reading, unit), reason: "", mode: MODES[0] });
  const fixing = v.mode === MODES[0];
  const correction = readingCorrection(v, reading, unit);
  const reason = (fixing ? correction.reason : null) ?? submitReason(v.reason.trim() ? [] : ["a reason"]);
  const form = useCommandForm("void_fermentation_reading", {
    build: () => ({ readingId: reading.id, reason: v.reason.trim(), ...(fixing && { replacement: correction.replacement }) }), reset,
    // One form per reading: an unanswered correction must not block the others.
    target: reading.id,
  });
  return <CommandForm open={form.open} onOpenChange={form.setOpen} title="Correct reading"
    trigger={<Button type="button" variant="ghost" size="sm" aria-label={`Correct reading of ${takenAt}`}>Correct</Button>}>
    <form onSubmit={form.submit} className="flex flex-col gap-4">
      {E.fld(takenAt, formatVesselReading(reading, unit))}
      {E.chips(MODES, MODES.indexOf(v.mode), { label: "Correction", disabled: form.submitting, onChange: index => set("mode")(MODES[index]) })}
      <fieldset disabled={form.submitting} className="flex flex-col gap-4">
        {fixing && <>
          <MeasurementFields values={v} unit={unit} errors={correction.errors} onChange={(field, value) => set(field)(value)} />
          {E.edit("Note · optional", v.note, "text", undefined, { id: "fr-note", onChange: set("note") })}
        </>}
        {E.edit("Reason", v.reason, "text", undefined, { id: "fr-reason", required: true, maxLength: 500, onChange: set("reason") })}
      </fieldset>
      {fixing ? E.polite("The new values take this reading's time and tank. The original stays in the log, marked voided.")
        : canReadAgain ? E.polite("The reading stays in the log, marked voided. No figure or reminder uses it.")
        : E.note("This reading cannot be added again. If only the values are wrong, use Fix the values.")}
      <CommandFormMessage error={form.error} />
      <CommandFormFooter>{E.submit(fixing ? "Save correction" : "Void reading", { variant: fixing ? undefined : "destructive", submitting: form.submitting, busy: "Saving…", reason })}</CommandFormFooter>
    </form>
  </CommandForm>;
}
