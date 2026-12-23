// Bind the shared brew-day views to record_brew_day / correct_brew_record:
// RecordBrewTimelineForm for a planned batch's Brew day tab (./prep-form.tsx
// is its Prep tab), RecordBrewDayForm for a recorded or cancelled one
// (history, Correct turn, Add brew turn, and the open occupancy's cellar verbs).
"use client";
import { useState, type ReactNode } from "react";
import { BrewDayView } from "@/components/mgr/views/brew-day";
import { BrewTimelineView } from "@/components/mgr/views/brew-timeline";
import { brewRecordPayload, type BrewDayViewModel } from "@/lib/mgr/brew-day-view";
import { timelineRecordPayload, type BrewTimelineViewModel } from "@/lib/mgr/brew-prep-view";
import { useCommandAction } from "@/lib/commands/use-command-form";

export function RecordBrewDayForm({ batchId, model, actions }: { batchId: string; model: BrewDayViewModel; actions?: ReactNode }) {
  const [values, setValues] = useState(model);
  const { busy, error, run } = useCommandAction();
  // A cellar save refreshes the tank and histories. Only an open turn editor needs local values.
  const view = values.recorded ? model : { ...values, completion: model.completion };
  return <BrewDayView model={view} busy={busy} error={error} actions={actions}
    onChange={patch => setValues(current => ({ ...current, ...patch }))}
    onRecord={() => { void run(...brewRecordPayload(values, batchId)); }}
  />;
}

export function RecordBrewTimelineForm({ batchId, model, planActions, brand, tabHrefs }: { batchId: string; model: BrewTimelineViewModel; planActions?: ReactNode; brand?: ReactNode; tabHrefs: Record<string, string> }) {
  const [values, setValues] = useState(model);
  const { busy, error, run } = useCommandAction();
  // The Planned line comes from the page, which a save refreshes, not from held state: Reschedule changes it while the readings stay typed.
  return <BrewTimelineView model={{ ...values, planned: model.planned }} busy={busy} error={error} planActions={planActions} brand={brand} tabHrefs={tabHrefs}
    onChange={patch => setValues(current => ({ ...current, ...patch }))}
    onRecord={() => { void run(...timelineRecordPayload(values, batchId)); }}
  />;
}
