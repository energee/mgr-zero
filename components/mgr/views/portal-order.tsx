// Portal order detail with the staff order's status badge beside the title and
// a Reorder link in the footer.
import { Fragment, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { BrandHeading } from "@/components/mgr/views/brand-heading";
import { DeleteSection } from "@/components/mgr/views/confirm-delete";
import { startsGroup } from "@/lib/mgr/brand-lines";
import type { PortalOrderLineView, PortalOrderViewModel } from "@/lib/mgr/portal-order-view";

export function PortalOrderView({
  model,
  footer,
  linkRows,
  reorderHref,
  continueHref,
  discard,
  brandHeading,
}: {
  model: PortalOrderViewModel;
  /** The live page's brand heading: BrandHeading with the label and reference sheet. Absent draws the plain BrandHeading. */
  brandHeading?: (line: PortalOrderLineView) => ReactNode;
  /** Live: Reorder with href. */
  footer?: ReactNode;
  /** Live: the invoice row is a link. */
  linkRows?: boolean;
  reorderHref?: string;
  continueHref?: string;
  /** Live, on a draft: the DiscardDraftControl. */
  discard?: ReactNode;
}) {
  return (
    <>
      {E.back("Order history", <span className="flex flex-wrap items-center gap-2">{model.title}{E.status(model.status, model.status === "Cancelled" ? "" : "ok")}</span>, undefined, model.backHref)}
      {model.preOrder ? E.polite(model.preOrder) : null}
      {model.changeContact && E.info(<>To change this order, contact {model.changeContact.name}.{model.changeContact.phone && E.call(model.changeContact.phone)}</>)}
      {model.shipped ? E.fld("Shipped", model.shipped) : null}
      {model.ships ? E.fld("Ships", model.ships) : null}
      {model.shipTo ? E.fld("Ship-to", model.shipTo) : null}
      {model.requested ? E.fld("Requested", model.requested) : null}
      {model.po ? E.fld("Your PO", model.po) : null}
      {model.note ? E.fld("Note", model.note) : null}
      {model.lines.map((line, i) => (
        <Fragment key={line.key}>
          {startsGroup(model.lines, i) ? (brandHeading ? brandHeading(line) : <BrandHeading name={line.group!} alias={line.alias} />) : null}
          {E.row(line.name, line.detail, line.amount, line.warning ? "w" : "")}
        </Fragment>
      ))}
      {model.totals.length ? (
        <section aria-label="Order total" className="flex flex-col border-t py-3">
          <h2 className="text-sm font-medium">Order total</h2>
          {model.totals.map(([label, value], index) => <Fragment key={index}>{E.fld(label, value)}</Fragment>)}
        </section>
      ) : null}
      {model.adjusted ? E.info(model.adjusted) : null}
      {model.changes.map((change, index) => <Fragment key={index}>{E.info(change)}</Fragment>)}
      {model.shortageExplanation ? E.info(model.shortageExplanation) : null}
      {model.invoice
        ? E.nav(
          model.invoice.title,
          `${model.invoice.detail} · ${model.invoice.amount}`,
          model.invoice.paid ? "ok" : "",
          undefined,
          linkRows ? model.invoice.href : undefined,
        )
        : null}
      {footer !== undefined ? footer : (continueHref ? E.btn("Continue / edit", "p", continueHref) : model.reorder ? E.btn("Reorder", "g", reorderHref) : null)}
      {discard ? <div className="@container"><DeleteSection title="Discard draft" rule="A discarded draft stays in Order history as Cancelled.">{discard}</DeleteSection></div> : null}
    </>
  );
}
