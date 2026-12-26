// Bind the shared brew-day views to record_brew_day / correct_brew_record:
// RecordBrewTimelineForm for a planned batch's Brew day tab (./prep-form.tsx
// is its Prep tab, and ./planned-batch-forms.tsx holds what is typed on both),
// RecordBrewDayForm for a recorded or cancelled one (history, Correct turn, Add
// brew turn, and the open occupancy's cellar verbs).
"use client";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { E } from "@/components/mgr/e";
import { BrewDayView } from "@/components/mgr/views/brew-day";
import { BrewTimelineView } from "@/components/mgr/views/brew-timeline";
import { brewRecordPayload, type BrewDayViewModel } from "@/lib/mgr/brew-day-view";
import { timelineRecordPayload, type BrewTimelineViewModel } from "@/lib/mgr/brew-prep-view";
import { useCommandAction } from "@/lib/commands/use-command-form";

export function RecordBrewDayForm({ batchId, model, actions }: { batchId: string; model: BrewDayViewModel; actions?: ReactNode }) {
  const [values, setValues] = useState(model);
  const { busy, blocked, pending, succeeded, error, setError, run } = useCommandAction(batchId);
  const disabled = busy || blocked || succeeded !== null;
  // A cellar save refreshes the tank and histories. Only an open turn editor needs local values.
  const view = values.recorded ? model : { ...values, completion: model.completion };
  return <>
    {pending && E.info("A brew record request may have completed. Use Retry saved request, or check the record before discarding it. Ingredient mode and amounts cannot change until its outcome is known.")}
    <BrewDayView model={view} busy={disabled} error={error} actions={actions}
      onChange={patch => setValues(current => ({ ...current, ...patch }))}
      onRecord={() => { if (!disabled) void run(...brewRecordPayload(values, batchId)); }}
    />
    {!view.recorded && model.recorded && <Button type="button" variant="outline" disabled={disabled} onClick={() => { setValues(model); setError(null); }}>{view.correctionRecordId ? "Cancel correction" : "Cancel brew turn"}</Button>}
  </>;
}

export function RecordBrewTimelineForm({ batchId, model, onChange, planActions, brand, tabHrefs }: { batchId: string; model: BrewTimelineViewModel; onChange: (patch: Partial<BrewTimelineViewModel>) => void; planActions?: ReactNode; brand?: ReactNode; tabHrefs: Record<string, string> }) {
  const { busy, blocked, pending, succeeded, error, run } = useCommandAction(batchId);
  const disabled = busy || blocked || succeeded !== null;
  return <>
    {pending && E.info("A brew record request may have completed. Use Retry saved request, or check the record before discarding it. Ingredient mode and amounts cannot change until its outcome is known.")}
    <BrewTimelineView model={model} busy={busy} disabled={disabled} error={error} planActions={planActions} brand={brand} tabHrefs={tabHrefs}
      onChange={onChange}
      onRecord={() => { if (!disabled) void run(...timelineRecordPayload(model, batchId)); }}
    />
  </>;
}
