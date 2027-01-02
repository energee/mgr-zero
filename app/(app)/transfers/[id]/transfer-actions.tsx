// Live transfer adapter: existing authorized commands bind the shared document.
"use client";

import type { BinMoveStock } from "@/lib/commands/inventory";
import { useRouter } from "next/navigation";
import { TransferDetailView } from "@/components/mgr/views/transfer-detail";
import { useCommandAction } from "@/lib/commands/use-command-form";
import type { TransferDetailViewModel, TransferReceiveLine, TransferSourceLine } from "@/lib/mgr/transfer-detail-view";
import { stockTransferReceiptQty } from "@/lib/mgr/fulfillment-workflow";

type Line = { id: string; name: string; skuId: string | null; materialId: string | null; kegPoolId: string | null; kegSize: string | null; packageType?: string; fromBinId: string; qty: number; qtyPicked: number | null };

/** `onRoute`: this transfer is a route stop, open or finished. It can be one only once. */
export function TransferActions({ model, transferId, status, onRoute, lines, stock }: { model: TransferDetailViewModel; stock: BinMoveStock[]; transferId: string; status: string; onRoute: boolean; lines: Line[] }) {
  const router = useRouter();
  const { busy, pending, error, run } = useCommandAction(`stock-transfer:${transferId}`);
  const sourceLines: TransferSourceLine[] = lines.map(line => {
    const stockId = line.skuId ?? line.materialId ?? line.kegPoolId;
    const sources = stock.filter(source => source.bin_id === line.fromBinId && source.stock_id === stockId && source.keg_size === line.kegSize)
      .map(source => ({ lotId: source.lot_id, name: source.name, lotCode: source.lot_code, qty: source.qty }));
    let step = 1; // Kegs move whole, full or empty.
    if (line.skuId && line.packageType !== "keg") step = 0.01;
    if (line.materialId) step = 0.0001;
    return {
      id: line.id,
      qty: stockTransferReceiptQty(line.qty, line.qtyPicked),
      requested: line.qty,
      step,
      // An empty bin still needs its zero typed, so the line can be received short.
      sources: sources.length ? sources : [{ lotId: null, name: line.name, lotCode: null, qty: 0 }],
    };
  });

  // The pick may be recorded again until the transfer leaves on a route.
  const pickFixed = status === "in_transit";

  /** Records what was entered as the pick. False when it was refused. */
  async function pick(entered: TransferReceiveLine[]) {
    return run("record_stock_transfer_pick", { transferId, picks: entered.map(({ lineId, qty }) => ({ lineId, qty })) });
  }
  async function receive(received: TransferReceiveLine[]) {
    if (status !== "submitted" || await pick(received)) await run("receive_stock_transfer", { transferId, lines: received });
  }
  // Only a picked transfer can be a route stop.
  async function addToRoute(entered: TransferReceiveLine[]) {
    if (pickFixed || await pick(entered)) router.push(`/routes/new?add=${transferId}`);
  }

  return <TransferDetailView model={{ ...model, sources: sourceLines }} actions={{
    busy,
    blocked: Boolean(pending),
    error,
    pickFixed,
    onReceive: received => void receive(received),
    onAddToRoute: onRoute ? undefined : entered => void addToRoute(entered),
    onCancel: reason => run("cancel_stock_transfer", { transferId, reason }),
  }} />;
}
