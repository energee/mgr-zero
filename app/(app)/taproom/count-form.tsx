"use client";

import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { ReactNode } from "react";
import { WeeklyCountDraftView, WeeklyCountPrintAction, WeeklyCountCorrectionView } from "@/components/mgr/views/weekly-count";
import { useRouter } from "next/navigation";
import { command } from "@/lib/commands/client";
import { useCommandContext } from "@/lib/brewery-provider";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { CommandFormMessage } from "@/components/mgr/command-form";
import type { StaffRole } from "@/lib/commands/registry";
import {
  beginCorrectionAttempt,
  beginCountAttempt,
  countDraftFromSnapshot,
  countDraftKey,
  countFailureKind,
  completeCorrectionAttempt,
  correctionStateFromReceipt,
  failCorrectionAttempt,
  failCountAttempt,
  replaceCountProjection,
  readKeptCount,
  replaceCountSnapshot,
  restoreCount,
  saveKeptCount,
  updateCorrectionQuantity,
  updateCorrectionReason,
  updateCountQuantity,
  updateCountDisposition,
  type TaproomCountSnapshot,
  type TaproomCountState,
  type TaproomCorrectionLine,
  type TaproomCorrectionState,
} from "@/lib/mgr/taproom-count-state";

export type DraftProjection = {
  prior_count: { id: string; counted_on: string; created_at: string } | null;
  starts_at: string | null;
  ends_at: string;
  as_of: string;
  reason: string | null;
  expected_bbl: number | null;
  coverage_complete: boolean;
  coverage_sources: { external_location_id: string; complete: boolean; observed_starts_at: string | null; observed_ends_at: string | null }[];
  mapped_lines: number;
  unmapped_lines: number;
  ignored_lines: number;
  excluded_bbl: number;
  unattributed_bbl: number;
  rows: { brand_id: string; brand_name: string; expected_bbl: number; excluded_bbl: number; unattributed_bbl: number; split: boolean }[];
};

export type PrintLabel = {
  worksheet_row: number;
  bin_id: string;
  bin_name: string;
  sku_id: string;
  sku_name: string;
  brand_id: string;
  brand_name: string;
  package_volume_label: string;
  lot_id: string | null;
  lot_code: string | null;
  qty: number;
};

const countError = (error: unknown) => error instanceof Error ? error.message : "Count failed";

/** Words an uncertain save as useCommandAction does: after a refused retry its error first says the original result is still unknown. */
const withActionError = <State extends TaproomCountState | TaproomCorrectionState>(state: State, error: string | null): State =>
  state.attempt.kind === "unknown" && error ? { ...state, attempt: { ...state.attempt, message: error } } : state;

export function TaproomPrintWorksheet({ breweryId, locationId, locationName, revision, initialLabels }: {
  breweryId: string;
  locationId: string;
  locationName: string;
  revision: string;
  initialLabels: PrintLabel[];
}) {
  const [labels, setLabels] = useState<PrintLabel[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  async function print() {
    setBusy(true); setError(null);
    try {
      const fresh = await command(breweryId, "get_taproom_print_labels", { locationId, revision }) as PrintLabel[];
      if (!active.current) return;
      flushSync(() => setLabels(fresh));
      const disarm = () => { if (active.current) flushSync(() => setLabels(null)); };
      window.addEventListener("afterprint", disarm, { once: true });
      try { window.print(); }
      finally {
        window.removeEventListener("afterprint", disarm);
        disarm();
      }
    } catch (cause) { if (active.current) setError(countError(cause)); }
    finally { if (active.current) setBusy(false); }
  }

  return <>
    <WeeklyCountPrintAction busy={busy} empty={initialLabels.length === 0} error={error} onPrint={print} />
    <section aria-labelledby="print-labels-heading" className="hidden print:block">
      <h1 id="print-labels-heading" className="text-xl font-semibold">Taproom stock labels · {locationName}</h1>
      {labels === null ? <p>Use Print current stock labels on this page so MGR can check current stock before printing.</p> : <>
        <p className="mb-4 text-sm">Current positive stock · worksheet rows from the captured count</p>
        {labels.length === 0 ? <p>No current positive stock to print.</p> : <ol className="grid grid-cols-2 gap-3">
          {labels.map((label) => <li key={`${label.bin_id}:${label.sku_id}:${label.lot_id ?? "untracked"}`} value={label.worksheet_row} className="break-inside-avoid rounded-lg border p-3">
            <p className="text-xs font-semibold uppercase tracking-wide">Worksheet row {label.worksheet_row}</p>
            <h2 className="text-lg font-semibold">{label.brand_name} · {label.sku_name}</h2>
            <p>{label.package_volume_label} · {label.bin_name} · {label.qty} on hand</p>
            <p className="font-medium">{label.lot_id ? `Lot ${label.lot_code}` : "Untracked"}</p>
          </li>)}
        </ol>}
      </>}
    </section>
  </>;
}

export function TaproomCountForm({ breweryId, snapshot, projection, lotLabels, roles, timeZone, print }: {
  breweryId: string;
  /** breweries.timezone, from the server page: SSR and hydration format the same times (#442). */
  timeZone: string;
  snapshot: TaproomCountSnapshot;
  projection: DraftProjection;
  lotLabels: Record<string, string>;
  roles: readonly StaffRole[];
  print?: ReactNode;
}) {
  const action = useCommandAction(`taproom-count:${snapshot.location_id}`);
  const router = useRouter();
  const [state, setState] = useState(() => countDraftFromSnapshot(snapshot, projection));
  // A page refresh can bring new stock or a new day while someone counts: move to it and keep the counts that still hold.
  // A count being sent stays frozen until its answer arrives.
  const version = `${snapshot.counted_on}:${snapshot.revision}`;
  const [shownVersion, setShownVersion] = useState(version);
  if (shownVersion !== version && !action.busy) {
    setShownVersion(version);
    setState(current => replaceCountSnapshot(current, snapshot, projection));
  }
  const draftKey = countDraftKey(useCommandContext(), snapshot.location_id);
  useEffect(() => {
    try {
      const kept = readKeptCount(sessionStorage, draftKey);
      if (kept) setState(current => restoreCount(current, kept));
    } catch { /* The worksheet opens blank and asks for every bucket, so an unreadable copy hides nothing. */ }
  }, [draftKey]);

  /** Shows one typed change and keeps it in this tab. */
  function edit(next: TaproomCountState) {
    action.setError(null);
    setState(next);
    try { saveKeptCount(sessionStorage, draftKey, next.draft); }
    catch { /* The count stays on screen and can still be recorded; only a reload would lose it. */ }
  }
  const [projectionBusy, setProjectionBusy] = useState(false);
  const [projectionError, setProjectionError] = useState<string | null>(null);

  async function refreshProjection() {
    setProjectionBusy(true); setProjectionError(null);
    try {
      const next = await command(breweryId, "get_taproom_draft_projection", { locationId: state.draft.locationId }) as DraftProjection;
      setState((current) => replaceCountProjection(current, next));
    } catch (error) { setProjectionError(countError(error)); }
    finally { setProjectionBusy(false); }
  }

  async function refreshSnapshot() {
    try {
      const next = await command(breweryId, "get_taproom_count_snapshot", { locationId: state.draft.locationId }) as TaproomCountSnapshot;
      action.setError(null);
      setState((current) => replaceCountSnapshot(current, next));
      router.refresh();
    } catch (error) { setState((current) => failCountAttempt(current, "error", countError(error))); }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (action.busy || action.pending === undefined) return;
    let started;
    try { started = beginCountAttempt(state, crypto.randomUUID()); }
    catch (error) { setState(failCountAttempt(state, "error", countError(error))); return; }
    setState(started);
    if (started.attempt.kind !== "submitting") return;
    await action.run("record_taproom_count", started.attempt.payload, data => {
      const saved = data as { id: string };
      try { sessionStorage.removeItem(draftKey); }
      catch { /* A copy left behind is never put back: the saved count is a newer starting point (restoreCount). */ }
      router.push(`/taproom?location=${state.draft.locationId}&count=${saved.id}`);
      router.refresh();
    }, {
      requestId: started.attempt.requestId, refresh: false,
      onFailure: detail => setState(current => failCountAttempt(current,
        detail.kind === "unknown" ? "unknown" : countFailureKind(detail.status ?? null, detail.message, false, detail.code), detail.message)),
    });
  }

  if (action.pending && state.attempt.kind !== "unknown" && state.attempt.kind !== "submitting") {
    return <CommandFormMessage tone="warning">An earlier count request is unresolved. Use Retry saved request before starting another count.</CommandFormMessage>;
  }
  // Moving to new stock clears the attempt, so a refusal that came with it is still said until the next change,
  // unless the move cleared counts: that notice says what to do now.
  const shown: TaproomCountState = state.attempt.kind === "idle" && !state.cleared && action.error ? { ...state, attempt: { kind: "error", message: action.error } } : withActionError(state, action.error);
  // The key redraws the view for new stock or a new day, so Hide counted cannot hide a bucket that went blank.
  return <WeeklyCountDraftView key={`${state.draft.countedOn}:${state.draft.revision}`} state={shown} roles={roles} lotLabels={lotLabels} timeZone={timeZone} print={print}
    priorHref={state.draft.priorCount ? `/taproom?location=${state.draft.locationId}&count=${state.draft.priorCount.id}` : undefined}
    projectionBusy={projectionBusy} projectionError={projectionError} onRefreshExpected={refreshProjection} onRefreshSnapshot={refreshSnapshot}
    onDisposition={(key, value) => edit(updateCountDisposition(state, key, value))}
    onQuantity={(key, value) => edit(updateCountQuantity(state, key, value))} onSubmit={submit} />;
}

export function TaproomCountCorrection({ locationId, countId, lines }: {
  locationId: string;
  countId: string;
  lines: TaproomCorrectionLine[];
}) {
  const action = useCommandAction(`taproom-count:${locationId}`);
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState(() => correctionStateFromReceipt(countId, lines));

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (action.busy || action.pending === undefined) return;
    let started;
    try { started = beginCorrectionAttempt(state, crypto.randomUUID()); }
    catch (error) { setState((current) => failCorrectionAttempt(current, "error", countError(error))); return; }
    setState(started);
    if (started.attempt.kind !== "submitting") return;
    await action.run("correct_taproom_count", started.attempt.payload, () => {
      setState(current => completeCorrectionAttempt(current));
      setOpen(false);
      router.push(`/taproom?location=${locationId}&count=${countId}`);
      router.refresh();
    }, {
      requestId: started.attempt.requestId, refresh: false,
      onFailure: detail => setState(current => failCorrectionAttempt(current, detail.kind === "unknown" ? "unknown" : "error", detail.message)),
    });
  }

  if (action.pending && state.attempt.kind !== "unknown" && state.attempt.kind !== "submitting") {
    return <CommandFormMessage tone="warning">An earlier count request is unresolved. Use Retry saved request before correcting a count.</CommandFormMessage>;
  }
  return <WeeklyCountCorrectionView state={withActionError(state, action.error)} open={open} onOpenChange={setOpen} onSubmit={submit}
    onQuantity={(id, quantity) => setState(current => updateCorrectionQuantity(current, id, quantity))}
    onReason={reason => setState(current => updateCorrectionReason(current, reason))} />;
}
