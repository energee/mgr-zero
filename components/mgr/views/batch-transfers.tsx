// components/mgr/views/batch-transfers.tsx — where a batch's beer came from and went, newest first, on the batch page:
// moves between its own tanks, splits and blends. A side that is another batch names and links it, so the barrels on
// both pages can be followed. No transfers, no table. The loss of a move is in Loss history.
import { Fragment } from "react";
import { E } from "@/components/mgr/e";
import { formatDate } from "@/lib/date-format";
import type { BatchTransfer } from "@/lib/mgr/cellar-transfer-view";
import { batchLabel } from "@/lib/mgr/doc-no";
import { bblExact } from "@/lib/volume";
import { RecordTable } from "./record-table";

export function BatchTransfers({ batchId, transfers }: { batchId: string; transfers: BatchTransfer[] }) {
  if (!transfers.length) return null;
  const tank = (key: string, side: BatchTransfer["from"]) => side.batch_id === batchId ? side.vessel_name
    : <Fragment key={key}>{side.vessel_name} · {E.link(batchLabel(side.batch_no, side.brand_name), `/batches/${side.batch_id}`)}</Fragment>;
  return <>
    {E.ttl("Transfers")}
    <RecordTable headers={["Date", "From", "To", "Barrels"]} align={["l", "l", "l", "r"]} sortable={false}
      rows={transfers.map(move => ({ key: move.id, cells: [formatDate(move.moved_on), tank("from", move.from), tank("to", move.to), bblExact(move.bbl, 3)] }))} />
  </>;
}
