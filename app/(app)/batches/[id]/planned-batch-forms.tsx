// app/(app)/batches/[id]/planned-batch-forms.tsx — a planned batch's Prep and
// Brew day tabs. The page draws this one component for both, so a tab switch
// keeps it mounted, and it holds what was typed on each. Only typed fields are
// held: everything else follows the page, which a save or a reschedule refreshes.
// Brew day's are also kept in this browser tab (lib/mgr/brew-day-draft.ts) until
// the brew is recorded, so they outlive a reload or a look at another page.
"use client";
import { useEffect, useState, type ReactNode } from "react";
import { useKeptChecked } from "@/components/mgr/kept-entries";
import { useCommandContext } from "@/lib/brewery-provider";
import { brewDayDraftKey, changesPage, ingredientBasis, readBrewDayDraft, type BrewDayDraft } from "@/lib/mgr/brew-day-draft";
import type { BrewPrepViewModel, BrewTimelineViewModel } from "@/lib/mgr/brew-prep-view";
import { PrepForm } from "./prep-form";
import { NOT_KEPT, RecordBrewTimelineForm } from "./record-brew-day-form";

const RESTORED = "Restored what you had entered. Check it before you record.";
const NEW_LINES = "The plan, recipe or Prep changed since you entered this, so the ingredient lines come from the new plan. Everything else you entered is kept.";
const CHANGED = `${NEW_LINES} Check it before you record.`;
const PREP_CHANGED = `${NEW_LINES} Check the lines before you pull.`;
const NOT_RESTORED = "What you had entered could not be restored. Enter it again.";

export function PlannedBatchForms({ tab, prep, brewDay, ...shared }: {
  tab: "prep" | "brew-day"; prep: BrewPrepViewModel; brewDay: BrewTimelineViewModel;
  batchId: string; planActions?: ReactNode; brand?: ReactNode; tabHrefs: { Prep: string; "Brew day": string };
}) {
  const key = brewDayDraftKey(useCommandContext(), shared.batchId);
  const basis = ingredientBasis(brewDay.ingredients);
  const prepBasis = ingredientBasis(prep.ingredients);
  /** `basis` is the ingredientBasis the entries were typed against; `replaced` says a new plan took the place of typed lines. */
  const [typedPrep, setTypedPrep] = useState<{ entries: Partial<BrewPrepViewModel>; basis?: string; replaced?: boolean }>({ entries: {} });
  const checked = useKeptChecked();
  /** Null until something is entered on Brew day or restored to it. */
  const [draft, setDraft] = useState<BrewDayDraft | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Adjusted during render (React's "derive state from props" pattern): lines entered against another plan never show.
  // Each tab checks only its own entries, and only while it is open, so its notice is seen.
  if (tab === "brew-day" && draft?.basis !== undefined && draft.basis !== basis) {
    const entries = { ...draft.entries };
    delete entries.ingredients; delete entries.confirmEmpty;
    setDraft({ entries, basis });
    setNotice(CHANGED);
  }
  if (tab === "prep" && typedPrep.basis !== undefined && typedPrep.basis !== prepBasis) {
    const { ingredients, ...entries } = typedPrep.entries;
    setTypedPrep({ entries, basis: prepBasis, replaced: typedPrep.replaced || ingredients !== undefined });
  }
  // The server drew this page without the tab's storage, so the kept entries come in after it loads.
  useEffect(() => {
    function restore() {
      try {
        const kept = readBrewDayDraft(sessionStorage.getItem(key));
        if (kept) { setDraft(kept); setNotice(RESTORED); }
      } catch { setNotice(NOT_RESTORED); }
    }
    if (checked) restore();
  }, [key, checked]);
  // Written from the state, not from the change that made it, so an edit made while a Prep save is out is never overwritten.
  useEffect(() => {
    function keep(current: BrewDayDraft) {
      try {
        // Cleared first: a write that fails must not leave older entries to come back.
        sessionStorage.removeItem(key);
        if (changesPage(brewDay, current.entries)) sessionStorage.setItem(key, JSON.stringify(current));
        setNotice(shown => shown === NOT_KEPT ? null : shown);
      } catch { setNotice(NOT_KEPT); }
    }
    if (draft) keep(draft);
  }, [key, draft, brewDay]);
  /** After a Prep save the page has the saved pulls, so the typed copy goes, unless it changed while the save was on
   *  its way. Brew day starts its ingredients and vessel from that Prep, so the ones typed there go too. */
  function prepSaved() {
    setTypedPrep(typed => typed === typedPrep ? { entries: {} } : typed);
    setDraft(current => {
      if (!current) return null;
      const entries = { ...current.entries };
      delete entries.ingredients; delete entries.vesselId; delete entries.confirmEmpty; delete entries.ingredientsPending;
      // No basis: the page is about to bring this Prep, which is not a change to warn about.
      return { entries };
    });
  }
  function startOver() {
    setDraft({ entries: {} });
    setNotice(null);
  }
  return tab === "prep"
    ? <PrepForm {...shared} model={{ ...prep, ...typedPrep.entries }} notice={typedPrep.replaced ? PREP_CHANGED : null}
        onChange={patch => setTypedPrep(typed => ({ ...typed, entries: { ...typed.entries, ...patch }, basis: prepBasis }))} onSaved={prepSaved} />
    : <RecordBrewTimelineForm {...shared} model={{ ...brewDay, ...draft?.entries }} onChange={patch => setDraft(current => {
        const entries = { ...current?.entries, ...patch };
        if (entries.startingGravity?.text.trim() === "") delete entries.startingGravity;
        return { entries, basis };
      })}
        notice={notice} onStartOver={notice === RESTORED || notice === CHANGED ? startOver : undefined} onRecorded={() => sessionStorage.removeItem(key)} />;
}
