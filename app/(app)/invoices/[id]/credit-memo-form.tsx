"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { stopEnterSubmit } from "@/components/mgr/irreversible-submit";
import { ReturnCreditView, ReturnSourcesView } from "@/components/mgr/views/return-credit";
import { RETURN_REASONS, returnCreditReason, returnQuantities, toReturnCreditViewProps, type ReturnDeposit } from "@/lib/mgr/return-credit-view";
import { transferSourceQty } from "@/lib/mgr/transfer-detail-view";
import { useCommandAction } from "@/lib/commands/use-command-form";
import type { ReturnSource } from "@/lib/commands/orders";

/** A creditable invoice line: beer (`sku`, returns as stock from its shipped
 *  sources) or a keg deposit (`keg_deposit`, refunded in whole kegs, no stock). */
export type ReturnLine = { id: string; label: string; qty: number } & ({ kind: "sku"; skuId: string; isKeg?: boolean; deposit?: ReturnDeposit; qtyRefused?: number } | { kind: "keg_deposit"; skuId: null });

/** The return_shipment lines for every quantity above zero. A line's only
 *  shipped source takes the whole quantity, and several take what was typed.
 *  Blank and zero sources are left out. A negative or unreadable one stays in,
 *  so returnCreditReason adds up the same numbers the person sees. */
export function buildReturnLines(lines: ReturnLine[], qtys: Record<string, string>, sources: ReturnSource[], sourceQtys: Record<string, string>, binId: string, shipmentId: string | null) {
  return lines.filter(l => Number(qtys[l.id] ?? 0) > 0).map(l => {
    const qty = Number(qtys[l.id]);
    const shipped = sources.filter(s => s.sku_id === l.skuId);
    return {
      invoiceLineId: l.id,
      qty,
      ...(shipmentId === null || l.kind === "keg_deposit" ? {} : {
        sources: shipped.map(s => ({ movementId: s.id, binId, qty: Number(transferSourceQty(sourceQtys[s.id], shipped.length, qty)) }))
          .filter(s => s.qty !== 0),
      }),
    };
  });
}

export function CreditMemoForm({ invoiceId, invoiceNo, shipmentId, refusedDeliveryId, refusedHref, lines, locations, sources, bins }: {
  invoiceId: string; invoiceNo: number | null; shipmentId: string | null; refusedDeliveryId?: string; refusedHref?: string;
  lines: (ReturnLine & { qtyReturnable: number; unitPriceCents: number; oneWayFeeCents?: number })[];
  locations: { id: string; name: string }[]; sources: ReturnSource[];
  bins: { id: string; name: string; location_id: string }[];
}) {
  const router = useRouter();
  const [sourceQtys, setSourceQtys] = useState<Record<string, string>>({});
  const [binId, setBinId] = useState("");
  const [typed, setQtys] = useState<Record<string, string>>({});
  const { quantities: qtys, warning } = returnQuantities(lines, typed);
  const [locationId, setLocationId] = useState("");
  const [reason, setReason] = useState<"damaged" | "wrong_item" | "unsold" | "">("");
  const [returnEmptyKegs, setReturnEmptyKegs] = useState(false);
  const { busy, succeeded, error, run } = useCommandAction();
  const saving = busy || succeeded !== null;
  const beerLines = lines.filter(line => line.kind === "sku");
  const returningBeer = beerLines.some(line => Number(qtys[line.id]) > 0);
  const model = toReturnCreditViewProps({
    invoice: { invoice_no: invoiceNo }, refusedDeliveryId, refusedHref, locations, returnLocationId: locationId, reason, backHref: `/invoices/${invoiceId}`,
    lines: lines.map(line => ({ id: line.id, qty_shipped: line.qty, qty_returnable: line.qtyReturnable, qty_refused: line.kind === "sku" ? line.qtyRefused : undefined, qty_returning: Number(qtys[line.id] ?? 0), unit_price_cents: line.unitPriceCents, skus: { name: line.label }, kind: line.kind, isKeg: line.kind === "sku" && line.isKeg, one_way_fee_cents: refusedDeliveryId ? line.oneWayFeeCents : undefined })),
  });
  const checkInEmpty = returnEmptyKegs && !returningBeer;
  const returning = buildReturnLines(lines, qtys, sources, sourceQtys, binId, shipmentId);
  const blockedReason = returnCreditReason({ lines: model.lines, quantities: qtys, returning, reason, locationId, returnEmptyKegs: checkInEmpty, binMissing: (shipmentId !== null || checkInEmpty) && !binId });
  return <form className="contents" onKeyDown={stopEnterSubmit} onSubmit={event => {
    event.preventDefault();
    if (saving || blockedReason) return;
    void run("return_shipment", { invoiceId, refusedDeliveryId, locationId: locationId || undefined, reason: returningBeer ? reason : undefined, returnEmptyKegs: checkInEmpty, binId: checkInEmpty ? binId : undefined, lines: returning },
      () => router.push(`/invoices/${invoiceId}`));
  }}>
    <ReturnCreditView model={model} warning={warning} quantities={qtys} onQuantity={(id, value) => setQtys(prev => ({ ...prev, [id]: value }))}
      onReason={index => setReason(RETURN_REASONS[index]?.id ?? "")}
      onReturnTo={id => { setLocationId(id); setBinId(""); }}
      returnEmptyKegs={checkInEmpty} onReturnEmptyKegs={setReturnEmptyKegs}
      bins={shipmentId === null && !checkInEmpty ? undefined : bins.filter(bin => bin.location_id === locationId)} binId={binId} onBin={setBinId}
      sources={<ReturnSourcesView groups={beerLines.filter(line => Number(qtys[line.id]) > 0).map(line => ({
        key: line.id, name: line.label, sources: sources.filter(source => source.sku_id === line.skuId).map(source => ({
          id: source.id, label: `${source.lots?.code ?? "Untracked / legacy stock"} · shipped from ${source.bins?.name ?? "—"}`, shipped: -Number(source.qty),
        })),
      }))} quantities={sourceQtys} onQuantity={(id, value) => setSourceQtys(prev => ({ ...prev, [id]: value }))} />}
      submitting={saving} blockedReason={blockedReason} messages={<CommandFormMessage error={error} />} />
  </form>;
}
