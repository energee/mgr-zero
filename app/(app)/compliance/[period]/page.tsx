// app/(app)/compliance/[period]/page.tsx — Monthly compliance (screen record
// Monthly compliance): the TTB period — the segment is a month YYYY-MM, a
// quarter YYYY-Qn, or a year YYYY (lib/compliance-period.ts) — generated from the ledger, or the filed
// snapshot once one exists; a period that starts before the books opened
// explains itself instead (#987). Completion losses remain reviewable through
// append-only category allocations. Saving a snapshot records the filing in
// MGR; it never files with TTB or the state.
import { MonthlyComplianceView, PeriodBeforeBooksView } from "@/components/mgr/views/monthly-compliance";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import type { Filing, FilingSummary, LossReview, Report } from "@/lib/commands/compliance";
import type { TeamMember } from "@/lib/commands/invites";
import { beforeBooksState, toMonthlyComplianceViewProps } from "@/lib/mgr/monthly-compliance-view";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import { hasAnyRole } from "@/lib/mgr/roles";
import "@/lib/commands/all";
import { notFound } from "next/navigation";
import { FileButton } from "./file-button";
import { LossReviewForm } from "./loss-review-form";
import { TransactionsButton } from "./transactions-button";
import { JURISDICTION, periodLabel, periodRange, startsBeforeBooks } from "@/lib/compliance-period";

export async function generateMetadata({ params }: { params: Promise<{ period: string }> }) {
  const { period } = await params;
  if (!periodRange(period)) notFound();
  return { title: `${periodLabel(period)} · Compliance` };
}

export default async function PeriodPage({ params }: { params: Promise<{ period: string }> }) {
  const { period } = await params;
  const range = periodRange(period);
  if (!range) notFound();
  const brewery = await getActiveBrewery();
  const isAdmin = hasAnyRole(brewery.roles, ["admin"]);
  const ctx = await buildContext(brewery.id);
  // The list names every filing over these days but carries no figures; the exact read returns this period's snapshot.
  const [{ filings, today, booksOpenedOn }, { filings: [filing] }, losses] = await Promise.all([
    runCommand("list_compliance_reports", { jurisdiction: JURISDICTION, ...range, overlapping: true }, ctx) as Promise<{ filings: FilingSummary[]; today: string; booksOpenedOn: string | null }>,
    runCommand("list_compliance_reports", { jurisdiction: JURISDICTION, ...range }, ctx) as Promise<{ filings: [Filing?] }>,
    runCommand("get_loss_review", range, ctx) as Promise<LossReview[]>,
  ]);
  // generate_compliance_report refuses such a period; a filed one still shows its snapshot.
  if (!filing && booksOpenedOn && startsBeforeBooks(period, booksOpenedOn)) {
    return <PeriodBeforeBooksView title={periodLabel(period)} state={beforeBooksState(booksOpenedOn, isAdmin, today)} backHref="/compliance" />;
  }
  const report: Report = filing ? { figures: filing.figures, warnings: [] } : (await runCommand("generate_compliance_report", { jurisdiction: JURISDICTION, ...range }, ctx)) as Report;
  const team = filing ? (await runCommand("list_team_members", {}, ctx)) as TeamMember[] : [];
  const names = new Map(team.map(member => [member.userId, member.name]));
  const model = toMonthlyComplianceViewProps({ monthLabel: periodLabel(period), today, timeZone: brewery.timeZone, report, filing, filings, names, losses, backHref: "/compliance" });
  return <MonthlyComplianceView
    model={model}
    lossAction={(loss) => <LossReviewForm loss={loss} />}
    transactionsExport={isAdmin && <TransactionsButton jurisdiction={JURISDICTION} {...range} />}
    fileAction={filing ? undefined : <FileButton jurisdiction={JURISDICTION} {...range} expectedVersion={report.version} reason={model.fileReason} />}
  />;
}
