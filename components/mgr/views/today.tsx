// components/mgr/views/today.tsx — Today and persona landings. Live maps
// get_today / taproomTodayRows onto rows with linkRows.
// The role's quick actions (model.actions) sit under the header, above the rows,
// which are the shared queue table (queue-table.tsx) in get_today's order.
import type { ReactNode } from "react";
import { E } from "@/components/mgr/e";
import type { TodayViewModel } from "@/lib/mgr/today-view";
import { QueueTable } from "./queue-table";

export function TodayView({
  model,
  footer,
  emptyAction,
  linkRows,
  notice,
  quickBooks,
}: {
  model: TodayViewModel;
  footer?: ReactNode;
  emptyAction?: ReactNode;
  linkRows?: boolean;
  /** Live: the agent changes waiting for this person, when there are any. */
  notice?: ReactNode;
  /** Live: invoices waiting for QuickBooks, or that it needs reconnecting. Not a queue task, so the empty state stays. */
  quickBooks?: ReactNode;
}) {
  const actions = model.actions ?? [];
  const salesLinks = model.salesLinks ?? [];
  return (
    <>
      {E.hd("Today")}
      {notice}
      {quickBooks}
      {/* A lone action spans the phone column, as E.btn does; two or more share a grid. */}
      {actions.length === 1 && E.btn(actions[0].label, "g", actions[0].href)}
      {actions.length > 1 && E.btns(actions.map((a) => [a.label, "g", a.href]))}
      {salesLinks.length > 0 && E.ttl("Your queue")}
      {/* A notice is something waiting, so the empty state would contradict it. */}
      {model.empty
        ? !notice && (
          <div className={salesLinks.length ? undefined : "flex flex-1 flex-col gap-3"}>
            {E.blank(model.empty)}
            {salesLinks.length > 0 && E.polite("Drafts and open balances are in their own lists.")}
            {emptyAction !== undefined ? emptyAction : (model.emptyVerb ? E.btn(model.emptyVerb, "g") : null)}
          </div>
        )
        : <QueueTable rows={model.rows} linkRows={linkRows} />}
      {salesLinks.length > 0 && (
        <>
          {E.ttl("Sales")}
          {salesLinks.map((link) => <div key={link.href}>{E.nav(link.title, link.detail, "", undefined, link.href)}</div>)}
        </>
      )}
      {footer}
    </>
  );
}
