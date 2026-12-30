"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useCommandContext } from "@/lib/brewery-provider";
import { useRouter } from "next/navigation";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { DraftNotice } from "@/components/mgr/draft-notice";
import { PickView } from "@/components/mgr/views/pick";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { draftCounts, pickCountDraftKey, readPickCounts, savePickCounts } from "@/lib/mgr/pick-counts";
import { pickDoneHref, toPickViewProps, type PickSnapshot } from "@/lib/mgr/pick-view";
import { ShortPickForm } from "./short-pick-form";

/** Counts are kept in this tab as they are typed, however the picker leaves, until the pick is saved or they choose
 *  Start over (#2785). Restored counts are announced, because a kept count looks like any other. */
export function PickForm({ snapshot }: { snapshot: PickSnapshot }) {
  const router = useRouter();
  const key = pickCountDraftKey(useCommandContext(), snapshot.order.id);
  const [qtys, setQtys] = useState(() => readPickCounts(snapshot.lines, null));
  const committed = useRef(false);
  const [saved, setSaved] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);
  const [needsCounts, setNeedsCounts] = useState<string[]>([]);
  // The line whose Short sheet is open over Pick (#1503); its count comes from the working counts.
  const [shortId, setShortId] = useState<string | null>(null);
  const shortLine = snapshot.lines.find(line => line.id === shortId);
  // The lines a saved Short changed. Until they are read again they hold the old ordered quantity, so Done picking waits.
  const [shortedLines, setShortedLines] = useState<typeof snapshot.lines | null>(null);
  const rereading = shortedLines === snapshot.lines;
  const working = useRef({ key, lines: snapshot.lines, values: qtys, restored: false });
  const { busy, error, setError, run } = useCommandAction();
  useEffect(() => {
    const restore = () => {
      try {
        const values = readPickCounts(snapshot.lines, sessionStorage.getItem(key));
        working.current = { key, lines: snapshot.lines, values, restored: true };
        setQtys(values);
        const starting = readPickCounts(snapshot.lines, null);
        setRestored(snapshot.lines.some(line => values[line.id] !== starting[line.id]));
        setDraftError(null); setNeedsCounts([]);
      } catch { setDraftError("Working counts could not be restored. Re-enter every line before saving."); setNeedsCounts(snapshot.lines.map(line => line.id)); }
    };
    if (!working.current.restored || working.current.key !== key) restore();
    else {
      // A same-page server refresh must not replace newer in-memory edits after a storage failure.
      const previous = working.current;
      const values = readPickCounts(snapshot.lines, JSON.stringify(draftCounts(previous.lines, previous.values)));
      working.current = { key, lines: snapshot.lines, values, restored: true };
      setQtys(values);
    }
    setNeedsCounts(previous => previous.filter(id => snapshot.lines.some(line => line.id === id)));
    // BFCache already preserves this component's newer observations, even if writing them failed.
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setQtys(working.current.values);
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, [key, snapshot.lines, setError]);
  function retire() {
    sessionStorage.removeItem(key);
  }
  function startOver() {
    try { retire(); }
    catch { setError("Working counts could not be discarded. Try again."); return; }
    const values = readPickCounts(snapshot.lines, null);
    working.current = { key, lines: snapshot.lines, values, restored: true };
    setQtys(values);
    setRestored(false);
    setError(null);
  }
  const model = toPickViewProps(snapshot, qtys);
  return <><form className="contents" onSubmit={event => {
    event.preventDefault();
    // model.reason withholds Done picking for a blank or out-of-range count (#433, #1484).
    if (committed.current || busy || rereading || needsCounts.length || model.reason) return;
    void run("record_pick", { orderId: snapshot.order.id, picks: snapshot.lines.map(line => ({ lineId: line.id, qty: Number(qtys[line.id]), ordered: Number(line.qty_ordered) })) }, () => {
      committed.current = true; setSaved(true);
      try { retire(); }
      catch {
        setError("Pick saved, but working counts could not be cleared. Reopen Pick to check the saved quantities.");
        return;
      }
      router.push(pickDoneHref(snapshot.order, snapshot.lines, qtys));
    }, {
      // The order may have changed while Pick was open: read it again, and a changed line restarts at its new amount.
      onFailure: ({ kind }) => { if (kind === "definitive") router.refresh(); },
    });
  }}>
    <PickView model={model} notice={restored && !saved && <DraftNotice onStartOver={startOver}>Restored your counts. Check them before you save.</DraftNotice>} quantities={qtys} onQuantity={(id, value) => {
        const next = { ...working.current.values, [id]: value };
        working.current = { key, lines: snapshot.lines, values: next, restored: true };
        setQtys(next);
        setNeedsCounts(prev => prev.filter(lineId => lineId !== id));
        try { savePickCounts(sessionStorage, key, snapshot.lines, next); setDraftError(null); }
        catch { setDraftError("Working counts could not be kept. Stay on Pick and try again."); }
      }}
      onShort={setShortId}
      onPrint={() => window.print()} submitting={busy} disabled={needsCounts.length > 0 || saved || rereading} messages={<><CommandFormMessage error={error ?? (needsCounts.length ? "Re-enter every line before saving." : draftError)} />{saved && error && <Link className="text-sm underline" href={pickDoneHref(snapshot.order, snapshot.lines, qtys)}>Continue to saved order</Link>}</>} />
  </form>
  {shortLine && <ShortPickForm key={shortLine.id} snapshot={{ order: snapshot.order, line: { ...shortLine, qty_picked: Number(qtys[shortLine.id]) }, locations: snapshot.locations }} onClose={() => setShortId(null)} onSaved={() => { setShortId(null); setShortedLines(snapshot.lines); }} onChanged={message => { setShortId(null); setError(message); }} />}
  </>;
}
