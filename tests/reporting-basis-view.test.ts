import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ReportingBasisView, reportingBasisReason } from "@/components/mgr/views/reporting-basis";
import { MonthlyComplianceView } from "@/components/mgr/views/monthly-compliance";
import { BrewerySettingsFormView } from "@/components/mgr/views/brewery-settings-form";
import { monthlyComplianceAmended } from "./fixtures/monthly-compliance";
import { basisCorrectionDemo, DEMO_TIME_ZONE } from "./fixtures/settings";
import { toBasisHistory } from "@/lib/mgr/settings-view";
import { toMonthlyComplianceViewProps } from "@/lib/mgr/monthly-compliance-view";
import { getCommandDefinition } from "@/lib/commands/registry";
import "@/lib/commands/all";

describe("reporting basis correction presentation", () => {
  it("keeps the correction form admin-only and amended filing review available to Sales", () => {
    expect(getCommandDefinition("correct_reporting_basis")?.roles).toEqual(["admin"]);
    expect(getCommandDefinition("list_compliance_reports")?.roles).toEqual(["admin", "sales"]);
  });

  it("preserves original balances beside corrected evidence", () => {
    const model = toMonthlyComplianceViewProps(monthlyComplianceAmended);
    expect(model.lines.find(line => line[0] === "Cans")).toEqual(["Cans", "12.60", "18.00", "14.90", "15.70"]);
    expect(model.amendments?.[0].figures.lines.find(line => line[0] === "Cans")).toEqual(["Cans", "14.60", "18.00", "14.90", "17.70"]);
    const html = renderToStaticMarkup(createElement(MonthlyComplianceView, { model }));
    expect(html).toContain("Needs amendment");
    expect(html).toContain("Latest recorded correction");
    expect(html).toContain("Include verified opening inventory");
    expect(html).toContain("2026-09-03T14:30:00Z");
    expect(html).toContain("Actor");
    expect(html).not.toContain("Save filed snapshot");
  });

  it("retains corrected destination totals and export facts separately from the original snapshot", () => {
    const snapshot = structuredClone(monthlyComplianceAmended);
    const amended = snapshot.filing!.basis_amendments![0];
    amended.new_figures.stateTransactions = [{ ...snapshot.report.figures.stateTransactions![0], state: "Unassigned" }];
    const model = toMonthlyComplianceViewProps(snapshot);
    expect(model.stateRows.some(row => row[0] === "PA")).toBe(true);
    expect(model.amendments?.[0].figures.stateRows.map(row => row[0])).toEqual(["Unassigned"]);
    expect(model.amendments?.[0].figures.stateExport?.facts).toEqual(amended.new_figures.stateTransactions);
    const html = renderToStaticMarkup(createElement(MonthlyComplianceView, { model }));
    expect(html).toContain("Unassigned");
    expect(html.match(/Export state transactions/g)).toHaveLength(2);
  });

  it("names only current brewery members and keeps audit IDs out of the form", () => {
    const former = { ...basisCorrectionDemo, id: "previous", corrected_by: "former-user", reason: "Verify opening date" };
    const history = toBasisHistory([basisCorrectionDemo, former], [
      { userId: "other-user", name: "Other member" },
      { userId: basisCorrectionDemo.corrected_by, name: "Taylor Reed" },
    ]);
    expect(history.map(row => row.actor)).toEqual(["Taylor Reed", "Former team member"]);
    const html = renderToStaticMarkup(createElement(ReportingBasisView, { basis: null, history, timeZone: DEMO_TIME_ZONE }));
    expect(html).toContain("Taylor Reed");
    expect(html).toContain("Former team member");
    expect(html).toContain(basisCorrectionDemo.reason);
    expect(html).toContain(basisCorrectionDemo.corrected_at);
    expect(html).not.toContain(basisCorrectionDemo.corrected_by);
    expect(html).not.toContain(former.corrected_by);
  });

  it("locks the ordinary field after filing and draws the correction form", () => {
    const initial = { name: "Demo Brewing", timezone: DEMO_TIME_ZONE, ttb: "", phone: "", invoiceAddress: "", booksOpenedOn: "2026-01-01" };
    const correction = renderToStaticMarkup(createElement(ReportingBasisView, { basis: "2026-01-01", history: [], timeZone: DEMO_TIME_ZONE }));
    expect(correction).toContain("Correct reporting basis");
    expect(correction).toContain("Current books opened on");
    expect(correction).toContain("Reporting basis history");
    expect(correction).toContain("Record correction and flag amendments");
    const html = renderToStaticMarkup(createElement(BrewerySettingsFormView, { initial, basisLocked: true }));
    expect(html).toContain("Filed reporting basis");
    const ordinaryDate = html.match(/<button[^>]*aria-describedby="([^"]*booksOpenedOn-help)"[^>]*>/);
    expect(ordinaryDate).not.toBeNull();
    expect(ordinaryDate![0]).toContain('disabled=""');
    expect(html).toContain(`id="${ordinaryDate![1]}"`);
    const beforeFiling = renderToStaticMarkup(createElement(BrewerySettingsFormView, { initial }));
    const editableDate = beforeFiling.match(/<button[^>]*aria-describedby="([^"]*booksOpenedOn-help)"[^>]*>/);
    expect(editableDate).not.toBeNull();
    expect(editableDate![0]).not.toContain('disabled=""');
    expect(beforeFiling).toContain(`id="${editableDate![1]}"`);
  });

  it("says what Record correction and flag amendments still needs", () => {
    expect(reportingBasisReason("2026-01-01", "2026-01-01", "", false)).toBe("Still needed: a changed books opened on date, a correction reason, and the amendment acknowledgement.");
    expect(reportingBasisReason("2026-01-01", "2025-12-01", "Wrong year", false)).toBe("Still needed: the amendment acknowledgement.");
    expect(reportingBasisReason("2026-01-01", "2026-01-01", "Wrong year", true)).toBe("Still needed: a changed books opened on date.");
    expect(reportingBasisReason(null, "", "Wrong year", true)).toBe("Still needed: a changed books opened on date.");
    expect(reportingBasisReason("2026-01-01", "", " ", true)).toBe("Still needed: a correction reason.");
    expect(reportingBasisReason("2026-01-01", "", "Count all history", true)).toBeNull();
    const html = renderToStaticMarkup(createElement(ReportingBasisView, { basis: "2026-01-01", history: [], timeZone: "America/New_York" }));
    expect(html).toContain("Still needed: a changed books opened on date, a correction reason, and the amendment acknowledgement.");
    const locked = renderToStaticMarkup(createElement(ReportingBasisView, { basis: "2026-01-01", history: [], timeZone: "America/New_York", locked: true, onRetry: () => {} }));
    expect(locked).not.toContain("Still needed");
  });

  it("requires a reason and explicit acknowledgement, and freezes uncertain requests for unchanged retry", () => {
    const html = renderToStaticMarkup(createElement(ReportingBasisView, { basis: "2026-01-01", history: [], timeZone: "America/New_York" }));
    expect(html).toMatch(/required=""/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Record correction and flag amendments/);
    const locked = renderToStaticMarkup(createElement(ReportingBasisView, { basis: "2026-01-01", history: [], timeZone: "America/New_York", locked: true, error: "Response uncertain", onRetry: () => {} }));
    expect(locked).toContain("Retry unchanged correction");
    expect(locked).toContain("Response uncertain");
    expect(locked).not.toContain(">Record correction and flag amendments");
    expect(locked).toMatch(/<input[^>]*disabled=""/);
  });

  it("explains a filing invalidated by the new books-opened date", () => {
    const snapshot = structuredClone(monthlyComplianceAmended);
    snapshot.filing!.basis_amendments![0].correction.new_basis = "2026-09-01";
    const model = toMonthlyComplianceViewProps(snapshot);
    expect(model.amendments?.[0].invalidPeriod).toBe(true);
    expect(renderToStaticMarkup(createElement(MonthlyComplianceView, { model }))).toContain("cannot be generated under this basis");
  });
});
