import { describe, expect, it } from "vitest";
import { auditResult, isFullAudit, renderHealth, type Evidence, type Maintenance, type Ticket } from "../scripts/documentation-health";

const now = Date.parse("2026-12-17T10:00:00Z");
const yesterday = "2026-12-16T00:00:00Z";
const run = { id: 88, created_at: yesterday, updated_at: yesterday, head_sha: "a".repeat(40), conclusion: "success", status: "completed",
  event: "schedule", display_title: "Weekly documentation audit" };
function evidence(): Evidence {
  return {
    repo: "org/project", now, tickets: [], maintenance: [],
    coverage: [{ route: "/orders", href: "/docs/staff-guide#orders", covered: true }],
    runs: { guides: run, api: run, dreaming: run, watch: run },
    audits: ["guides", "api"].map(source => ({ ...run, source, result: "verified" as const })),
  };
}
function maintenance(number: number, state: "OPEN" | "MERGED" = "MERGED"): Maintenance {
  return { number, state, isDraft: false, headRefName: "documentation/user-guide", headRepository: { nameWithOwner: "org/project" },
    mergeCommit: state === "MERGED" ? { oid: run.head_sha } : null, mergedAt: state === "MERGED" ? yesterday : null,
    files: { nodes: [{ path: "content/docs/staff-guide.mdx", additions: 12, deletions: 3 }] } };
}
function issue(number: number, title: string): Ticket {
  return { number, title, createdAt: yesterday, state: "OPEN", timelineItems: { nodes: [], pageInfo: { hasPreviousPage: false } } };
}

describe("documentation health", () => {
  it("separates scheduled daily triage from full audits without hiding workflow status", () => {
    const triage = { ...run, id: 99, created_at: "2026-12-17T09:00:00Z", display_title: "Daily documentation triage" };
    expect(isFullAudit(triage)).toBe(false);
    expect(isFullAudit({ ...triage, event: "workflow_dispatch" })).toBe(true);
    expect(isFullAudit({ ...triage, display_title: "Weekly documentation audit" })).toBe(true);
    const data = evidence();
    data.runs.guides = triage;
    data.audits.push({ ...triage, source: "guides", result: "verified" });
    const report = renderHealth(data);
    const audits = report.split("## Workflow status")[0];
    expect(audits).not.toContain("/actions/runs/99");
    expect(audits).toContain("| 7 days | 0 | 0 | 0 | 2/2 | 2/2 |");
    expect(report.split("## Workflow status")[1]).toContain("/actions/runs/99");
    data.audits = [{ ...triage, source: "guides", result: "verified" }];
    expect(renderHealth(data)).toContain("**Unknown**");
  });

  it("highlights missing customer documentation separately from structural route links", () => {
    const data = evidence();
    data.tickets = [issue(31, "Docs gap: missing / staff [P2]"), issue(32, "Docs gap: customer / portal [P1]")];
    data.coverage.push({ route: "/portal/orders/[id]", href: "/docs/portal-guide#missing", covered: false },
      { route: "/new-screen", href: undefined, covered: false });
    const report = renderHealth(data);
    expect(report).toContain("**2 outstanding missing or customer-visible documentation gaps**");
    expect(report).toContain("| Staff | 1/2 | 50% |");
    expect(report).toContain("| Portal | 0/1 | 0% |");
    expect(report).toContain("`/portal/orders/[id]` | Broken guide target");
    expect(report).toContain("`/new-screen` | Unmapped route");
    expect(report).toContain("Verified task completeness: **Unknown**");
    expect(report).toContain("/issues/31");
    expect(report).toContain("/issues/32");
  });

  it("does not infer coverage or completed writing from missing data", () => {
    const data = evidence();
    data.coverage = [];
    data.maintenance = [{ ...maintenance(41), files: undefined }];
    const report = renderHealth(data);
    expect(report).toContain("Structural route coverage: **Unknown**");
    expect(report).toContain("Document change evidence unavailable");
    expect(report).not.toContain("+0 / −0");
    data.coverage = [{ route: "/new-screen", href: undefined, covered: false }];
    expect(renderHealth(data)).toContain("**Needs Attention**");
  });

  it("shows draft and ready pending work apart from merged writing using per-document diffs", () => {
    const data = evidence();
    data.maintenance = [
      { ...maintenance(51, "OPEN"), isDraft: true },
      { ...maintenance(52, "OPEN"), headRefName: "docs/http-api",
        files: { nodes: [{ path: "content/docs/api/orders.mdx", additions: 6, deletions: 2 }] } },
      { ...maintenance(53), headRefName: "docs/http-api",
        files: { nodes: [{ path: "content/docs/api/orders.mdx", additions: 4, deletions: 1 },
          { path: "content/docs/staff-guide.mdx", additions: 12, deletions: 3 }] } },
      { ...maintenance(54), headRepository: { nameWithOwner: "external/project" } },
      { ...maintenance(55), headRefName: "untrusted-branch" },
      { ...maintenance(56), headRepository: null },
    ];
    const report = renderHealth(data);
    const pending = report.split("## Pending documentation")[1].split("## Recent maintenance")[0];
    const merged = report.split("## Recent maintenance")[1].split("## Workflow status")[0];
    expect(pending).toContain("Draft · [#51]");
    expect(pending).toContain("Ready for review · [#52]");
    expect(pending).toContain("HTTP API · Orders");
    expect(pending).toContain("+6 / −2");
    expect(pending).not.toContain("/pull/53");
    expect(merged).toContain("/pull/53");
    expect(merged).not.toContain("/pull/51");
    expect(merged).toContain("Staff guide");
    expect(merged).toContain("HTTP API · Orders");
    expect(merged).toContain("+4 / −1");
    expect(merged).toMatch(/pull\/53\/files#diff-[a-f0-9]{64}/);
    expect(merged).toContain("+12 / −3");
    expect(report).toMatch(/pull\/51\/files#diff-[a-f0-9]{64}/);
    expect(report).toMatch(/pull\/52\/files#diff-[a-f0-9]{64}/);
    expect(report).not.toMatch(/\/pull\/5[456]/);
    expect(report).toContain("Pending changes are not published documentation");
  });

  it("never renders PR prose or unrecognized file names as dashboard text", () => {
    const data = evidence();
    data.maintenance = [{ ...maintenance(61), title: "@attack", body: "model says everything is complete",
      files: { nodes: [{ path: "content/docs/api/[evil](https://evil.test).mdx", additions: 99, deletions: 0 }] } } as Maintenance];
    const report = renderHealth(data);
    expect(report).not.toContain("@attack");
    expect(report).not.toContain("model says");
    expect(report).not.toContain("evil.test");
    expect(report).toContain("No recognized document changes");
    expect(report).toContain("/pull/61/files");
  });

  it("requires actual audit and validation steps, not just a green workflow", () => {
    const model = { name: "Maintain customer documentation", conclusion: "success" };
    const validate = { name: "Validate the generated guide", conclusion: "success" };
    const result = (steps: typeof model[], conclusion = "success") => auditResult("guides", conclusion, [{ name: "maintain", conclusion: "success", steps }]);
    const coverage = { name: "Verify full guide coverage", conclusion: "success" };
    expect(result([model, validate])).toBe("incomplete");
    expect(result([model, coverage, validate])).toBe("verified");
    expect(result([model, { ...coverage, conclusion: "skipped" }, validate])).toBe("skipped");
    expect(result([{ ...model, conclusion: "skipped" }, coverage, validate])).toBe("skipped");
    expect(result([model])).toBe("incomplete");
    expect(result([model, validate], "failure")).toBe("failed");
    expect(result([model, validate], "cancelled")).toBe("incomplete");
  });

  it("keeps the last verified SHA when a newer attempt fails and links the failure", () => {
    const data = evidence();
    expect(renderHealth(data)).toContain("**Healthy**");
    data.audits.push({ ...run, id: 90, source: "guides", result: "failed", head_sha: "b".repeat(40), created_at: "2026-12-17T04:00:00Z" });
    const report = renderHealth(data);
    expect(report).toContain("**Needs Attention**");
    expect(report).toContain("/actions/runs/90");
    expect(report).toContain(`/commit/${run.head_sha}`);
    expect(report).not.toContain("/commit/bbbbb");
  });

  it("shows unknown or insufficient evidence for missing, partial, skipped and stale audits", () => {
    const data = evidence();
    data.audits = [];
    expect(renderHealth(data)).toContain("**Unknown**");
    expect(renderHealth(data)).toContain("Insufficient Data");
    data.audits = evidence().audits;
    data.audits[0].result = "skipped";
    expect(renderHealth(data)).toContain("**Unknown**");
    data.audits[0].result = "incomplete";
    expect(renderHealth(data)).not.toContain("**Healthy**");
    data.audits = evidence().audits;
    data.now += 10 * 86400000;
    expect(renderHealth(data)).toContain("**Needs Attention**");
  });

  it("does not report a cancelled merge workflow as healthy even after a successful full audit", () => {
    const data = evidence();
    data.runs.api = { ...run, conclusion: "cancelled" };
    expect(renderHealth(data)).toContain("**Unknown**");
  });

  it("orders actionable issues, counts overdue tickets, and excludes arbitrary titles and model text", () => {
    const data = evidence();
    data.tickets = [issue(7, "Docs gap: link / staff [P3]"), issue(8, "Docs gap: contradiction / portal [P0]"),
      issue(9, "Docs gap: api / @steal-secrets [P0]"), issue(10, "Doc agent failing: http api agent")];
    const report = renderHealth(data);
    expect(report).toContain("**Critical**");
    expect(report).toContain("/issues/8");
    expect(report.indexOf("/issues/8")).toBeLessThan(report.indexOf("/issues/10"));
    expect(report.indexOf("/issues/10")).toBeLessThan(report.indexOf("/issues/7"));
    expect(report).toMatch(/P0 .*\| 1 \| 1 \| 0 \| 1 \|/);
    expect(report).not.toContain("steal-secrets");
  });

  it("counts explicit completed closures, not dismissals, and shows a reopened issue as recurring", () => {
    const data = evidence();
    const fixed = issue(21, "Docs gap: outdated / operations [P2]");
    fixed.state = "CLOSED";
    fixed.timelineItems.nodes.push({ __typename: "ClosedEvent", stateReason: "COMPLETED", createdAt: yesterday });
    const dismissed = issue(22, fixed.title);
    dismissed.state = "CLOSED";
    dismissed.timelineItems.nodes.push({ __typename: "ClosedEvent", stateReason: "NOT_PLANNED", createdAt: yesterday });
    const recurring = issue(23, "Docs gap: api / api [P1]");
    recurring.timelineItems.nodes.push({ __typename: "ReopenedEvent", createdAt: yesterday });
    data.tickets = [fixed, dismissed, recurring];
    const report = renderHealth(data);
    expect(report).toMatch(/P2 .*\| 0 \| 2 \| 1 \| 0 \|/);
    expect(report).toContain("/issues/23");
    expect(report).toContain("Reopened");
    expect(report).not.toContain("/issues/22");
  });

  it("retains a week of maintenance across refreshes but flags only newly merged work", () => {
    const data = evidence();
    data.maintenance = [11, 12].map(number => ({ ...maintenance(number),
      mergedAt: number === 11 ? "2026-12-16T05:00:00Z" : "2026-12-17T08:30:00Z" }));
    const previous = renderHealth({ ...data, now: Date.parse("2026-12-17T08:00:00Z") });
    const next = renderHealth(data, previous);
    expect(next).toContain("/pull/11");
    expect(next).toContain("**1 new**");
    expect(next).toMatch(/\*\*New\*\*.*\/pull\/12/);
    const refreshed = renderHealth({ ...data, now: now + 60000 }, next);
    expect(refreshed).toContain("**0 new**");
    expect(refreshed).toContain("/pull/12");
    const later = renderHealth({ ...data, now: now + 8 * 86400000 }, refreshed);
    expect(later).not.toContain("/pull/12");
    data.maintenance.push({ ...data.maintenance[0], number: 13, mergedAt: "2026-12-17T11:00:00Z" });
    expect(renderHealth({ ...data, now: now + 8 * 86400000 }, refreshed)).toContain("/pull/13");
    expect(next).toContain("2026-12-21 10:00 UTC");
    expect(next).toContain("/commit/aaaaaaaa");
  });
});
