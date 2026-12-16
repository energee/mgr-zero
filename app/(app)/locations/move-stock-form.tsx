// app/(app)/locations/move-stock-form.tsx — CommandForm for move_stock_bin on
// Location detail's Bins section, drawing the shared MoveStockFields. The view-model decides
// whether a move is possible (toLocationBinsViewProps' moveUnavailable, or the
// empty state when nothing is stored) and the view shows that instead.
"use client";

import { binStockKey, selectedBinStock } from "@/lib/movement-form";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { CommandForm, CommandFormFooter, CommandFormMessage } from "@/components/mgr/command-form";
import { MoveStockFields } from "@/components/mgr/views/location-bins";
import { useCommandForm } from "@/lib/commands/use-command-form";
import type { BinMoveStock } from "@/lib/commands/inventory";
import { binStockIdentity, type MoveStockValue } from "@/lib/mgr/location-bins-view";

const EMPTY: MoveStockValue = { source: "", toBinId: "", qty: "", note: "" };

export function MoveStockForm({ bins, stock }: { bins: { id: string; name: string }[]; stock: BinMoveStock[] }) {
  const [value, setValue] = useState(EMPTY);
  const selected = selectedBinStock(stock, value.source);
  const amount = Number(value.qty);
  // The database refuses a move larger than the source bin holds (#451); the
  // form stops it first with the same bound.
  const valid = selected && value.toBinId && value.toBinId !== selected.bin_id && amount > 0 && Number.isFinite(amount) && amount <= Number(selected.qty) && (selected.kind !== "keg" || Number.isInteger(amount));
  const binNames = new Map(bins.map(b => [b.id, b.name]));
  const binName = (id: string) => binNames.get(id) ?? "Unknown bin";
  const form = useCommandForm("move_stock_bin", {
    build: () => ({
      skuId: selected?.kind === "sku" ? selected.stock_id : undefined,
      skuLotId: selected?.kind === "sku" ? selected.lot_id ?? undefined : undefined,
      materialId: selected?.kind === "material" ? selected.stock_id : undefined,
      materialLotId: selected?.kind === "material" ? selected.lot_id ?? undefined : undefined,
      kegPoolId: selected?.kind === "keg" ? selected.stock_id : undefined,
      kegSize: selected?.keg_size ?? undefined,
      qty: amount, fromBinId: selected?.bin_id, toBinId: value.toBinId, note: value.note || undefined,
    }),
    reset: () => setValue(EMPTY),
    // The bin rows behind the sheet count kinds of stock, not quantities, so a move into a bin that already
    // holds the stock changes nothing there. This runs before reset, with the values submitted; `selected`
    // is set whenever the form can submit.
    onSuccess: () => toast.success(`Moved ${amount} ${selected?.unit} of ${selected?.name} to ${binName(value.toBinId)}`),
  });
  return <CommandForm open={form.open} onOpenChange={form.setOpen} title="Move stock" trigger={<Button>Move stock</Button>}>
    <form className="flex flex-col gap-4" onSubmit={e => { if (!valid) { e.preventDefault(); return; } void form.submit(e); }}>
      <MoveStockFields value={value} onChange={setValue} options={{
        stock: stock.map(s => ({ value: binStockKey(s), label: `${s.name} · ${binName(s.bin_id)} · ${binStockIdentity(s)} · ${s.qty} ${s.unit}` })),
        destinations: bins.filter(b => b.id !== selected?.bin_id).map(b => ({ value: b.id, label: b.name })),
        unit: selected?.unit, wholeUnits: selected?.kind === "keg", max: selected ? Number(selected.qty) : undefined,
      }} />
      {valid && <p className="text-sm text-muted-foreground" aria-live="polite">Move {amount} {selected.unit} from {binName(selected.bin_id)} to {binName(value.toBinId)}. The selected lot stays with the stock; location totals stay unchanged.</p>}
      <CommandFormMessage error={form.error} />
      <CommandFormFooter><Button type="submit" disabled={!valid || form.submitting}>{form.submitting ? "Moving…" : "Move stock"}</Button></CommandFormFooter>
    </form>
  </CommandForm>;
}
