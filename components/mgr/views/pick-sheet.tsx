// components/mgr/views/pick-sheet.tsx — Work → Pick sheet. Live passes
// PrintButton as printAction and its own filters (or null to hide chips). Rows and totals come from the adapter;
// Totals names each format once, then gives each beer a row that ends in its quantity, as an order's own Pick does.
import { Fragment, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { startsGroup } from "@/lib/mgr/brand-lines";
import { BrandedName } from "./branded-name";
import type { PickSheetViewModel } from "@/lib/mgr/pick-sheet-view";
import { navTitle } from "@/lib/mgr/nav";
import { WORK_CHIPS } from "@/lib/mgr/work-view";
import { WorkKindTabs } from "@/components/mgr/views/work-kind-tabs";
import { plural } from "@/lib/mgr/plural";

const DATE_CHIPS = ["Wed 9/2", "Thu 9/3", "Fri 9/4"];

export function PickSheetView({
  model,
  printAction,
  filters,
  linkRows,
  backHref,
  workHrefs,
  ordersHref,
}: {
  model: PickSheetViewModel;
  printAction?: ReactNode;
  /** Pass null to hide the chips. */
  filters?: ReactNode;
  /** Live list: a row with a next step links only its button; a row without one links to the order. */
  linkRows?: boolean;
  backHref?: string;
  workHrefs?: Record<string, string>;
  /** Orders to confirm destination for an empty sheet. */
  ordersHref?: string;
}) {
  return (
    <>
      {E.back("Work", navTitle("/pick"), printAction, backHref)}
      <WorkKindTabs chips={WORK_CHIPS} current="pick" hrefs={workHrefs} />
      {filters !== undefined ? filters : E.chips(DATE_CHIPS, 1)}
      {model.empty
        ? E.blank(model.empty, undefined, E.act("Orders to confirm", "primary", ordersHref))
        : model.groups.map((group) => (
          <section key={group.key} aria-label={group.title} className="mt-4 space-y-4 border-t pt-4 first-of-type:mt-0 first-of-type:border-t-0">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div className="flex flex-wrap items-baseline gap-2">
                {E.group(group.title)}
                {group.status && E.status(group.status, group.status === "Overdue" ? "w" : "")}
              </div>
              <span className="text-sm text-muted-foreground">{plural(group.rows.length, "order")}</span>
            </div>
            <div className="grid gap-6 lg:grid-cols-2 print:grid-cols-1">
              <div className="min-w-0">
                <h3 className="text-sm font-medium">Orders</h3>
                {group.rows.map((row) => (
                  <div key={row.key} className="print:break-inside-avoid">
                    {row.action
                      ? E.row(
                        row.title,
                        row.detail,
                        E.act(E.verb(row.action.verb, row.title), row.action.tone, linkRows ? row.action.href : undefined),
                        row.changedAfterPick ? "w" : "",
                      )
                      : E.nav(row.title, row.detail, row.changedAfterPick ? "w" : "", undefined, linkRows ? row.href : undefined)}
                    {row.changedAfterPick && (
                      <div className="flex flex-wrap items-center gap-2 pb-3 text-xs text-muted-foreground">
                        {E.status("changed after pick", "w")}Count only the added or raised lines.
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <div className="min-w-0 self-start rounded-lg bg-muted/30 p-4 print:bg-transparent print:p-0">
                <h3 className="text-sm font-medium">Ordered totals</h3>
                <p className="mb-3 mt-1 text-xs text-muted-foreground">Includes orders already picked.</p>
                {group.totals.map((t, i) => <Fragment key={t.key}>
                  {startsGroup(group.totals, i) && <h4 className="mt-2 text-sm font-medium text-muted-foreground print:break-after-avoid">{t.group}</h4>}
                  {E.row(<BrandedName name={t.name} alias={t.alias} />, "", <span className="text-sm font-medium tabular-nums">{t.qty}</span>)}
                </Fragment>)}
              </div>
            </div>
          </section>
        ))}
    </>
  );
}
