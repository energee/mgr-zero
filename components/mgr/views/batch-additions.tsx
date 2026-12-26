// components/mgr/views/batch-additions.tsx — what went into a batch after knockout,
// newest first, on the batch page and on the page of a tank holding that batch.
// A row names its tank because beer moves between tanks. No additions, no table.
import { E } from "@/components/mgr/e";
import { formatDate } from "@/lib/date-format";
import type { BatchAddition } from "@/lib/mgr/cellar-addition-view";
import { sentenceCase } from "@/lib/mgr/labels";
import { RecordTable } from "./record-table";

export function BatchAdditions({ additions }: { additions: BatchAddition[] }) {
  if (!additions.length) return null;
  return <>
    {E.ttl("Additions")}
    <RecordTable headers={["Added on", "Tank", "Stage", "Material", "Lot", "Quantity"]} align={["l", "l", "l", "l", "l", "r"]} sortable={false}
      rows={additions.map(row => ({
        key: row.id,
        cells: [formatDate(row.added_on), row.vessel_name, sentenceCase(row.stage), row.material_name, row.lot_code ?? "Untracked", `${row.qty} ${row.unit}`],
      }))} />
  </>;
}
