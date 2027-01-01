import { describe, expect, it } from "vitest";
import type { Approval, License, RegistryBrand } from "@/lib/commands/compliance";
import { monthlyComplianceAmended, monthlyComplianceAugust, monthlyComplianceUnbalanced } from "./fixtures/monthly-compliance";
import { brandLabelState, complianceWarning, filingState, lossFullyAllocated, registryExpiry, reportFilingReason, reportingBooksState, reportingWorkflow } from "@/lib/mgr/reporting-workflow";
import { toMonthlyComplianceViewProps } from "@/lib/mgr/monthly-compliance-view";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MonthlyComplianceView } from "@/components/mgr/views/monthly-compliance";

const report = monthlyComplianceAugust.report;
const unassigned = monthlyComplianceUnbalanced.report.warnings[2];
const loss = monthlyComplianceAugust.losses[0];
const filing = monthlyComplianceAmended.filing!;

function registry(approvals: Approval[], expiresOn: string | null = "2000-01-01"): { brands: RegistryBrand[]; licenses: License[] } {
  const brands: RegistryBrand[] = [{ id: "brand", name: "Example", approvals, registrations: [] }];
  const licenses: License[] = [{ id: "license", state: "PA", kind: "brewery", license_no: null, expires_on: expiresOn, note: null }];
  return { brands, licenses };
}

function cola(approvedOn: string | null): Approval {
  return { id: "cola", brand_id: "brand", kind: "cola", ttb_id: "00123456789012", serial_number: null, approved_on: approvedOn, expires_on: "2000-01-01", note: null };
}

describe("reporting workflow", () => {
  it("does not mistake a balanced report for proof that it can be filed", () => {
    const decision = reportingWorkflow("generate_compliance_report", report)!;
    expect(decision.state).toBe("report_balanced");
    expect(decision.actions?.find(action => action.command === "file_compliance_report")?.blockedBy).toBe("filing_context_required");
    expect(decision.actions).toContainEqual({ command: "list_compliance_reports", label: "Check filed snapshots and reporting dates" });
  });

  it("keeps Unassigned advisory but blocks an unbalanced report", () => {
    const advisory = reportingWorkflow("generate_compliance_report", { ...report, warnings: [unassigned] })!;
    expect(advisory.state).toBe("report_balanced");
    expect(advisory.attention).toEqual(["unassigned_destination"]);
    const blocked = reportingWorkflow("generate_compliance_report", monthlyComplianceUnbalanced.report)!;
    expect(blocked.state).toBe("report_unbalanced");
    expect(blocked.actions?.find(action => action.command === "file_compliance_report")?.blockedBy).toBe("report_does_not_balance");
    expect(blocked.recovery).not.toContain("keg_swap");
    const html = renderToStaticMarkup(createElement(MonthlyComplianceView, { model: toMonthlyComplianceViewProps(monthlyComplianceUnbalanced), fileAction: null, lossAction: () => null }));
    expect(html).not.toContain("Every package class balances");
    expect(html).toContain("The report has blocking warnings.");
  });

  it.each([["keg", "Kegs"], ["can", "Cans"], ["bottle", "Bottles"]])("explains negative %s stock beside the disabled filing action", (packageType, label) => {
    const warning = `${packageType} has negative stock`;
    const message = `${label} show less than zero stock. Check opening stock and source records for missing beer. Beer entered before Books opened on is not counted; ask Admin to check that date in Settings → Brewery details, or use Correct reporting basis after a filing.`;
    expect(complianceWarning(warning)).toBe(message);
    const negative = { ...report, figures: { ...report.figures, balances: false }, warnings: [warning] };
    expect(reportFilingReason(negative)).toBe(`Save is off: ${message}`);
    expect(reportingWorkflow("generate_compliance_report", negative)?.recovery).toContain(message);
  });

  it("requires an exact calendar TTB period without imposing that rule on a state report", () => {
    const partial = { ...report, figures: { ...report.figures, periodStart: "2026-08-15" } };
    expect(reportingWorkflow("generate_compliance_report", partial)?.actions?.[0].blockedBy).toBe("ttb_calendar_period_required");
    expect(reportingWorkflow("generate_compliance_report", { ...partial, figures: { ...partial.figures, jurisdiction: "US-PA" } })?.state).toBe("report_balanced");
  });

  it("retains filed and amended states independently of the nullable filing timestamp", () => {
    const unstamped = { ...filing, filed_at: null };
    expect(filingState({ ...unstamped, needs_amendment: false })).toBe("filed");
    expect(filingState(unstamped)).toBe("needs_amendment");
  });

  it("finds an amendment anywhere in a list instead of choosing the first filing", () => {
    const decision = reportingWorkflow("list_compliance_reports", {
      filings: [{ ...filing, needs_amendment: false }, filing], today: "2026-09-15", booksOpenedOn: null,
    })!;
    expect(decision.state).toBe("needs_amendment");
    expect(decision.actions?.map(action => action.command)).toEqual(["list_reporting_basis_corrections"]);
    expect(decision.recovery).toContain("outside MGR");
    expect(decision.recovery).not.toContain(filing.id);
  });

  it("uses the brewery day for books-start guidance and retains access to earlier snapshots", () => {
    expect(reportingBooksState(null, "2026-09-15")).toBe("books_unset");
    expect(reportingBooksState("2026-09-15", "2026-09-15")).toBe("books_open");
    const decision = reportingWorkflow("list_compliance_reports", { filings: [filing], today: "2026-09-15", booksOpenedOn: "2026-10-01" })!;
    // An amendment remains actionable even when the corrected books start is in the future.
    expect(decision.state).toBe("needs_amendment");
    const future = reportingWorkflow("list_compliance_reports", { filings: [], today: "2026-09-15", booksOpenedOn: "2026-10-01" })!;
    expect(future.state).toBe("books_scheduled");
    expect(future.recovery).toContain("first full period");
  });

  it("keeps loss review available when a later row has an exact tiny remainder", () => {
    const allocated = { ...loss, remaining_bbl: "0.00000000" };
    expect(lossFullyAllocated(allocated)).toBe(true);
    expect(lossFullyAllocated({ remaining_bbl: "0.00000001" })).toBe(false);
    expect(reportingWorkflow("get_loss_review", [allocated, { ...loss, remaining_bbl: "0.00000001" }])?.state).toBe("loss_review_available");
    expect(reportingWorkflow("get_loss_review", [allocated])?.state).toBe("losses_fully_allocated");
    expect(reportingWorkflow("get_loss_review", [])?.actions).toBeUndefined();
  });

  it("does not offer to undo basis corrections or clear amendment flags", () => {
    const decision = reportingWorkflow("list_reporting_basis_corrections", [filing.basis_amendments![0].correction])!;
    expect(decision.state).toBe("reporting_basis_corrected");
    expect(decision.actions?.map(action => action.command)).toEqual(["list_compliance_reports"]);
    expect(decision.recovery).toContain("does not clear earlier flags");
  });

  it("does not infer current legal expiry from a registry without a brewery day", () => {
    expect(registryExpiry("2000-01-01")).toBe("expiry_unknown");
    expect(registryExpiry("2026-09-15", "2026-09-15")).toBe("current");
    expect(registryExpiry("2026-09-14", "2026-09-15")).toBe("expired");
    expect(registryExpiry(null, "2026-09-15")).toBe("no_expiry_recorded");
    const decision = reportingWorkflow("get_compliance_registry", registry([cola("2026-01-01")]))!;
    expect(decision.attention).toEqual(["expiry_requires_brewery_today"]);
    expect(decision.actions).toBeUndefined();
  });

  it("separates COLA presence and approval dates from formula and stale expiry fields", () => {
    expect(brandLabelState([{ kind: "formula", approved_on: "2026-01-01" }])).toBe("cola_not_on_file");
    expect(brandLabelState([cola(null)])).toBe("cola_date_unknown");
    expect(brandLabelState([cola("2026-01-01")])).toBe("cola_recorded");
    expect(reportingWorkflow("get_compliance_registry", registry([cola(null)], null))?.attention).toEqual(["cola_approval_date_missing"]);
    expect(reportingWorkflow("get_compliance_registry", registry([], null))?.attention).toEqual(["cola_not_on_file"]);
  });

  it("withholds a balanced month already covered by a quarterly or annual snapshot, without replacing its figures", () => {
    for (const [periodEnd, name] of [["2026-09-30", "Q3 2026"], ["2026-12-31", "Jul 1, 2026 through Dec 31, 2026"]]) {
      const overlapping = { ...filing, period_start: "2026-07-01", period_end: periodEnd };
      const model = toMonthlyComplianceViewProps({ ...monthlyComplianceAugust, filings: [overlapping] });
      expect(model.filing).toBeUndefined();
      expect(model.lines).toEqual(toMonthlyComplianceViewProps(monthlyComplianceAugust).lines);
      expect(model.fileReason).toContain(`already covers ${name}.`);
    }
    expect(reportFilingReason(report, [{ ...filing, jurisdiction: "US-PA" }])).toBeNull();
    expect(reportFilingReason(report, [{ ...filing, period_start: "2026-07-01", period_end: "2026-07-31" }])).toBeNull();
    expect(reportFilingReason(report, [{ ...filing, period_start: "2026-09-01", period_end: "2026-09-30" }])).toBeNull();
  });

  it("explains an unbalanced report even when no blocking warning text accompanies the server flag", () => {
    expect(reportFilingReason({ ...report, figures: { ...report.figures, balances: false }, warnings: [unassigned] })).toBe("Save is off: The report does not balance.");
  });

  it("leaves hidden provider queries and unrelated query results alone", () => {
    expect(reportingWorkflow("get_cola_details", {})).toBeUndefined();
    expect(reportingWorkflow("search_colas", {})).toBeUndefined();
    expect(reportingWorkflow("get_invoice", {})).toBeUndefined();
  });
});
