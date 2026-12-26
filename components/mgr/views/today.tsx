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
  noticeWaiting = false,
  quickBooks,
}: {
  model: TodayViewModel;
  footer?: ReactNode;
  emptyAction?: ReactNode;
  linkRows?: boolean;
  /** Live: the agent changes waiting for this person or recently expired, when there are any. */
  notice?: ReactNode;
  /** The notice names something still to decide, not only expired changes. */
  noticeWaiting?: boolean;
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
      {/* Something waiting to be decided would contradict the empty state. */}
      {model.empty
        ? !noticeWaiting && (
          <div className={salesLinks.length ? undefined : "flex flex-1 flex-col gap-3"}>
            {E.blank(model.empty)}
            {salesLinks.length > 0 && E.polite("Drafts and open balances are in their own lists.")}
            {emptyAction !== undefined ? emptyAction : (model.emptyVerb ? E.btn(model.emptyVerb, "g") : null)}
          </div>
        )
        // The table scrolls sideways, so as a direct flex child of the page it would shrink to nothing on a full page.
        : <div className="shrink-0"><QueueTable rows={model.rows} linkRows={linkRows} /></div>}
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
