// app/(app)/locations/bin-count-form.tsx — CommandForm for record_bin_count on a bin's row in Location detail:
// every beer and lot the bin holds, each with a field for the whole packages counted, or the reason it cannot be
// counted now (toBinCount).
// Counts typed but not saved are kept in the tab (bin-count-draft.ts) and come back when the sheet opens (#2747).
"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { CommandForm, CommandFormFooter, CommandFormMessage } from "@/components/mgr/command-form";
import { DraftNotice } from "@/components/mgr/draft-notice";
import { stopEnterSubmit } from "@/components/mgr/irreversible-submit";
import { E } from "@/components/mgr/e";
import { UncheckedNotice, useFreshPage } from "@/components/mgr/kept-entries";
import { useCommandQuery } from "@/components/mgr/query-provider";
import { useCommandContext } from "@/lib/brewery-provider";
import { readRecoveries } from "@/lib/commands/recovery";
import { useCommandForm } from "@/lib/commands/use-command-form";
import type { BinCountBlock, BinMoveStock } from "@/lib/commands/inventory";
import { breweryDate } from "@/lib/date-format";
import { binCountDraftKey, hasCounts, readBinCountDraft, writeBinCountDraft, type BinCountEntries } from "@/lib/mgr/bin-count-draft";
import { binCountSaved, toBinCount } from "@/lib/mgr/bin-count-view";

const RESTORED = "Restored the count you had not saved. Any beer whose stock has changed since is blank.";
const UNANSWERED = "This count was sent, but no answer came back, so it may be saved already. Settle it in Unresolved requests before you count again.";
const SETTLED = "The count you sent from this sheet has been settled since, so it was cleared here. If you discarded it, count again.";
const STOCK_CHANGED = "The stock of every beer you had counted has changed since, so the count was cleared. Count again.";
const NOT_RESTORED = "The count you had not saved could not be restored. Count again.";
const NOT_KEPT = "This count could not be kept in this tab. It is lost if you leave the page before saving.";
const BLANK: BinCountEntries = { counts: {} };

export function BinCountForm({ bin, stock, timeZone }: { bin: { id: string; name: string }; stock: BinMoveStock[]; timeZone: string }) {
  const context = useCommandContext();
  const key = binCountDraftKey(context, bin.id);
  const target = `count:${bin.id}`;
  const [entries, setEntries] = useState(BLANK);
  const [notice, setNotice] = useState<string | null>(null);
  const { counts, pickedDay } = entries;
  const today = breweryDate(timeZone);
  const day = pickedDay ?? today;
  const form = useCommandForm("record_bin_count", {
    build: () => count.input,
    // Closing by accident must not lose a long count, so only a saved one clears the fields.
    reset: () => {},
    onSuccess: saved => {
      clear();
      toast.success(binCountSaved(saved as { counted: number; adjusted: number }));
    },
    target,
  });
  // Read when the sheet opens, so the page does not ask about every bin. If it fails, every beer keeps its
  // field and the save still checks them all.
  const { data: blocks, error: blocksError, refetch: readBlocks } = useCommandQuery<BinCountBlock[]>("get_bin_count_blocks", { binId: bin.id }, form.open);
  const count = toBinCount(stock, bin.id, counts, day, blocks);
  /** Whether a count sent from this bin still has no answer. */
  const unanswered = () => readRecoveries(sessionStorage, context).some(attempt => attempt.target === target);
  /** Keeps the count in the tab and on screen. `sending` marks it as sent just before it goes. */
  function keep(next: BinCountEntries, sending = false) {
    setEntries(next);
    try {
      const sent = sending || unanswered();
      // Cleared first: a write that fails must not leave an older count to come back.
      sessionStorage.removeItem(key);
      if (hasCounts(next)) writeBinCountDraft(sessionStorage, key, { ...next, sent });
      if (notice === NOT_KEPT) setNotice(null);
    } catch { setNotice(NOT_KEPT); }
  }
  function clear() {
    setEntries(BLANK); setNotice(null);
    try { sessionStorage.removeItem(key); } catch { /* No storage, so nothing was kept. */ }
  }
  // Back can draw this page from an older copy, so a kept count waits for the stock as it is now.
  const { state, read } = useFreshPage(stock);
  const held = state === "reading" || state === "unanswered";
  /** Clears a count that was sent and has since been settled, because it may be saved. Says whether it did. */
  function clearSettled(kept: ReturnType<typeof readBinCountDraft>) {
    if (!kept?.sent || unanswered()) return false;
    clear(); setNotice(SETTLED);
    return true;
  }
  /** Opens the sheet, and has the stock read again for a count kept in the tab, unless this page still holds one. */
  function changeOpen(next: boolean) {
    form.setOpen(next);
    if (!next) return setNotice(null);
    const onPage = hasCounts(entries);
    try {
      const kept = sessionStorage.getItem(key);
      // Discard saved request leaves this page as it is, so its count can be settled while still on screen.
      if (onPage) clearSettled(readBinCountDraft(kept));
      else if (kept !== null) void read();
    } catch { setNotice(onPage ? NOT_KEPT : NOT_RESTORED); }
  }
  // Brings back the kept count over the current stock, unless it was sent and is settled.
  useEffect(() => {
    function restore() {
      try {
        const kept = readBinCountDraft(sessionStorage.getItem(key));
        if (!kept || clearSettled(kept)) return;
        // With no count left to show, the old day must not date a new one.
        const anyLeft = toBinCount(stock, bin.id, kept.counts, today).lines.some(line => line.typed !== "");
        if (!anyLeft && !kept.sent) { clear(); return setNotice(STOCK_CHANGED); }
        setEntries(anyLeft ? { counts: kept.counts, pickedDay: kept.pickedDay } : BLANK); setNotice(kept.sent ? UNANSWERED : RESTORED);
      } catch { setNotice(NOT_RESTORED); }
    }
    if (state === "fresh") restore();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);
  /** A refused count was not saved, so its sent mark comes off again. */
  async function submit(event: React.FormEvent) {
    keep(entries, true);
    await form.submit(event);
    try {
      const kept = readBinCountDraft(sessionStorage.getItem(key));
      if (kept?.sent && !unanswered()) writeBinCountDraft(sessionStorage, key, { ...kept, sent: false });
    } catch { setNotice(NOT_KEPT); }
  }
  // A refusal can mean stock moved or paperwork was opened: read both again, which blanks only the rows that changed (toBinCount).
  const router = useRouter();
  useEffect(() => { if (form.failure) { router.refresh(); void readBlocks(); } }, [form.failure, router, readBlocks]);
  return <CommandForm open={form.open} onOpenChange={changeOpen} title={`Count · ${bin.name}`}
    trigger={<Button variant="ghost" size="sm" aria-label={`Count ${bin.name}`}>Count</Button>}>
    {held && <UncheckedNotice unanswered={state === "unanswered"} onCheckAgain={() => void read()} />}
    <form inert={held} onKeyDown={stopEnterSubmit} className="flex flex-col gap-4" onSubmit={event => { if (count.reason) { event.preventDefault(); event.stopPropagation(); return; } void submit(event); }}>
      {notice && <DraftNotice onStartOver={notice === RESTORED || notice === UNANSWERED ? () => { clear(); form.setError(null); } : undefined} whileTyping={notice === NOT_KEPT}>{notice}</DraftNotice>}
      {E.edit("Counted on", day, "date", undefined, { onChange: value => keep({ ...entries, pickedDay: value }), max: today, required: true })}
      {E.info(<>Leave out beer on an order already shipped in MGR, even if it is still here.
        {day < today && " Leave a beer blank if any of it moved after you counted, even later that same day."}</>)}
      <div>{E.ttl("Beer in this bin", undefined, E.help("Count whole packages; an open case counts as one. Include beer picked for an order not yet shipped in MGR, or for a transfer whose route has not departed. A beer left blank keeps its stock.", "About counting"))}
        <CommandFormMessage error={blocksError?.message ?? null} />
        {count.lines.map(line => <div key={line.key}>
        {line.blocked ? E.row(line.name, line.detail, "", "w", undefined, <p className="text-sm">{line.blocked}</p>) : E.row(line.name, line.detail, E.edit("Counted", line.typed, "number", undefined, {
          "aria-label": `Counted · ${line.name} · ${line.detail.split(" · ")[0]}`, min: 0, step: "1", inputMode: "numeric", placeholder: "Blank",
          // The first count typed fixes the day, so a sheet left open past midnight keeps the day it was counted.
          onChange: value => keep({ counts: { ...counts, [line.key]: value }, pickedDay: day }),
        }))}
      </div>)}</div>
      <CommandFormMessage error={form.error} />
      <CommandFormFooter>{E.submit("Record count", { reason: count.reason, submitting: form.submitting, busy: "Recording…" })}</CommandFormFooter>
    </form>
  </CommandForm>;
}
