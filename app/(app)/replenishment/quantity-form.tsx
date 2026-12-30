// app/(app)/replenishment/quantity-form.tsx — Set taproom par and Set standing
// allocation (one sheet, two commands), plus Release allocation. The sheet
// always opens: with no SKUs its picker says where to add one (noSkus; only
// Admin and Sales open it, the create_sku roles, so the Catalog link always
// shows), and the save names what it still needs (replenishmentQuantityReason).
"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { E } from "@/components/mgr/e";
import { QUANTITY_KINDS, ReleaseAllocationView, ReplenishmentQuantityView } from "@/components/mgr/views/replenishment-quantity";
import { CommandForm, CommandFormFooter, CommandFormMessage } from "@/components/mgr/command-form";
import { useCommandForm } from "@/lib/commands/use-command-form";
import { replenishmentQuantityReason } from "@/lib/replenishment-form";
import { AtpWarnings, atpWarnings, type AtpWarning } from "@/app/(app)/orders/[id]/atp-warnings";

type Sku = { id: string; name: string; active: boolean };


export function QuantityForm({ locationId, locationName, skus, kind, values }: {
  locationId: string;
  locationName: string;
  skus: Sku[];
  kind: keyof typeof QUANTITY_KINDS;
  values: Record<string, number>;
}) {
  const router = useRouter();
  const spec = QUANTITY_KINDS[kind];
  // A switched-off SKU keeps its par, but Replenishment does not send it, so the sheet would show 0 and saving would remove the par (#2878).
  const offered = kind === "par" ? skus.filter(sku => sku.active) : skus;
  // No SKU is preselected: the first alphabetical one invited a par on the wrong SKU.
  const [skuId, setSkuId] = useState("");
  const [qty, setQty] = useState("");
  const [warnings, setWarnings] = useState<AtpWarning[]>([]);
  const [submitted, setSubmitted] = useState(false);
  const build = () => ({ locationId, skuId, [spec.qtyKey]: Number(qty) });
  const form = useCommandForm(spec.command, {
    build,
    reset: () => { setSkuId(""); setQty(""); setWarnings([]); setSubmitted(false); },
  });
  // A save that leaves ATP negative keeps the sheet open to show the warning
  // (#1088). The page remounts this form when its values change, so a save's
  // refresh waits until the sheet closes. Warnings only show after a save, so
  // closing over them refreshes; dismissing the unsaved form does not.
  function close(saved: boolean) {
    form.setOpen(false);
    if (saved) router.refresh();
  }
  return <CommandForm open={form.open} onOpenChange={open => open ? form.setOpen(true) : close(warnings.length > 0)} title={spec.title}
    trigger={<Button variant="ghost">{spec.title}</Button>}>
    {warnings.length > 0 ? <div className="flex flex-col gap-4">
      <AtpWarnings warnings={warnings} skuNames={new Map(skus.map(sku => [sku.id, sku.name]))} saved="Allocation saved." />
      <CommandFormFooter><Button type="button" onClick={() => close(true)}>Done</Button></CommandFormFooter>
    </div> : <form noValidate onSubmit={event => {
      event.preventDefault();
      event.stopPropagation();
      setSubmitted(true);
      if (form.submitting || replenishmentQuantityReason(skuId, qty)) return;
      void form.run(spec.command, build(), data => {
        const next = atpWarnings(data);
        if (next.length > 0) setWarnings(next);
        else close(true);
      }, { refresh: false });
    }} className="flex flex-col gap-4">
      <ReplenishmentQuantityView kind={kind} location={locationName} skus={offered} skuId={skuId} qty={qty} catalogHref="/catalog" submitted={submitted} submitting={form.submitting}
        onSku={next => { setSkuId(next); setQty(String(values[next] ?? 0)); }} onQuantity={setQty} />
      <CommandFormMessage error={form.error} />
      <CommandFormFooter>{E.submit(spec.title, { submitting: form.submitting, reason: replenishmentQuantityReason(skuId, qty) })}</CommandFormFooter>
    </form>}
  </CommandForm>;
}

export function ReleaseAllocationForm({ allocationId, sku, qty }: { allocationId: string; sku: string; qty: number }) {
  const form = useCommandForm("release_allocation", { build: () => ({ allocationId }), reset: () => {}, target: allocationId });
  return <CommandForm open={form.open} onOpenChange={form.setOpen} title="Release standing allocation"
    trigger={<Button variant="destructive" size="sm" aria-label={`Release ${sku} allocation`}>Release</Button>}>
    <form onSubmit={form.submit} className="flex flex-col gap-4">
      <ReleaseAllocationView sku={sku} qty={qty} submitting={form.submitting} error={form.error} />
    </form>
  </CommandForm>;
}
