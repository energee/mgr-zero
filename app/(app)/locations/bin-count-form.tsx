// app/(app)/locations/bin-count-form.tsx — CommandForm for record_bin_count on a bin's row in Location detail:
// every beer and lot the bin holds, each with a field for the whole packages counted, or the reason it cannot be
// counted now (toBinCount).
"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { CommandForm, CommandFormFooter, CommandFormMessage } from "@/components/mgr/command-form";
import { stopEnterSubmit } from "@/components/mgr/irreversible-submit";
import { E } from "@/components/mgr/e";
import { useCommandQuery } from "@/components/mgr/query-provider";
import { useCommandForm } from "@/lib/commands/use-command-form";
import type { BinCountBlock, BinMoveStock } from "@/lib/commands/inventory";
import { breweryDate } from "@/lib/date-format";
import { binCountSaved, toBinCount } from "@/lib/mgr/bin-count-view";

export function BinCountForm({ bin, stock, timeZone }: { bin: { id: string; name: string }; stock: BinMoveStock[]; timeZone: string }) {
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [pickedDay, setPickedDay] = useState<string>();
  const today = breweryDate(timeZone);
  const day = pickedDay ?? today;
  const form = useCommandForm("record_bin_count", {
    build: () => count.input,
    // Closing by accident must not lose a long count, so only a saved one clears the fields.
    reset: () => {},
    onSuccess: saved => {
      setCounts({}); setPickedDay(undefined);
      toast.success(binCountSaved(saved as { counted: number; adjusted: number }));
    },
    target: `count:${bin.id}`,
  });
  // Read when the sheet opens, so the page does not ask about every bin. If it fails, every beer keeps its
  // field and the save still checks them all.
  const { data: blocks, error: blocksError, refetch: readBlocks } = useCommandQuery<BinCountBlock[]>("get_bin_count_blocks", { binId: bin.id }, form.open);
  const count = toBinCount(stock, bin.id, counts, day, blocks);
  // A refusal can mean stock moved or paperwork was opened: read both again, which blanks only the rows that changed (toBinCount).
  const router = useRouter();
  useEffect(() => { if (form.failure) { router.refresh(); void readBlocks(); } }, [form.failure, router, readBlocks]);
  return <CommandForm open={form.open} onOpenChange={form.setOpen} title={`Count · ${bin.name}`}
    trigger={<Button variant="ghost" size="sm" aria-label={`Count ${bin.name}`}>Count</Button>}>
    <form className="flex flex-col gap-4" onKeyDown={stopEnterSubmit} onSubmit={event => { if (count.reason) { event.preventDefault(); event.stopPropagation(); return; } void form.submit(event); }}>
      {E.edit("Counted on", day, "date", undefined, { onChange: setPickedDay, max: today, required: true })}
      {E.info(<>Leave out beer on an order already shipped in MGR, even if it is still here.
        {day < today && " Leave a beer blank if any of it moved after you counted, even later that same day."}</>)}
      <div>{E.ttl("Beer in this bin", undefined, E.help("Count whole packages; an open case counts as one. Include beer picked for an order not yet shipped in MGR, or for a transfer whose route has not departed. A beer left blank keeps its stock.", "About counting"))}
        <CommandFormMessage error={blocksError?.message ?? null} />
        {count.lines.map(line => <div key={line.key}>
        {line.blocked ? E.row(line.name, line.detail, "", "w", undefined, <p className="text-sm">{line.blocked}</p>) : E.row(line.name, line.detail, E.edit("Counted", line.typed, "number", undefined, {
          "aria-label": `Counted · ${line.name} · ${line.detail.split(" · ")[0]}`, min: 0, step: "1", inputMode: "numeric", placeholder: "Blank",
          // The first count typed fixes the day, so a sheet left open past midnight keeps the day it was counted.
          onChange: value => { setCounts(current => ({ ...current, [line.key]: value })); setPickedDay(day); },
        }))}
      </div>)}</div>
      <CommandFormMessage error={form.error} />
      <CommandFormFooter>{E.submit("Record count", { reason: count.reason, submitting: form.submitting, busy: "Recording…" })}</CommandFormFooter>
    </form>
  </CommandForm>;
}
