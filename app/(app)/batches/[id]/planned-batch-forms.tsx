// app/(app)/batches/[id]/planned-batch-forms.tsx — a planned batch's Prep and
// Brew day tabs. The page draws this one component for both, so a tab switch
// keeps it mounted, and it holds what was typed on each. Only typed fields are
// held: everything else follows the page, which a save or a reschedule refreshes.
"use client";
import { useState, type ReactNode } from "react";
import type { BrewPrepViewModel, BrewTimelineViewModel } from "@/lib/mgr/brew-prep-view";
import { PrepForm } from "./prep-form";
import { RecordBrewTimelineForm } from "./record-brew-day-form";

export function PlannedBatchForms({ tab, prep, brewDay, ...shared }: {
  tab: "prep" | "brew-day"; prep: BrewPrepViewModel; brewDay: BrewTimelineViewModel;
  batchId: string; planActions?: ReactNode; brand?: ReactNode; tabHrefs: { Prep: string; "Brew day": string };
}) {
  const [typedPrep, setTypedPrep] = useState<Partial<BrewPrepViewModel>>({});
  const [typedBrewDay, setTypedBrewDay] = useState<Partial<BrewTimelineViewModel>>({});
  /** Brew day starts its ingredients and vessel from the saved Prep, so saving Prep drops the ones typed there. */
  function prepSaved() {
    const kept = { ...typedBrewDay };
    delete kept.ingredients; delete kept.vesselId; delete kept.confirmEmpty;
    setTypedBrewDay(kept);
  }
  return tab === "prep"
    ? <PrepForm {...shared} model={{ ...prep, ...typedPrep }} onChange={patch => setTypedPrep(typed => ({ ...typed, ...patch }))} onSaved={prepSaved} />
    : <RecordBrewTimelineForm {...shared} model={{ ...brewDay, ...typedBrewDay }} onChange={patch => setTypedBrewDay(typed => ({ ...typed, ...patch }))} />;
}
