// app/(app)/settings/brewery/page.tsx — the brewery's basics and,
// once a report is filed, the reporting-basis correction.
import { SettingsPageView } from "@/components/mgr/views/settings";
import { requireAdminContext } from "@/lib/brewery";
import { navTitle } from "@/lib/mgr/nav";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import type { FilingSummary, ReportingBasisCorrection } from "@/lib/commands/compliance";
import type { TeamMember } from "@/lib/commands/invites";
import { toBasisHistory, type BrewerySettings } from "@/lib/mgr/settings-view";
import { ReportingBasisForm } from "../reporting-basis-form";
import { SettingsForm } from "../settings-form";
import "@/lib/commands/all";

export const metadata = { title: navTitle("/settings/brewery") };

export default async function BreweryDetailsPage() {
  const { ctx } = await requireAdminContext("Brewery details");
  const [row, reports, corrections] = await Promise.all([
    runCommand("get_brewery", {}, ctx) as Promise<BrewerySettings>,
    runCommand("list_compliance_reports", {}, ctx) as Promise<{ filings: FilingSummary[] }>,
    runCommand("list_reporting_basis_corrections", {}, ctx) as Promise<ReportingBasisCorrection[]>,
  ]);
  const hasFiledReports = reports.filings.length > 0;
  const team = corrections.length ? await runCommand("list_team_members", {}, ctx) as TeamMember[] : [];
  // A new books-opened date remounts both forms, so a recorded correction leaves nothing typed behind.
  const basisKey = row.books_opened_on ?? "unset";
  return <SettingsPageView path="/settings/brewery">
    <SettingsForm key={`details:${basisKey}`} brewery={row} hasFiledReports={hasFiledReports} />
    {hasFiledReports && <ReportingBasisForm key={`basis:${basisKey}`} basis={row.books_opened_on} history={toBasisHistory(corrections, team)} timeZone={row.timezone} />}
  </SettingsPageView>;
}
