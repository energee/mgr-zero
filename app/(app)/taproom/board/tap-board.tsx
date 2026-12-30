"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { command, type CommandFailureDetail } from "@/lib/commands/client";
import { useCommandAction } from "@/lib/commands/use-command-form";
import {
  beginTapBoardAttempt,
  beginTapBoardRefresh,
  completeTapBoardAttempt,
  createTapBoardRefreshGuard,
  editTapBoardSheet,
  failTapBoardAttempt,
  missingKegNotice,
  openTapBoardSheet,
  pollErrorAfterTapBoardSave,
  replaceTapBoardSnapshot,
  setTapBoardError,
  submitAndRefreshTapBoard,
  tapBoardCommand,
  tapBoardSkus,
  TAP_BOARD_POLL_MS,
  type SavedTap,
  type TapBoardSnapshot,
  type TapBoardState,
  type TapHistory,
  type TapInterval,
  type TapSheetFields,
  type TapSku,
  type TapSkuSource,
} from "@/lib/mgr/tap-board-state";

import { TapBoardView, type TapBoardNavigation } from "@/components/mgr/views/tap-board";

/** `timeZone` is breweries.timezone, passed from the server page so SSR and hydration print the same times (#442). */
export function TapBoard({ breweryId, locationId, initial, skus, timeZone, navigation }: { breweryId: string; locationId: string; initial: TapBoardSnapshot; skus: TapSku[]; timeZone: string; navigation: TapBoardNavigation }) {
  const action = useCommandAction(`tap-board:${locationId}`);
  const [state, setState] = useState<TapBoardState>({ snapshot: initial, sheet: null });
  const [pollError, setPollError] = useState<string | null>(null);
  const refreshGuard = useRef(createTapBoardRefreshGuard());

  const load = useCallback(async () => {
    const [open, history, catalog, stock] = await Promise.all([
      command(breweryId, "list_open_taps", { locationId }) as Promise<TapInterval[]>,
      command(breweryId, "list_tap_history", { locationId }) as Promise<TapHistory[]>,
      command(breweryId, "list_skus", { packageType: "keg" }) as Promise<TapSkuSource[]>,
      command(breweryId, "get_beer_overview", { taproomLocationId: locationId }) as Promise<{ taproomStock: { skuId: string; qty: number }[] }>,
    ]);
    return { open, history, skus: tapBoardSkus(catalog, stock.taproomStock, open) };
  }, [breweryId, locationId]);
  const loadLatest = useCallback(() => refreshGuard.current.run(load), [load]);

  const refresh = useCallback(async () => {
    try {
      const snapshot = await loadLatest();
      if (!snapshot) return;
      setState((current) => replaceTapBoardSnapshot(current, snapshot));
      setPollError(null);
    } catch {
      setState(current => ({ ...current, refreshing: false }));
      setPollError("Automatic refresh failed. Reload when the connection returns.");
    }
  }, [loadLatest]);

  useEffect(() => {
    const timer = window.setInterval(refresh, TAP_BOARD_POLL_MS);
    const visible = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", visible);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", visible); };
  }, [refresh]);

  function open(kind: "tap" | "kick" | "swap", interval: TapInterval | null) {
    if (action.blocked || action.busy) {
      setPollError(action.pending === undefined ? "Checking saved tap requests." : "An earlier tap request is unresolved. Use Retry saved request before changing the tap board.");
      return;
    }
    setState(openTapBoardSheet(state.snapshot, kind, interval, locationId));
  }

  function edit(fields: Partial<TapSheetFields>) {
    setState((current) => editTapBoardSheet(current, fields));
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (action.busy || action.pending === undefined) return;
    const retrying = state.sheet?.attempt.kind === "unknown";
    let started: TapBoardState;
    try { started = beginTapBoardAttempt(state, crypto.randomUUID()); }
    catch (error) { setState((current) => setTapBoardError(current, error instanceof Error ? error.message : "Tap action failed")); return; }
    setState(started);
    const submitted = started.sheet;
    if (!submitted || submitted.attempt.kind !== "submitting") return;
    const attempt = submitted.attempt;
    let writeFailure: CommandFailureDetail | undefined;
    const result = await submitAndRefreshTapBoard(
      async () => {
        // Weekly count sends staff here to kick empty kegs. The refresh after a save makes the browser's
        // Back load that page again, instead of showing the stock it had before the kick.
        const saved = await action.run(tapBoardCommand(submitted), attempt.payload, data => {
          const notice = missingKegNotice(submitted, data as SavedTap);
          if (notice) toast.warning(notice, { duration: Infinity, closeButton: true });
        }, { requestId: attempt.requestId, onFailure: detail => { writeFailure = detail; } });
        if (!saved) throw new Error(writeFailure?.message ?? "Tap action failed");
      },
      loadLatest,
      () => setState(current => beginTapBoardRefresh(current)),
    );
    if (result.kind === "write_failed") {
      const error = result.error;
      const status = writeFailure?.status ?? null;
      const code = writeFailure?.code;
      let message = error instanceof Error ? error.message : "Tap action failed";
      let snapshot: TapBoardSnapshot | null = null;
      if (status === 409 && submitted.interval) {
        message = writeFailure?.message ?? "This keg was already closed. Reload the board before acting.";
        try { snapshot = await loadLatest(); }
        catch { /* keep the safe conflict copy returned by the close command */ }
      }
      setState(current => {
        const latest = snapshot ? replaceTapBoardSnapshot(current, snapshot) : current;
        // The sheet's Already swapped row then says who closed this keg and when.
        const closed = status === 409 && latest.snapshot.history.some(row => row.id === submitted.interval?.id);
        return failTapBoardAttempt(latest, writeFailure?.kind === "definitive" ? status : null, closed ? "Your change was not saved." : message, retrying, code);
      });
      return;
    }
    setState((current) => completeTapBoardAttempt(current, result.snapshot, result.refreshError));
    setPollError((current) => pollErrorAfterTapBoardSave(current, result));
  }

  return <TapBoardView state={state} skus={state.snapshot.skus ?? skus} timeZone={timeZone} navigation={navigation} pollError={pollError}
    onOpen={open} onClose={() => setState(current => ({ ...current, sheet: null }))} onEdit={edit} onSubmit={submit} onReload={refresh} />;
}
