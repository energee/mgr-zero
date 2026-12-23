// Pay invoice, Payment unavailable and Paid invoice share this drawing.
// Live supplies the POST action and question form.
import { type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { BrandedName } from "@/components/mgr/views/branded-name";
import { portalInvoiceStatusTone, type PortalInvoiceViewModel } from "@/lib/mgr/portal-invoice-view";

export type PortalInvoiceVariant = "pay" | "unavailable" | "paid";
type ResolvedPortalInvoiceVariant = PortalInvoiceVariant | "nonpayable";

function resolveVariant(variant: PortalInvoiceVariant | undefined, paid: boolean, payable: boolean): ResolvedPortalInvoiceVariant {
  if (variant) return variant;
  if (!paid && !payable) return "nonpayable";
  return paid ? "paid" : "unavailable";
}

export function PortalInvoiceView({
  model,
  variant,
  question,
  paymentAction,
  linkRows,
}: {
  model: PortalInvoiceViewModel;
  /** Explicit payment outcome; otherwise derive the current document state. */
  variant?: PortalInvoiceVariant;
  /** Live: QuestionForm. */
  question?: ReactNode;
  /** Live POST broker. */
  paymentAction?: string;
  /** Link to the order when permitted. */
  linkRows?: boolean;
}) {
  const kind = model.kind === "credit_memo" ? "credit" : resolveVariant(variant, model.paid, model.payable);
  const totalLabel = kind === "credit" ? "Credit memo total" : "Invoice total";
  const questionNav = E.nav("Ask about this invoice", `sends a note to ${model.breweryName}`);
  const questionSlot = question !== undefined ? question : questionNav;
  return (
    <>
      {E.back("Invoices", <span className="flex flex-wrap items-center gap-2">{model.title}{E.status(model.status, portalInvoiceStatusTone[model.status])}</span>, undefined, model.backHref)}
      {E.fld("Issued", model.issued)}
      <section aria-label="Invoice payment" className="flex flex-col gap-2">
        {E.fld(model.balanceDue ? "Balance due" : totalLabel, <span className="font-medium tabular-nums">{model.balanceDue ?? model.total}</span>)}
        {model.due ? E.fld("Due", model.due) : null}
        {kind === "paid" && model.paidOn ? E.row("Paid", model.paidOn, "", "ok") : null}
        {kind === "unavailable" || (kind === "nonpayable" && model.status === "Unpaid")
          ? E.info(<>Online payment isn’t available for this invoice right now. Ask {model.breweryName} how to pay this invoice.{model.breweryPhone && E.call(model.breweryPhone)}</>)
          : null}
        {kind === "nonpayable" && model.status === "Review" ? E.info("QuickBooks changes need review before online payment is available. Ask the brewery about this invoice.") : null}
        {kind === "nonpayable" && model.status !== "Unpaid" && model.status !== "Review" ? E.polite("This invoice is not payable.") : null}
        {kind === "pay" ? <>
          {/* Keep Origin on the same-origin POST; the broker response removes the external referrer. */}
          <form method="post" action={paymentAction} target="_blank" rel="noopener" className="flex flex-col">
            {E.btn("Pay invoice", "p", undefined, undefined, { type: paymentAction ? "submit" : "button" })}
          </form>
          {E.polite("Pay by card or bank transfer through QuickBooks; no account needed. Opens in a new tab. Availability is re-checked when you choose Pay invoice.")}
        </> : null}
        {questionSlot}
      </section>
      <section aria-label="Invoice lines" className="flex min-w-0 flex-col">
        {E.group("What you ordered")}
        <ul className="flex min-w-0 flex-col divide-y">
          {model.lines.map(line => <li key={line.key}>
            {E.row(<BrandedName name={line.item} alias={line.alias} />, line.each ? `${line.qty} × ${line.each}` : `Quantity ${line.qty}`, <span className="shrink-0 whitespace-nowrap text-sm tabular-nums">{line.amount}</span>)}
          </li>)}
        </ul>
        {model.creditSummary.map(row => <div key={row.label}>{E.fld(row.label, row.value)}</div>)}
        {E.fld(totalLabel, model.total)}
      </section>
      {model.order ? E.nav(model.order.title, "The order this invoice bills", "", undefined, linkRows ? model.order.href : undefined) : null}
    </>
  );
}
