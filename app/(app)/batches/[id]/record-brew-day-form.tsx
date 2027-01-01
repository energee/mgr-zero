// Bind the shared brew-day views to record_brew_day / correct_brew_record:
// RecordBrewTimelineForm for a planned batch's Brew day tab (./prep-form.tsx
// is its Prep tab, and ./planned-batch-forms.tsx holds what is typed on both),
// RecordBrewDayForm for a recorded or cancelled one (history, Correct turn, Add
// brew turn, and the open occupancy's cellar verbs).
"use client";
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { DraftNotice } from "@/components/mgr/draft-notice";
import { useKeptChecked } from "@/components/mgr/kept-entries";
import { E } from "@/components/mgr/e";
import { BrewDayView } from "@/components/mgr/views/brew-day";
import { BrewTimelineView } from "@/components/mgr/views/brew-timeline";
import { useCommandContext } from "@/lib/brewery-provider";
import { brewDayDraftKey, brewTurnDraftKey, changesPage, readBrewTurnDraft, writeBrewTurnDraft, type BrewTurn } from "@/lib/mgr/brew-day-draft";
import { brewRecordPayload, type BrewDayVessel, type BrewDayViewModel } from "@/lib/mgr/brew-day-view";
import { timelineRecordPayload, type BrewTimelineViewModel } from "@/lib/mgr/brew-prep-view";
import { useCommandAction } from "@/lib/commands/use-command-form";

const UNANSWERED = "A brew record request may have completed. Use Retry saved request, or check the record before discarding it. Ingredient mode and amounts cannot change until its outcome is known.";
const RESTORED = "Restored what you had entered. Check it before you record.";
const NEW_PLAN = "The plan or recipe changed since you entered this, so the ingredient lines come from the new plan. Everything else you entered is kept. Check it before you record.";
const BATCH_CHANGED = "This batch changed since you entered this turn, so what you had entered was dropped. If you had sent it, it may already be recorded below.";
const NOT_RESTORED = "What you had entered could not be restored. Enter it again.";
export const NOT_KEPT = "What you enter could not be kept in this tab. It is lost if you leave the page before recording.";

/** The batch's record request, which both forms send. `disabled` holds from sending it until the page shows its result. */
function useBrewRecord(batchId: string, vessels: BrewDayVessel[]) {
  const { busy, blocked, pending, succeeded, error, setError, run } = useCommandAction(batchId);
  // The vessels this page listed while a request was unanswered. Once that request is retried or discarded, the page
  // still shows the batch without the brew until a refresh or reload brings a new list. The form stays locked until
  // then: the brew may be recorded, and MGR would take a second one as another turn.
  const [unansweredOn, setUnansweredOn] = useState<BrewDayVessel[]>();
  if (pending && unansweredOn !== vessels) setUnansweredOn(vessels);
  return { busy, pending, error, setError, run, disabled: busy || blocked || succeeded !== null || unansweredOn === vessels };
}

/** What is changed on an open turn or correction is kept in this tab (lib/mgr/brew-day-draft.ts) until it is recorded
 *  or cancelled. */
export function RecordBrewDayForm({ batchId, model, actions }: { batchId: string; model: BrewDayViewModel; actions?: ReactNode }) {
  const { busy, disabled, pending, error, setError, run } = useBrewRecord(batchId, model.vessels);
  /** Null while the page shows the recorded history. */
  const [turn, setTurn] = useState<BrewTurn | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const context = useCommandContext();
  const draftKey = brewDayDraftKey(context, batchId), turnKey = brewTurnDraftKey(context, batchId);
  // Retry saved request or another device can record the brew without the Brew day tab hearing of it, so the entries
  // that tab kept are dropped here too.
  useEffect(() => {
    try { sessionStorage.removeItem(draftKey); }
    catch { /* Without storage nothing was kept, and useCommandAction already shows that it cannot be read. */ }
  }, [draftKey]);
  const checked = useKeptChecked();
  // The page as it loaded: a kept turn is checked against it once, and a later refresh leaves an open turn alone.
  const [loaded] = useState(model);
  // The server drew this page without the tab's storage, so a kept turn opens after it loads.
  useEffect(() => {
    function restore() {
      try {
        const kept = readBrewTurnDraft(sessionStorage.getItem(turnKey), loaded);
        if (kept === "changed") {
          sessionStorage.removeItem(turnKey);
          setNotice(BATCH_CHANGED);
        } else if (kept) {
          setTurn({ opened: kept.opened, entries: kept.entries });
          setNotice(kept.newPlan ? NEW_PLAN : RESTORED);
        }
      } catch { setNotice(NOT_RESTORED); }
    }
    if (checked) restore();
  }, [turnKey, loaded, checked]);
  function change(patch: Partial<BrewDayViewModel>) {
    // The history's Add brew turn and Correct turn send the whole form; every later patch is an entry on it.
    const next = turn ? { ...turn, entries: { ...turn.entries, ...patch } } : { opened: { ...model, ...patch }, entries: {} };
    setTurn(next);
    try {
      // Cleared first: a write that fails must not leave older entries to come back.
      sessionStorage.removeItem(turnKey);
      if (changesPage(next.opened, next.entries)) writeBrewTurnDraft(sessionStorage, turnKey, next);
      setNotice(turn && notice !== NOT_KEPT ? notice : null);
    } catch { setNotice(NOT_KEPT); }
  }
  /** Leaves `next` on screen with nothing kept: an empty turn, or null for the history. */
  function clear(next: BrewTurn | null) {
    setTurn(next); setNotice(null); setError(null);
    sessionStorage.removeItem(turnKey);
  }
  const values = turn && { ...turn.opened, ...turn.entries };
  // A cellar save refreshes the tank and histories. Only an open turn editor needs local values.
  const view = values ? { ...values, completion: model.completion } : model;
  const restored = turn && (notice === RESTORED || notice === NEW_PLAN);
  return <>
    {pending && E.info(UNANSWERED)}
    {notice && <div hidden={disabled}><DraftNotice onStartOver={restored ? () => clear({ ...turn, entries: {} }) : undefined} whileTyping={notice === NOT_KEPT}>{notice}</DraftNotice></div>}
    <BrewDayView model={view} busy={busy} disabled={disabled} error={error} actions={actions}
      onChange={change}
      onRecord={() => { if (!disabled) void run(...brewRecordPayload(view, batchId), () => sessionStorage.removeItem(turnKey)); }}
    />
    {turn && <Button type="button" variant="outline" disabled={disabled} onClick={() => clear(null)}>{view.correctionRecordId ? "Cancel correction" : "Cancel brew turn"}</Button>}
  </>;
}

/** `notice` says what became of the entries kept in this tab, with Start over when `onStartOver` is given; onRecorded
 *  runs once the brew is recorded. PlannedBatchForms owns all three. */
export function RecordBrewTimelineForm({ batchId, model, onChange, notice, onStartOver, onRecorded, planActions, brand, tabHrefs }: { batchId: string; model: BrewTimelineViewModel; onChange: (patch: Partial<BrewTimelineViewModel>) => void; notice?: string | null; onStartOver?: () => void; onRecorded?: () => void; planActions?: ReactNode; brand?: ReactNode; tabHrefs: Record<string, string> }) {
  const { busy, disabled, pending, error, setError, run } = useBrewRecord(batchId, model.vessels);
  return <>
    {pending && E.info(UNANSWERED)}
    {notice && <div hidden={disabled}><DraftNotice onStartOver={onStartOver && (() => { onStartOver(); setError(null); })} whileTyping={notice === NOT_KEPT}>{notice}</DraftNotice></div>}
    <BrewTimelineView model={model} busy={busy} disabled={disabled} error={error} planActions={planActions} brand={brand} tabHrefs={tabHrefs}
      onChange={onChange}
      onRecord={() => { if (!disabled) void run(...timelineRecordPayload(model, batchId), onRecorded); }}
    />
  </>;
}
