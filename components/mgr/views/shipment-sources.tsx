"use client";

import { useState } from "react";
import { E } from "@/components/mgr/e";
import { Button } from "@/components/ui/button";

export type ShipmentAllocation = { key: string; qty: string; toBinId: string };
export type ShipmentAllocations = Record<string, ShipmentAllocation[]>;
export type ShipmentSourceLine = { key: string; name: string; qty: number; options: { key: string; label: string }[] };

/** Reuse the first visible destination in page order, or the transfer's only bin. */
export function defaultShipmentDestination(allocations: ShipmentAllocations, bins: { id: string }[], lines: Pick<ShipmentSourceLine, "key" | "qty">[]): string {
  for (const line of lines) {
    if (!(line.qty > 0)) continue;
    const chosen = allocations[line.key]?.find(row => row.toBinId);
    if (chosen) return chosen.toBinId;
  }
  return bins.length === 1 ? bins[0].id : "";
}

/** Change this source, filling only destinations that nobody has chosen yet. */
export function setShipmentDestination(allocations: ShipmentAllocations, key: string, index: number, toBinId: string): ShipmentAllocations {
  return Object.fromEntries(Object.entries(allocations).map(([lineKey, rows]) => [
    lineKey,
    rows.map((row, i) => (lineKey === key && i === index) || (toBinId && !row.toBinId) ? { ...row, toBinId } : row),
  ]));
}

/** A new source starts with what the edited shipped line still needs. */
export function newShipmentSource(quantity: number, rows: ShipmentAllocation[], toBinId = ""): ShipmentAllocation {
  const remaining = quantity - rows.reduce((sum, row) => sum + Number(row.qty), 0);
  return { key: "", qty: String(Math.max(0, Number(remaining.toFixed(2)))), toBinId };
}

export function ShipmentSourcesView({ lines, allocations, onChange, destinationBins = [], disabled = false }: {
  lines: ShipmentSourceLine[]; allocations?: ShipmentAllocations;
  onChange?: (value: ShipmentAllocations) => void;
  destinationBins?: { id: string; name: string }[]; disabled?: boolean;
}) {
  const [internal, setInternal] = useState<ShipmentAllocations>(allocations ?? {});
  const current = onChange ? allocations ?? {} : internal;
  const change = (value: ShipmentAllocations) => { setInternal(value); onChange?.(value); };
  const patch = (key: string, index: number, update: Partial<ShipmentAllocation>) =>
    change({ ...current, [key]: current[key].map((row, i) => i === index ? { ...row, ...update } : row) });
  return <>
    {E.ttl("Source bin and lot")}
    {E.fld("Source quantities", "Every source sums to its shipped line")}
    {lines.filter(line => line.qty > 0).map(line => <div key={line.key} className="flex flex-col gap-2">
      {E.ttl(line.name)}
      {(current[line.key] ?? []).map((row, index) => <div key={index} className="flex flex-col gap-2">
        {E.pick("Source " + (index + 1), row.key, [{ value: "", label: "Choose bin and lot" }, ...(line.options.map(option => ({ value: option.key, label: option.label })))], { onChange: (nextValue: string) => patch(line.key, index, { key: nextValue }), required: true, "aria-label": `${line.name} source ${index + 1}` })}
        {E.edit("Source quantity", row.qty, "number", undefined, { onChange: (nextValue: string) => patch(line.key, index, { qty: nextValue }), required: true, min: "0.01", step: "0.01", "aria-label": `${line.name} source ${index + 1} quantity` })}
        {destinationBins.length > 0 && E.pick("Destination bin", row.toBinId, [{ value: "", label: "Choose destination" }, ...(destinationBins.map(bin => ({ value: bin.id, label: bin.name })))], { onChange: (nextValue: string) => change(setShipmentDestination(current, line.key, index, nextValue)), required: true, "aria-label": `${line.name} destination ${index + 1}` })}
        <Button type="button" variant="ghost" className="w-fit" onClick={() => change({ ...current, [line.key]: current[line.key].filter((_, i) => i !== index) })}>Remove source</Button>
      </div>)}
      <Button type="button" variant="outline" className="md:w-fit" disabled={disabled} onClick={() => change({ ...current, [line.key]: [...(current[line.key] ?? []), newShipmentSource(line.qty, current[line.key] ?? [], defaultShipmentDestination(current, destinationBins, lines))] })}>Add source</Button>
    </div>)}
  </>;
}
