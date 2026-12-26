// components/mgr/views/reading-history.tsx — the fermentation reading log, folded,
// newest first: a tank's on Vessel detail, a whole batch's on the batch page. A
// voided reading stays in it, marked with its reason and with no action left.
import { Fragment } from "react";
import { E } from "@/components/mgr/e";
import type { ReadingRow } from "@/lib/mgr/vessel-detail-view";

export function ReadingHistory({ rows }: { rows: ReadingRow[] }) {
  return <details className="mt-3">
    <summary className="cursor-pointer text-sm font-medium">Reading history ({rows.length})</summary>
    <div className="mt-3">{rows.map(row => <Fragment key={row.key}>
      {row.voided
        ? E.row(row.title, <>{row.detail}<span className="block">Voided: {row.voided}</span></>, E.status("Voided"))
        : E.row(row.title, row.detail, row.action ?? row.who)}
    </Fragment>)}</div>
  </details>;
}
