// Confirm order drawing from toConfirmOrderViewProps(get_order-shaped data).
// Lines sit under a brand heading, each named by its format, with its quantity
// in the shared number field (the live page edits it before confirming). A
// line over stock carries its warning in words under its detail; a wrong
// quantity carries its correction under the field.
// Confirm order sits in the footer that sticks to the bottom of the phone's
// scroll; Cancel order is the order page's quiet trigger in the row below.
import { Fragment, type ReactNode } from "react";
import Link from "next/link";
import { FactsGrid } from "./facts-grid";
import { PriceSummary } from "./price-summary";
import { E } from "@/components/mgr/e";
import { startsGroup } from "@/lib/mgr/brand-lines";
import type { ConfirmOrderViewModel } from "@/lib/mgr/confirm-order-view";
import { OrderQuantity } from "./new-order";

export function ConfirmOrderView({
  model,
  footer,
  fulfillmentOptions,
  complianceNote,
  quantities,
  quantityErrors,
  onQuantity,
  readOnly = false,
  reason,
  reasonError,
  onReason,
}: {
  model: ConfirmOrderViewModel;
  footer?: ReactNode;
  /** Edited quantities by line key; a line not in it shows its ordered qty. */
  quantities?: Record<string, string>;
  /** Each edited quantity's correction (orderQtyError) by line key, drawn under its field. */
  quantityErrors?: Record<string, string>;
  onQuantity?: (key: string, value: string) => void;
  /** The order is already confirmed, so its quantities show but no longer edit. */
  readOnly?: boolean;
  /** Shown, and required, once a quantity is edited: adjust_order_lines records it. */
  reason?: string;
  reasonError?: string;
  onReason?: (value: string) => void;
  fulfillmentOptions?: string[];
  complianceNote?: string;
}) {
  return (
    <>
      {E.back("Orders", <Link href={model.orderHref} target="_blank" rel="noopener" aria-label={`${model.title} (opens in a new tab)`} className="underline">{model.title}</Link>, undefined, model.backHref)}
      {E.ttl(model.where)}
      <FactsGrid facts={fulfillmentOptions ? model.facts.filter(f => f.label !== "Fulfillment source") : model.facts} />
      {fulfillmentOptions ? E.pick("Fulfillment source", model.fulfillmentSource ?? "", fulfillmentOptions) : null}
      {model.lines.map((line, i) => (
        <Fragment key={line.key}>
          {startsGroup(model.lines, i) ? <>{E.group(line.group)}{line.alias ? <p className="-mt-1 text-xs text-muted-foreground">{line.alias}</p> : null}</> : null}
          <div className="[&_[data-slot=item-description]]:line-clamp-none">
            {E.row(
              line.name,
              line.warning ? <>{line.detail}<span className="mt-1 block">{E.status(line.warning, "w")}</span></> : line.detail,
              <div className="w-32 pointer-coarse:w-38"><OrderQuantity label={`${line.group ? `${line.group} ` : ""}${line.name} quantity`} value={quantities?.[line.key] ?? line.qty} readOnly={readOnly} onChange={onQuantity && (value => onQuantity(line.key, value))} error={quantityErrors?.[line.key]} /></div>,
              line.tone ?? "",
            )}
          </div>
        </Fragment>
      ))}
      {model.shortageNote ? E.note(<>{model.shortageNote}{model.inventoryHref ? <> <Link href={model.inventoryHref} target="_blank" rel="noopener" aria-label="Finished goods (opens in a new tab)" className="underline">Finished goods</Link></> : null}</>) : null}
      {complianceNote ? E.note(complianceNote) : null}
      {onReason ? E.edit("Reason", reason ?? "", "text", undefined, { id: "line-change-reason", onChange: onReason, required: true, error: reasonError }) : null}
      {E.sp()}
      {model.summary ? <PriceSummary model={model.summary} /> : null}
      {model.emailNotice ? E.info(model.emailNotice) : null}
      {footer}
    </>
  );
}
