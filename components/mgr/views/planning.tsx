// components/mgr/views/planning.tsx — Planning: material shortages grouped by
// the vendor they resolve to (#1516). Each vendor group ends with its own
// Create purchase order, below a link to each draft that already holds its
// rows; a row with no vendor offers Set vendor, and one past its buy-by date
// offers Order, which opens New PO filled in (#2519). Live passes
// groupAction (DraftButton, or null for a role that cannot draft).
// Planned batches sit above the shortages, each offering Release for ordering (portal releases)
// to admin and sales, or reading Released / Ordering closed; live passes releaseAction (the form). A batch's
// title links its page for a role that can open Batches; Set vendor and Order cover their whole row.
import { Fragment, type ReactNode } from "react";
import { E, ROW_LINK_COVER } from "@/components/mgr/e";
import type { PlanningGroupView, PlanningReleaseView, PlanningRowView, PlanningViewModel } from "@/lib/mgr/planning-view";

export function PlanningView({ model, groupAction, releaseAction }: {
  model: PlanningViewModel;
  groupAction?: ((group: PlanningGroupView) => ReactNode) | null;
  /** Release for ordering form for one batch. */
  releaseAction?: (batch: PlanningReleaseView) => ReactNode;
}) {
  // Taken packages read as text; otherwise admin and sales get the remaining packages.
  const release = (batch: PlanningReleaseView) =>
    batch.released ? <span className="text-sm text-muted-foreground">{batch.orderingClosed ? "Ordering closed" : "Released"}</span>
      : batch.canRelease ? releaseAction?.(batch) ?? E.btn("Release for ordering", "g") : null;
  /** The right side of a shortage row: its quantity, and Order or Set vendor when the row offers one. */
  const shortage = (row: PlanningRowView, vendor: string | null) => {
    const withLink = (label: ReactNode, href?: string) => <><span className="text-sm text-muted-foreground">{row.quantity}</span>{E.act(label, "primary", href, undefined, undefined, ROW_LINK_COVER)}</>;
    if (row.orderHref) return withLink(E.verb("Order", row.title), row.orderHref);
    if (vendor === null && row.setVendorHref !== null) return withLink(E.verb("Set vendor", row.title), row.setVendorHref);
    return row.quantity;
  };
  const action = (group: PlanningGroupView) =>
    groupAction !== undefined ? groupAction?.(group) : group.draftIds.length > 0 ? E.btn("Create purchase order") : null;
  return <>
    {E.back("More", "Planning", undefined, model.backHref)}
    {model.horizon ? E.tbl(["week", "demand", "supply", "gap"], model.horizon, ["l", "r", "r", "r"]) : null}
    {model.reviews?.map((row) => <Fragment key={row.key}>{E.row(row.title, row.detail, E.act("Review"), row.warning ? "w" : "")}</Fragment>)}
    {model.releaseBatches?.length ? <section aria-label="Planned batches" className="flex flex-col gap-1">
      {E.ttl("Planned batches")}
      {model.releaseBatches.map((batch) => <Fragment key={batch.key}>{E.row(
        batch.href ? E.link(batch.title, batch.href) : batch.title,
        batch.detail, release(batch), batch.warning ? "w" : "")}</Fragment>)}
    </section> : null}
    {model.empty ? E.blank(model.empty, undefined, (
      <div className="w-full text-left">
        {model.empty.links.map((link) => <Fragment key={link.title}>{E.nav(link.title, link.detail, "", undefined, link.href)}</Fragment>)}
      </div>
    )) : null}
    {model.groups.map((group) => <section key={group.key} aria-label={group.vendor ?? "No vendor"} className="flex flex-col gap-1 [&_[data-slot=item-description]]:line-clamp-none">
      {E.ttl(group.vendor ?? "No vendor")}
      {group.rows.map((row) => <Fragment key={row.key}>{E.row(row.title, row.detail, shortage(row, group.vendor), row.warning ? "w" : "")}</Fragment>)}
      {group.draftOrders.map((order) => <div key={order.key} className="[&_[data-slot=item-description]]:line-clamp-none">{order.href ? E.nav(order.title, order.detail, "", undefined, order.href) : E.row(order.title, order.detail)}</div>)}
      {action(group)}
    </section>)}
    {model.drafts?.length ? <>{E.ttl("Drafts this creates")}{model.drafts.map((row) => <Fragment key={row.key}>{E.row(row.title, row.detail, row.quantity, row.warning ? "w" : "")}</Fragment>)}</> : null}
    {model.info ? E.info(model.info) : null}
  </>;
}
