// components/mgr/views/invoices.tsx — the staff Invoices register, drawn by the
// shared RecordTable from structured invoice facts; financial detail is never
// recovered from display text. The document number is each row's one link. Filters and
// invoices lead; QuickBooks setup follows. Eligible balances carry Record payment.
// A customer filter (from the customer page's Open balance) names the customer with Clear.
import { Fragment, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { Button } from "@/components/ui/button";
import { QuickBooksMark } from "@/components/mgr/brand-icons";
import { ScopePick, type ScopeOption } from "@/components/mgr/scope-pick";
import { invoiceStatusOptions, type InvoiceFilter, type InvoiceListRow } from "@/lib/mgr/invoices-view";
import { integrationUnavailableReason } from "@/lib/mgr/integration-availability";
import { HistoryNavigation, type HistoryNavigationProps } from "./history-navigation";
import { QboSyncView } from "./accounting";
import { CustomerScope } from "./customer-scope";
import { RecordTable } from "./record-table";

/** The current total, with the local subtotal under it when an accountant edited the invoice. */
const total = (row: InvoiceListRow) => <Fragment key="total">
  {row.total.value}
  {row.localSubtotal && <span className="block text-muted-foreground">Local subtotal {row.localSubtotal.value}</span>}
</Fragment>;

/** Accounting exceptions only: an ordinary row has none and says nothing. */
function accounting(row: InvoiceListRow) {
  if (!row.accounting && !row.needsCorrection && !row.quickbooksHref) return null;
  return <div key="accounting" className="flex min-w-0 flex-col items-start gap-1">
    {row.needsCorrection && E.status("Needs correction", "w")}
    {row.accounting}
    {/* E.btn ends a group on the right on the desk; the span keeps it on the column's left edge. */}
    {row.quickbooksHref && <span>{E.btn("Open in QuickBooks", "g", row.quickbooksHref)}</span>}
  </div>;
}

/** Pass null for viewers who may not record payments. */
type RecordPaymentSlot = null | ((row: InvoiceListRow) => ReactNode);

/** Keep MGR's manual payment action beside the amount it can settle. */
function balance(row: InvoiceListRow, recordPayment: RecordPaymentSlot | undefined) {
  if (row.paymentBalanceCents == null || recordPayment === null) return row.balance.value;
  const action = recordPayment ? recordPayment(row) : <Button variant="outline" size="sm" type="button">Record payment</Button>;
  return <div key="balance" className="flex min-w-0 flex-col gap-1">
    <span>{row.balance.value}</span>
    {action}
    <span className="text-xs text-muted-foreground">Manual payment in MGR</span>
  </div>;
}

function Register({ rows, recordPayment }: { rows: InvoiceListRow[]; recordPayment?: RecordPaymentSlot }) {
  return <RecordTable
    headers={["Document", "Customer", "Total", "Balance", "Due", "Payment", "Accounting"]}
    align={["l", "l", "r", "r", "l", "l", "l"]}
    rows={rows.map(row => ({
      key: row.id,
      href: row.href,
      // INV- already says invoice; only the exception is labeled.
      note: row.document.kind === "credit_memo" ? "Credit memo" : undefined,
      cells: [
        row.document.number,
        row.customer,
        total(row),
        balance(row, recordPayment),
        row.overdue ? <Fragment key="due">{E.status("Overdue", "w")} {row.due.value}</Fragment> : row.due.value,
        row.payment,
        accounting(row),
      ],
      // Money by its cents and Due by its day, so the local subtotal line, an
      // Overdue badge, or "Unavailable" never decides the order (null sorts
      // last); Payment by its fact, never its Record payment button.
      sort: [row.document.number, row.customer, row.total.cents, row.balance.cents, row.due.day, row.payment],
    }))}
  />;
}

/** What an empty register says, by its filters. */
function emptyRegister(status: InvoiceFilter | undefined, customer: string | undefined, currentPage: number) {
  if (currentPage > 1) return E.blank({ title: "No invoices on this page" });
  const whose = customer ? ` for ${customer}` : "";
  if (status === "unsent") return E.blank({ title: `No invoices left to send to QuickBooks${whose}` });
  if (status) return E.blank({ title: `No unpaid invoices${whose}` });
  if (customer) return E.blank({ title: `No invoices for ${customer}` });
  return E.blank({ title: "No invoices yet" });
}

/** The register receives its sync control, status filters and payment forms. `customer` identifies the list_invoices filter. */
export function InvoicesView({ rows, backHref, connection, sync, pagination, status, statusOptions = invoiceStatusOptions(false), recordPayment, customer }: { pagination?: HistoryNavigationProps; rows: InvoiceListRow[]; backHref?: string; connection?: { connected: boolean; configured?: boolean; reconnect?: boolean; detail: string; connectHref?: string; canConnect: boolean }; sync?: ReactNode; status?: InvoiceFilter; statusOptions?: ScopeOption[]; recordPayment?: RecordPaymentSlot; customer?: { name: string; clearHref?: string } }) {
  let connectAction: ReactNode = null;
  if (connection && !connection.connected && connection.configured !== false) {
    if (connection.canConnect && connection.connectHref) connectAction = E.act("Connect", "attention", connection.connectHref);
    else if (!connection.canConnect) connectAction = "Admin must connect";
  }
  let connectionState = "not connected";
  if (connection?.connected) connectionState = "connected";
  else if (connection?.reconnect) connectionState = "needs reconnect";
  const quickbooks = <>
    {connection ? E.row("QuickBooks", connection.detail, connectAction, connection.connected ? "ok" : "w", QuickBooksMark) : E.fld("QuickBooks", "Financial actions require Admin or Sales")}
    {connection && !connection.connected && connection.configured === false && <p className="text-sm text-muted-foreground">{integrationUnavailableReason.quickbooks}</p>}
    {/* Sync needs a live connection; while disconnected the QuickBooks row carries the only next step. */}
    {connection?.connected && (sync !== undefined ? sync : <QboSyncView />)}
  </>;
  return <>
    {E.back("More", "Invoices", undefined, backHref)}
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
      {(rows.length > 0 || status || customer) && <div className="w-full md:w-64"><ScopePick label="Show" value={status ?? "all"} options={statusOptions} /></div>}
      {connection && <p className="pb-2 text-sm text-muted-foreground">
        QuickBooks {connectionState}
        {recordPayment !== null && " · Manual payments available in MGR"}
      </p>}
    </div>
    {customer && <CustomerScope {...customer} />}
    {connection && !connection.connected && connection.reconnect && <p className="text-sm text-muted-foreground">Payment status may be stale until QuickBooks is reconnected and synced.</p>}
    {rows.length ? <Register rows={rows} recordPayment={recordPayment} /> : emptyRegister(status, customer?.name, pagination?.currentPage ?? 1)}
    <HistoryNavigation {...pagination} />
    {recordPayment !== null && <p className="text-sm text-muted-foreground">Payments recorded here stay in MGR. QuickBooks sync is separate and does not record a manual payment.</p>}
    {quickbooks}
  </>;
}
