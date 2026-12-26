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
  /** After a Prep save the page has the saved pulls, so the typed copy goes, unless it changed while the save was on
   *  its way. Brew day starts its ingredients and vessel from that Prep, so the ones typed there go too. */
  function prepSaved() {
    setTypedPrep(typed => typed === typedPrep ? {} : typed);
    setTypedBrewDay(typed => {
      const kept = { ...typed };
      delete kept.ingredients; delete kept.vesselId; delete kept.confirmEmpty; delete kept.ingredientsPending;
      return kept;
    });
  }
  return tab === "prep"
    ? <PrepForm {...shared} model={{ ...prep, ...typedPrep }} onChange={patch => setTypedPrep(typed => ({ ...typed, ...patch }))} onSaved={prepSaved} />
    : <RecordBrewTimelineForm {...shared} model={{ ...brewDay, ...typedBrewDay }} onChange={patch => setTypedBrewDay(typed => ({ ...typed, ...patch }))} />;
}
