// Live transfer adapter: existing authorized commands bind the shared document.
"use client";

import type { BinMoveStock } from "@/lib/commands/inventory";
import { TransferDetailView } from "@/components/mgr/views/transfer-detail";
import { useCommandAction } from "@/lib/commands/use-command-form";
import type { TransferDetailViewModel, TransferReceiveLine, TransferSourceLine } from "@/lib/mgr/transfer-detail-view";
import { stockTransferReceiptQty } from "@/lib/mgr/fulfillment-workflow";

type Line = { id: string; name: string; skuId: string | null; materialId: string | null; kegPoolId: string | null; kegSize: string | null; packageType?: string; fromBinId: string; qty: number; qtyPicked: number | null };

export function TransferActions({ model, transferId, status, lines, stock }: { model: TransferDetailViewModel; stock: BinMoveStock[]; transferId: string; status: string; lines: Line[] }) {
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
      step,
      // An empty bin still needs its zero typed, so the line can be received short.
      sources: sources.length ? sources : [{ lotId: null, name: line.name, lotCode: null, qty: 0 }],
    };
  });

  async function receive(received: TransferReceiveLine[]) {
    if (status === "submitted" && !await run("record_stock_transfer_pick", { transferId, picks: received.map(({ lineId, qty }) => ({ lineId, qty })) })) return;
    await run("receive_stock_transfer", { transferId, lines: received });
  }

  return <TransferDetailView model={{ ...model, sources: sourceLines }} actions={{
    busy,
    blocked: Boolean(pending),
    error,
    onReceive: received => void receive(received),
    onCancel: reason => run("cancel_stock_transfer", { transferId, reason }),
  }} />;
}
