"use client";

import { useId } from "react";
import type { ReactElement } from "react";
import { E } from "@/components/mgr/e";
import { Button } from "@/components/ui/button";
import { CommandFormFooter, CommandFormMessage } from "@/components/mgr/command-form";
import { noSkus } from "@/components/mgr/views/new-transfer";
import { useTouchedLines } from "@/lib/mgr/touched-lines";
import { replenishmentQuantityError } from "@/lib/replenishment-form";

export const QUANTITY_KINDS = {
  par: {
    title: "Set taproom par",
    command: "set_taproom_par",
    qtyLabel: "Par quantity",
    qtyKey: "parQty",
    help: "The stock to keep at this taproom, to two decimal places. Zero removes the target.",
    note: undefined,
  },
  standing: {
    title: "Set standing allocation",
    command: "set_standing_allocation",
    qtyLabel: "Reserved quantity",
    qtyKey: "qty",
    help: "To two decimal places. Zero releases it.",
    note: "Holds stock for this taproom without an order, so there is less to promise elsewhere.",
  },
} as const;

export type ReplenishmentQuantityViewProps = {
  kind: keyof typeof QUANTITY_KINDS;
  /** The taproom the par or allocation is for. */
  location: string;
  skus: { id: string; name: string; active: boolean }[];
  skuId: string;
  qty: string;
  onSku?: (id: string) => void;
  onQuantity?: (qty: string) => void;
  catalogHref?: string;
  submitted?: boolean;
  submitting?: boolean;
};

/** Both quantity sheets use the same field and correction. */
export function ReplenishmentQuantityView({ kind, location, skus, skuId, qty, onSku, onQuantity, catalogHref, submitted = false, submitting = false }: ReplenishmentQuantityViewProps): ReactElement {
  const id = useId();
  const touched = useTouchedLines(!onQuantity || submitted);
  const spec = QUANTITY_KINDS[kind];
  const switchedOff = kind === "standing" && skus.some(sku => sku.id === skuId && !sku.active);
  return <fieldset disabled={submitting} className="flex flex-col gap-4">
    {E.fld("Taproom", location)}
    {E.pick("SKU", skuId, skus.map(sku => ({
      value: sku.id, label: sku.active ? sku.name : `${sku.name} · Switched off`,
    })), { id: `${id}-sku`, placeholder: "Select SKU", onChange: onSku, empty: kind === "par" ? { ...noSkus(catalogHref), text: "No active SKUs yet." } : noSkus(catalogHref) })}
    {switchedOff && E.info("This hold reserves existing stock. It does not make this package available for new sales or replenishment.")}
    {E.edit(spec.qtyLabel, qty, "number", undefined, { id: `${id}-qty`, min: 0, step: "any", onChange: onQuantity, required: true, error: touched.shown(0) ? replenishmentQuantityError(qty) : undefined, onBlur: () => touched.touch(0), help: spec.help, note: spec.note })}
  </fieldset>;
}

export function ReleaseAllocationView({ sku, qty, submitting = false, error }: { sku: string; qty: number; submitting?: boolean; error?: string | null }) {
  return <>
    <p>Release {qty} units of {sku} to other orders? No stock moves.</p>
    <CommandFormMessage error={error} />
    <CommandFormFooter><Button type="submit" variant="destructive" disabled={submitting}>{submitting ? "Releasing…" : "Release allocation"}</Button></CommandFormFooter>
  </>;
}
