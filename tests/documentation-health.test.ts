import { describe, expect, it } from "vitest";
import { auditResult, renderHealth, type Evidence, type Ticket } from "../scripts/documentation-health";

const now = Date.parse("2026-12-17T10:00:00Z");
const yesterday = "2026-12-16T00:00:00Z";
const run = { id: 88, created_at: yesterday, updated_at: yesterday, head_sha: "a".repeat(40), conclusion: "success", status: "completed" };
function evidence(): Evidence {
  return {
    repo: "org/project", now, tickets: [], maintenance: [],
    runs: { guides: run, api: run, dreaming: run, watch: run },
    audits: ["guides", "api"].map(source => ({ ...run, source, result: "verified" as const })),
  };
}
function issue(number: number, title: string): Ticket {
  return { number, title, createdAt: yesterday, state: "OPEN", timelineItems: { nodes: [], pageInfo: { hasPreviousPage: false } } };
}

describe("documentation health", () => {
  it("requires actual audit and validation steps, not just a green workflow", () => {
    const model = { name: "Maintain customer documentation", conclusion: "success" };
    const validate = { name: "Validate the generated guide", conclusion: "success" };
    const result = (steps: typeof model[], conclusion = "success") => auditResult("guides", conclusion, [{ name: "maintain", conclusion: "success", steps }]);
    expect(result([model, validate])).toBe("verified");
    expect(result([{ ...model, conclusion: "skipped" }, validate])).toBe("skipped");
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
    data.maintenance = [11, 12].map(number => ({ number, headRefName: "documentation/user-guide", mergeCommit: { oid: run.head_sha },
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
