// components/mgr/views/finished-goods.tsx — Finished goods register, drawn by
// the shared RecordTable. SKUs sit under a heading per brand, so the rows keep
// that order and do not sort. The SKU name is each row's one link (SKU detail); a
// negative Available adds a Shortfall link under the figure. For a user who may
// record a movement, each active SKU's row ends with Record movement on the
// desk, the same deep link as SKU detail's header button (#1507); a phone
// reaches it through SKU detail. The header holds
// the page actions: live slots MovementForm as createAction beside Add SKU in
// Catalog (#1113) and Record taproom count (#1518). The shared view also draws
// the movement ledger under a heading per day, with its Type filter and
// numbered pager when the page supplies them.
import Link from "next/link";
import { Fragment, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { ScopePick } from "@/components/mgr/scope-pick";
import { rowLinkPrefetch } from "@/lib/mgr/row-link-prefetch";
import { RECORD_LINK, RecordTable } from "@/components/mgr/views/record-table";
import { HistoryNavigation, type HistoryNavigationProps } from "@/components/mgr/views/history-navigation";
import type { FinishedGoodsMovements, FinishedGoodsRowView, FinishedGoodsViewModel } from "@/lib/mgr/finished-goods-view";

/** The Available figure. Negative stock is red and also says Shortfall in
 *  words, so color is never the only signal; that word links to replenishment. */
function Available({ row, shortfallHref }: { row: FinishedGoodsRowView; shortfallHref: string }) {
  if (!row.short) return row.atp;
  return (
    <span className="inline-flex flex-col items-end text-destructive">
      {row.atp}
      <Link href={shortfallHref} data-to="Pars and allocation" className={RECORD_LINK}>Shortfall</Link>
    </span>
  );
}

export function FinishedGoodsView({
  model,
  createAction,
  addSkuHref,
  countHref,
  movements,
  pagination,
  linkRows,
}: {
  model: FinishedGoodsViewModel;
  /** Live: Record movement, or null for a user who may not record one; null
   *  also drops each row's Record movement. The inventory leaves it out and
   *  draws the header's and the rows' Record movement inert. */
  createAction?: ReactNode;
  /** Where Add SKU in Catalog goes; null hides it for a user who may not
   *  create a SKU. The inventory leaves it out and the button stays inert. */
  addSkuHref?: string | null;
  /** Where the header's Record taproom count goes (Weekly count records
   *  taproom stock only); null hides it when denied. The inventory leaves it
   *  out and the button stays inert. */
  countHref?: string | null;
  /** Already-authorized history rows, never a second drawing. */
  movements: FinishedGoodsMovements;
  /** The live page's movement pages; the inventory fixture leaves it out. */
  pagination?: HistoryNavigationProps;
  /** Live: the name and Shortfall go to their pages. Inventory leaves the name
   *  an inert tap and Shortfall "#". Each names its screen in data-to, because
   *  tests/mgr-screens.test.ts requires it of every link whose text is not a
   *  screen name. */
  linkRows?: boolean;
}) {
  const to = (href: string) => (linkRows ? href : "#");
  const record = createAction !== undefined ? createAction : E.btn("Record movement");
  const filtered = movements.type && movements.type.value !== "all" ? movements.type.options.find((option) => option.value === movements.type?.value)?.label : undefined;
  // A reader who may do none of them gets a bare title, not an empty action row.
  // On a phone the buttons share lines instead of taking one each.
  const actions = record || countHref !== null || addSkuHref !== null
    ? <div className="flex flex-wrap gap-2 max-md:[&>*]:w-auto max-md:[&>*]:flex-1">{record}{countHref !== null && E.btn("Record taproom count", "g", countHref)}{addSkuHref !== null && E.btn("Add SKU in Catalog", "g", addSkuHref)}</div>
    : undefined;
  return (
    <>
      {E.back("Beer", "Finished goods", actions, model.backHref)}
      {model.valueLine !== undefined ? E.fld("Inventory value", model.valueLine) : null}
      {model.empty ? E.blank(model.empty) : <RecordTable
        // Brand headings fix the order.
        sortable={false}
        // The action column needs no visible header: its button names the verb.
        // The phone list leaves the column out; SKU detail has the same button.
        headers={["SKU", "On hand", "Allocated", "Available", ...(record ? [<span key="action" className="sr-only max-md:hidden">Record movement</span>] : [])]}
        align={["l", "r", "r", "r", "l"]}
        rows={model.rows.map((row) => ({
          key: row.key,
          heading: row.group && <><span className="font-medium text-foreground">{row.group.brand}</span>{row.group.onHand && ` · ${row.group.onHand} on hand`}</>,
          cells: [
            // The brand heading is a table row a screen reader does not tie to this link.
            <Fragment key="name">{row.brand && <span className="sr-only">{row.brand} · </span>}{row.name}</Fragment>, row.onHand,
            // A zero is quiet, so a real allocation stands out.
            row.allocated === "0" ? <span key="allocated" className="text-muted-foreground">0</span> : row.allocated,
            <Available key="available" row={row} shortfallHref={to(row.shortfallHref)} />,
            // Rows offer Record movement whenever the header does.
            ...(record ? [row.movementHref && <span key="action" className="max-md:hidden">{E.act("Record movement", "primary", linkRows ? row.movementHref : undefined)}</span>] : []),
          ],
          href: linkRows ? row.href : undefined,
          to: "SKU detail",
        }))}
      />}
      {E.ttl("Movements")}
      {movements.type && (movements.rows.length > 0 || movements.type.value !== "all") && <div className="md:max-w-xs"><ScopePick label="Type" value={movements.type.value} options={movements.type.options} /></div>}
      {movements.rows.length === 0 ? E.blank(filtered ? `No ${filtered.toLowerCase()} movements recorded` : "No movements recorded yet") : movements.rows.map((row, i) => {
        // A plain link, not E.act: the row itself opens nothing, so it must not look like a tap target.
        const when = <>{row.time}{row.ref && " · "}{row.ref?.href ? <Link href={row.ref.href} prefetch={rowLinkPrefetch(row.ref.href)} className={RECORD_LINK}>{row.ref.label}</Link> : row.ref?.label}</>;
        return (
          <Fragment key={row.key}>
            {row.day !== movements.rows[i - 1]?.day && <p className="bg-muted/50 px-2 py-1.5 text-xs text-muted-foreground">{row.day}</p>}
            {/* A note is never cut off, so the row's two-line clamp is lifted. The
                time sits beside the row on the desk and under its facts on a phone. */}
            <div className="[&_[data-slot=item-description]]:line-clamp-none">{E.row(
              row.title,
              <>{row.detail}<span className="mt-1 block text-xs md:hidden">{when}</span></>,
              <span className="text-sm text-muted-foreground max-md:hidden">{when}</span>,
              row.outbound ? "w" : "ok",
            )}</div>
          </Fragment>
        );
      })}
      {pagination && <HistoryNavigation {...pagination} />}
    </>
  );
}
