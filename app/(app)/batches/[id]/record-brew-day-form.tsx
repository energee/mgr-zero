// Bind the shared brew-day views to record_brew_day / correct_brew_record:
// RecordBrewTimelineForm for a planned batch's Brew day tab (./prep-form.tsx
// is its Prep tab, and ./planned-batch-forms.tsx holds what is typed on both),
// RecordBrewDayForm for a recorded or cancelled one (history, Correct turn, Add
// brew turn, and the open occupancy's cellar verbs).
"use client";
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { DraftNotice } from "@/components/mgr/draft-notice";
import { E } from "@/components/mgr/e";
import { BrewDayView } from "@/components/mgr/views/brew-day";
import { BrewTimelineView } from "@/components/mgr/views/brew-timeline";
import { useCommandContext } from "@/lib/brewery-provider";
import { brewDayDraftKey } from "@/lib/mgr/brew-day-draft";
import { brewRecordPayload, type BrewDayVessel, type BrewDayViewModel } from "@/lib/mgr/brew-day-view";
import { timelineRecordPayload, type BrewTimelineViewModel } from "@/lib/mgr/brew-prep-view";
import { useCommandAction } from "@/lib/commands/use-command-form";

export function RecordBrewDayForm({ batchId, model, actions }: { batchId: string; model: BrewDayViewModel; actions?: ReactNode }) {
  const [values, setValues] = useState(model);
  const { busy, blocked, pending, succeeded, error, setError, run } = useCommandAction(batchId);
  const disabled = busy || blocked || succeeded !== null;
  const draftKey = brewDayDraftKey(useCommandContext(), batchId);
  // Retry saved request or another device can record the brew without the Brew day tab hearing of it, so the entries
  // that tab kept are dropped here too.
  useEffect(() => {
    try { sessionStorage.removeItem(draftKey); }
    catch { /* Without storage nothing was kept, and useCommandAction already shows that it cannot be read. */ }
  }, [draftKey]);
  // A cellar save refreshes the tank and histories. Only an open turn editor needs local values.
  const view = values.recorded ? model : { ...values, completion: model.completion };
  return <>
    {pending && E.info("A brew record request may have completed. Use Retry saved request, or check the record before discarding it. Ingredient mode and amounts cannot change until its outcome is known.")}
    <BrewDayView model={view} busy={busy} disabled={disabled} error={error} actions={actions}
      onChange={patch => setValues(current => ({ ...current, ...patch }))}
      onRecord={() => { if (!disabled) void run(...brewRecordPayload(values, batchId)); }}
    />
    {!view.recorded && model.recorded && <Button type="button" variant="outline" disabled={disabled} onClick={() => { setValues(model); setError(null); }}>{view.correctionRecordId ? "Cancel correction" : "Cancel brew turn"}</Button>}
  </>;
}

/** `notice` says what became of the entries kept in this tab, with Start over when `onStartOver` is given; onRecorded
 *  runs once the brew is recorded. PlannedBatchForms owns all three. */
export function RecordBrewTimelineForm({ batchId, model, onChange, notice, onStartOver, onRecorded, planActions, brand, tabHrefs }: { batchId: string; model: BrewTimelineViewModel; onChange: (patch: Partial<BrewTimelineViewModel>) => void; notice?: string | null; onStartOver?: () => void; onRecorded?: () => void; planActions?: ReactNode; brand?: ReactNode; tabHrefs: Record<string, string> }) {
  const { busy, blocked, pending, succeeded, error, setError, run } = useCommandAction(batchId);
  // The vessels this page listed while a request was unanswered. Once that request is retried or discarded, the page
  // still shows the batch as planned until a refresh or reload brings a new list. The form stays locked until then:
  // the brew may be recorded, and MGR would take a second one as another turn.
  const [unansweredOn, setUnansweredOn] = useState<BrewDayVessel[]>();
  if (pending && unansweredOn !== model.vessels) setUnansweredOn(model.vessels);
  const disabled = busy || blocked || succeeded !== null || unansweredOn === model.vessels;
  return <>
    {pending && E.info("A brew record request may have completed. Use Retry saved request, or check the record before discarding it. Ingredient mode and amounts cannot change until its outcome is known.")}
    {notice && !disabled && <DraftNotice onStartOver={onStartOver && (() => { onStartOver(); setError(null); })}>{notice}</DraftNotice>}
    <BrewTimelineView model={model} busy={busy} disabled={disabled} error={error} planActions={planActions} brand={brand} tabHrefs={tabHrefs}
      onChange={onChange}
      onRecord={() => { if (!disabled) void run(...timelineRecordPayload(model, batchId), onRecorded); }}
    />
  </>;
}
