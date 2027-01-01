import { Fragment, type ReactNode } from "react";
import { DestinationStateExport } from "./destination-state-export";
import { FileSnapshotForm } from "./file-snapshot";
import { RecordTable } from "./record-table";
import { E } from "@/components/mgr/e";
import type { LossReview } from "@/lib/commands/compliance";
import type { BeforeBooksState, ComplianceFiguresViewModel, MonthlyComplianceViewModel } from "@/lib/mgr/monthly-compliance-view";
import { formatDateTime } from "@/lib/date-format";

function ComplianceFigures({ model, inProcessDetail, warnings = model.stockWarnings, transactionsExport }: { model: ComplianceFiguresViewModel; inProcessDetail: string; warnings?: string[]; transactionsExport?: ReactNode }) {
  return <>
    {/* Unsorted, here and in the state totals: rows follow the TTB report's
        order, and staff copy them row by row onto the form. */}
    {E.ttl("Package-class balances", undefined, model.balances && E.help("Every package class balances: Begin + In − Out = End, in barrels. Cellar removals are included once in the removal totals below. Zeros print 0.00.", "About package-class balances"))}
    {E.tbl(["Class", "Begin", "In", "Out", "End"], model.lines, ["l", "r", "r", "r", "r"], { sortable: false })}
    {!model.balances ? E.info("The report has blocking warnings. Review the package-class figures and warnings before filing. Figures are in barrels; cellar removals are included once in the totals below.") : null}
    {warnings.map((warning) => <Fragment key={warning}>{E.note(warning)}</Fragment>)}
    {E.row("Beer in process", model.inProcessAsOf ? `Shows beer remaining in tanks at the end of ${model.inProcessAsOf}, in the brewery's time zone.` : inProcessDetail, model.inProcess)}
    {E.row("Packaged", "Shows production added to finished goods. Included in In.", model.packaged)}
    {model.formFigures.map((row) => <Fragment key={row.key}>{E.row(row.title, row.detail, row.bbl)}</Fragment>)}
    {model.removals.map((row) => <Fragment key={row.key}>{row.key === "loss" ? E.fld(row.title, row.bbl) : E.row(row.title, "", row.bbl)}</Fragment>)}
    {model.cellarRemovals.length ? <>{E.info("Cellar removals breakdown is explanatory and is already included once in the filing removal totals above. Do not add it again.")}{model.cellarRemovals.map((row) => <Fragment key={row.key}>{E.fld(`${row.title} · already counted above`, row.bbl)}</Fragment>)}</> : null}
    {E.ttl("Destination-state totals", undefined, E.help("Beer moves and beer sales count on their own dates. Net (bbl) is Removed less Returned, plus signed Adjustments. Net sales is Sales less Credits; keg deposits are excluded. The Unassigned row holds transactions with no recorded destination: shipments, returns, adjustments, invoices, or credits. These totals match the exported transactions. State taxes and state filing forms are done outside MGR.", "About Destination-state totals"))}
    {model.stateExport ? <>
      {/* Eight columns are wider than a phone, so RecordTable draws each state as a card of labeled figures there. A state is not a record to open (href null).
          No state rows: no headers over an empty body; DestinationStateExport says there are no transactions. */}
      {model.stateRows.length > 0 && <RecordTable headers={["State", "Removed (bbl)", "Returned (bbl)", "Adjustments (bbl)", "Net (bbl)", "Sales", "Credits", "Net sales"]}
        rows={model.stateRows.map((cells) => ({ key: cells[0], cells, href: null }))} align={["l", "r", "r", "r", "r", "r", "r", "r"]} sortable={false} />}
      <DestinationStateExport {...model.stateExport} />
    </> : E.info("This snapshot was saved without the transactions behind its destination-state totals.")}
    {transactionsExport}
    {model.byState.map((row) => <Fragment key={row.key}>{E.row(row.title, "Shows gross taxable shipments before returns.", row.bbl)}</Fragment>)}
  </>;
}

export function MonthlyComplianceView({ model, lossAction, fileAction, transactionsExport }: {
  model: MonthlyComplianceViewModel;
  lossAction?: (loss: LossReview) => ReactNode;
  /** FileButton, or null to hide Save. */
  fileAction?: ReactNode;
  /** TransactionsButton, for a role that may download every transaction. */
  transactionsExport?: ReactNode;
}) {
  // Check filing status and period end before offering Save.
  let record: ReactNode;
  let figuresStatus = model.balances ? "Live figures" : "Blocking warnings";
  if (model.filing) {
    figuresStatus = model.filing.date ? `Filed ${model.filing.date}` : "Filed";
    record = <>
      {E.status(model.filing.date ? `Snapshot saved ${model.filing.date}` : "Snapshot saved", "ok")}
      {model.filing.by ? E.fld("Recorded by", <span className="wrap-anywhere">{model.filing.by}</span>) : null}
      {model.filing.note ? E.fld("Note", <span className="wrap-anywhere">{model.filing.note}</span>) : null}
    </>;
  } else if (model.periodStatus !== "Past" && !model.alreadyCovered) {
    record = E.status(`You can record the filing after ${model.title} ends`, "w");
  } else {
    record = fileAction !== undefined ? fileAction : <FileSnapshotForm reason={model.fileReason} />;
  }
  return <>
    {E.back("Compliance", model.title, E.status(model.periodStatus, model.periodStatus === "Current" ? "ok" : ""), model.backHref)}
    {model.periodStatus === "Upcoming" ? E.info(`This period has not started. It starts on ${model.periodStart}. You can record the filing only after it ends.`) : null}
    {model.amendments?.length ? <section className="grid gap-3 rounded-xl border p-4">
      {E.status("Needs amendment", "w")}
      {E.info("An admin corrected the reporting basis. The original filed snapshot below remains unchanged. Review the recorded corrected figures and file any amended report outside MGR. MGR does not send it or clear this history flag.")}
      {model.amendments.map((amendment, index) => <div key={amendment.id} className="grid gap-2">
        {E.ttl(index === 0 ? "Latest recorded correction" : "Earlier recorded correction")}
        <p>{amendment.oldBasis} to {amendment.newBasis} · {amendment.reason}</p>
        <p className="break-words text-sm text-muted-foreground"><time dateTime={amendment.at}>{formatDateTime(amendment.at, model.timeZone)}</time> · Actor {amendment.actor}</p>
        {amendment.invalidPeriod ? E.note("This period starts before the corrected books-opened date. Resolve its external filing with your compliance owner; it cannot be generated under this basis.") : null}
        {!amendment.figures.balances && amendment.figures.stockWarnings.length === 0 ? E.note("The corrected figures do not balance. Resolve the source records before preparing an amended filing.") : null}
        <ComplianceFigures model={amendment.figures} inProcessDetail="Shows what was in tanks at correction, not at the end of the period." />
      </div>)}
    </section> : null}
    <div className="[&_[data-slot=item-title]]:line-clamp-none">{E.row(<>1 · Review cellar losses {E.help("Losses recorded when a batch completed or a transfer came up short. Reattribute part of one to samples, the taproom, or destruction; the original stays in history.", "About cellar losses")}</>)}</div>
    {model.losses.length === 0 ? E.info("No cellar losses were recorded in this period.") : model.losses.map((loss) => <section key={loss.key} className="rounded-xl border p-4">
      <div className="flex flex-wrap items-start justify-between gap-3"><div><p className="font-medium">{loss.title}</p><p className="text-sm text-muted-foreground">{loss.detail}</p></div>{lossAction ? lossAction(loss.source) : E.btn("Reattribute loss", loss.reason ? "g disabled" : "g")}</div>
      {loss.reason ? E.info(loss.reason) : null}
      {loss.allocations.length ? <div className="mt-3 grid gap-2">{loss.allocations.map((allocation) => <Fragment key={allocation.key}>{E.fld(`${allocation.title} · ${allocation.detail}`, allocation.bbl)}</Fragment>)}</div> : null}
    </section>)}
    {model.losses.length ? E.info(model.filing
      ? "This period is filed, so its figures stay as filed. A reattribution saved now counts on the day you save it."
      : "A reattribution counts on the day of the loss, so the figures below change. If a report is already filed for a period ending on or after that day, it counts on the day you save it.") : null}
    <div className="[&_[data-slot=item-title]]:line-clamp-none">{E.row(<>{model.filing ? "2 · Review original filed figures" : "2 · Review generated figures"} {!model.filing && E.help("Live figures are generated from the ledger now, not a saved filing. Past periods can change when transactions are recorded or corrected; a filed snapshot stays unchanged.", "About generated figures")}</>, "", E.status(figuresStatus, model.balances ? "" : "w"))}</div>
    <ComplianceFigures model={model} warnings={model.warnings} transactionsExport={transactionsExport} inProcessDetail={model.filing ? "Shows what was in tanks at filing, not at the end of the period." : "Shows what's in tanks now, not at the end of the period."} />
    {E.row("3 · Record the filing", "", model.filing && E.status(model.filing.state === "needs_amendment" ? "Needs amendment" : "Done", model.filing.state === "needs_amendment" ? "w" : "ok"))}
    {E.info(model.filing
      ? "MGR does not file with TTB or the state. This snapshot records the figures as filed."
      : model.alreadyCovered ? "MGR does not file with TTB or the state."
      : "MGR does not file with TTB or the state. File your report there yourself, for example on Pay.gov, then record the filing here. The saved snapshot keeps these figures as filed.")}
    {record}
  </>;
}

/** A period that starts before the books opened: no report exists, so the page says why (#987).
 *  The state's action (Open Settings) is present for an admin only. */
export function PeriodBeforeBooksView({ title, state, backHref }: { title: string; state: BeforeBooksState; backHref?: string }) {
  return <>
    {E.back("Compliance", title, undefined, backHref)}
    {E.blank(state, undefined, state.action && E.btn(state.action.label, "p", state.action.href))}
    {E.info(state.detail)}
  </>;
}
