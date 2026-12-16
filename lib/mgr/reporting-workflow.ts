import type { Approval, Filing, License, LossReview, RegistryBrand, Report, ReportingBasisCorrection } from "@/lib/commands/compliance";
import { periodKey } from "@/lib/compliance-period";
import { sentenceCase } from "@/lib/mgr/labels";
import type { WorkflowDecision } from "@/lib/mgr/workflow";

const UNASSIGNED_WARNING = "Some supporting facts have no recorded destination. Review Unassigned; MGR does not infer a state.";
const CLASS_LABEL = { keg: "Kegs", can: "Cans", bottle: "Bottles" } as const;

/** Keep unknown server warnings visible; only the destination note is advisory. */
export function complianceWarning(warning: string): string {
  if (warning === UNASSIGNED_WARNING) return "Some transactions have no recorded destination. Check the Unassigned row; MGR does not guess a state.";
  const unbalanced = /^(keg|can|bottle) does not balance$/.exec(warning)?.[1] as keyof typeof CLASS_LABEL | undefined;
  if (unbalanced) return `${CLASS_LABEL[unbalanced]} do not balance.`;
  const unclassified = /^unclassified movement type (.+)$/.exec(warning)?.[1];
  if (unclassified) return `${sentenceCase(unclassified)} movements have no report column.`;
  return warning;
}

/** The destination warning is advisory; an overlapping snapshot cannot be filed again. */
export function reportFilingReason(report: Report, filings: readonly Filing[] = []): string | null {
  if (!report.figures.balances) {
    const warnings = report.warnings.filter(warning => warning !== UNASSIGNED_WARNING).map(complianceWarning);
    return `Save is off: ${warnings.join(" ") || "The report does not balance."}`;
  }
  const { jurisdiction, periodStart, periodEnd } = report.figures;
  const overlap = filings.find(filing => filing.jurisdiction === jurisdiction && filing.period_start <= periodEnd && filing.period_end >= periodStart);
  if (overlap) return `Save is off: A filed snapshot already covers ${overlap.period_start} through ${overlap.period_end}. Review that snapshot in Compliance; overlapping periods cannot be filed again.`;
  return null;
}

export function reportDecision(report: Report): WorkflowDecision {
  const attention: string[] = [];
  if (report.warnings.includes(UNASSIGNED_WARNING)) attention.push("unassigned_destination");
  if (!report.figures.balances) {
    attention.push("report_does_not_balance");
    return {
      state: "report_unbalanced", attention,
      actions: [{ command: "file_compliance_report", label: "Save filed snapshot", blockedBy: "report_does_not_balance" }],
      recovery: "Resolve the report's blocking warnings in the source records, then generate it again. MGR does not transmit filings.",
    };
  }
  if (report.figures.jurisdiction === "TTB" && periodKey(report.figures.periodStart, report.figures.periodEnd) === null) {
    return {
      state: "invalid_filing_period", attention,
      actions: [{ command: "file_compliance_report", label: "Save filed snapshot", blockedBy: "ttb_calendar_period_required" }],
      recovery: "A TTB filing covers exactly one calendar month, quarter, or year. Generate the complete period before recording the filing.",
    };
  }
  return {
    state: "report_balanced", attention,
    actions: [
      { command: "list_compliance_reports", label: "Check filed snapshots and reporting dates" },
      { command: "file_compliance_report", label: "Save filed snapshot", blockedBy: "filing_context_required" },
    ],
    recovery: "Balanced figures alone do not establish filing eligibility. Check the brewery's current day and reporting basis, and all overlapping snapshots. File externally before recording the filing here.",
  };
}

export function filingState(filing: Pick<Filing, "needs_amendment">): "filed" | "needs_amendment" {
  return filing.needs_amendment ? "needs_amendment" : "filed";
}

export function filingDecision(filing: Filing): WorkflowDecision & { state: "filed" | "needs_amendment" } {
  const state = filingState(filing);
  if (state === "needs_amendment") {
    return {
      state: "needs_amendment", attention: ["reporting_basis_corrected"],
      recovery: "Review the recorded corrected figures and resolve any amended filing outside MGR. The original snapshot and amendment history remain unchanged.",
    };
  }
  return { state: "filed", recovery: "The filed snapshot stays unchanged. MGR does not transmit filings; amendments are handled outside MGR." };
}

export function reportingBooksState(booksOpenedOn: string | null, today: string): "books_unset" | "books_scheduled" | "books_open" {
  if (booksOpenedOn === null) return "books_unset";
  return booksOpenedOn > today ? "books_scheduled" : "books_open";
}

export const FULLY_ALLOCATED_LOSS = "All of this loss has already been reattributed. Existing allocations stay in history.";

export function lossFullyAllocated(loss: Pick<LossReview, "remaining_bbl">): boolean {
  return Number(loss.remaining_bbl) === 0;
}

export function lossReattributionDecision(loss: Pick<LossReview, "remaining_bbl">): WorkflowDecision {
  if (lossFullyAllocated(loss)) {
    return {
      state: "loss_fully_allocated",
      actions: [{ command: "reattribute_loss", label: "Reattribute loss", blockedBy: "no_remaining_loss" }],
      recovery: FULLY_ALLOCATED_LOSS,
    };
  }
  return {
    state: "loss_remaining",
    actions: [{ command: "reattribute_loss", label: "Reattribute loss" }],
    recovery: "Choose an amount and classification; samples also need a destination state. A reattribution posts in the period it is saved and does not change earlier filed snapshots.",
  };
}

/** Without the brewery's day, an expiry date is recorded but not evaluated. */
export function registryExpiry(expiresOn: string | null, today?: string): "no_expiry_recorded" | "expiry_unknown" | "expired" | "current" {
  if (expiresOn === null) return "no_expiry_recorded";
  if (today === undefined) return "expiry_unknown";
  return expiresOn < today ? "expired" : "current";
}

export function brandLabelState(approvals: readonly Pick<Approval, "kind" | "approved_on">[]): "cola_not_on_file" | "cola_date_unknown" | "cola_recorded" {
  let hasCola = false;
  for (const approval of approvals) {
    if (approval.kind !== "cola") continue;
    if (approval.approved_on === null) return "cola_date_unknown";
    hasCola = true;
  }
  return hasCola ? "cola_recorded" : "cola_not_on_file";
}

export function brandLabelDecision(approvals: readonly Pick<Approval, "kind" | "approved_on">[]): WorkflowDecision {
  const state = brandLabelState(approvals);
  if (state === "cola_not_on_file") {
    return { state: "cola_not_on_file", attention: ["cola_not_on_file"], actions: [{ command: "upsert_brand_approval", label: "Add brand approval" }] };
  }
  if (state === "cola_date_unknown") {
    return {
      state: "cola_date_unknown", attention: ["cola_approval_date_missing"],
      actions: [{ command: "upsert_brand_approval", label: "Review brand approval" }],
      recovery: "A saved COLA identifier without an approval date is not a dated approval. Review the official approval before adding the date or label image.",
    };
  }
  return { state: "cola_recorded" };
}

type FilingsResult = { filings: Filing[]; today: string; booksOpenedOn: string | null };
type RegistryResult = { brands: RegistryBrand[]; licenses: License[] };

/** Called only for successful, authorized registered query results. */
export function reportingWorkflow(name: string, data: unknown): WorkflowDecision | undefined {
  switch (name) {
    case "generate_compliance_report":
      return reportDecision(data as Report);
    case "get_loss_review": {
      const losses = data as LossReview[];
      if (losses.length === 0) return { state: "no_cellar_losses" };
      const remaining = losses.some(loss => !lossFullyAllocated(loss));
      if (!remaining) return { state: "losses_fully_allocated", recovery: "All recorded losses in this period have been reattributed. Existing allocations stay in history." };
      return {
        state: "loss_review_available", attention: ["unattributed_cellar_loss"],
        actions: [{ command: "reattribute_loss", label: "Review and reattribute a loss" }],
        recovery: "Choose the loss to review; do not assume remaining loss is a sample, taproom removal, or destruction. Reattributions post in the period they are saved, not the original loss period.",
      };
    }
    case "list_compliance_reports": {
      const result = data as FilingsResult;
      if (result.filings.some(filing => filingState(filing) === "needs_amendment")) {
        return {
          state: "needs_amendment", attention: ["reporting_basis_corrected"],
          actions: [{ command: "list_reporting_basis_corrections", label: "Review reporting basis corrections" }],
          recovery: "Review each flagged period's corrected figures and resolve any amended filing outside MGR. Existing filed snapshots stay unchanged.",
        };
      }
      const state = reportingBooksState(result.booksOpenedOn, result.today);
      if (state === "books_scheduled") return { state, recovery: "Reports begin with the first full period starting on or after the books-opened date. Earlier filed snapshots remain readable." };
      return { state: result.filings.length ? "filed_snapshots" : "no_filed_snapshots", recovery: "Select a reporting period to review. Saving a snapshot records an external filing; MGR does not transmit it." };
    }
    case "list_reporting_basis_corrections": {
      const corrections = data as ReportingBasisCorrection[];
      return {
        state: corrections.length ? "reporting_basis_corrected" : "no_reporting_basis_corrections",
        actions: [{ command: "list_compliance_reports", label: "Review filed periods" }],
        recovery: "Correction history is immutable. Review flagged filed periods and handle amendments outside MGR; changing the basis again does not clear earlier flags.",
      };
    }
    case "get_compliance_registry": {
      const { brands, licenses } = data as RegistryResult;
      const attention: string[] = [];
      let missingCola = false;
      let missingDate = false;
      let unknownExpiry = licenses.some(license => registryExpiry(license.expires_on) === "expiry_unknown");
      for (const brand of brands) {
        const label = brandLabelState(brand.approvals);
        if (label === "cola_not_on_file") missingCola = true;
        if (label === "cola_date_unknown") missingDate = true;
        if (!unknownExpiry) unknownExpiry = brand.registrations.some(registration => registryExpiry(registration.expires_on) === "expiry_unknown");
      }
      if (missingCola) attention.push("cola_not_on_file");
      if (missingDate) attention.push("cola_approval_date_missing");
      if (unknownExpiry) attention.push("expiry_requires_brewery_today");
      return {
        state: attention.length ? "registry_review" : "registry_recorded", attention,
        recovery: "Licenses belong to the brewery; COLAs, formula approvals, and state registrations belong to a brand. Recorded expiry dates require the brewery's current day before judging expiry. A missing record is not proof of a legal requirement or a sales block.",
      };
    }
    default:
      return undefined;
  }
}
