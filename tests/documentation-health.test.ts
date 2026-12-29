import { describe, expect, it } from "vitest";
import { auditResult, guideCounts, isFullAudit, renderHealth, type Evidence, type Maintenance, type Ticket } from "../scripts/documentation-health";

const now = Date.parse("2026-12-17T10:00:00Z");
const yesterday = "2026-12-16T00:00:00Z";
const run = { id: 88, created_at: yesterday, updated_at: yesterday, head_sha: "a".repeat(40), conclusion: "success", status: "completed",
  event: "schedule", display_title: "Weekly documentation audit" };
function evidence(): Evidence {
  return {
    repo: "org/project", now, tickets: [], maintenance: [],
    coverage: [{ route: "/orders", href: "/docs/staff-guide#orders", covered: true }],
    runs: { guides: run, api: run, dreaming: run, watch: run },
    audits: (["guides", "api"] as const).map(source => ({ ...run, source, result: "verified" as const })),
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
    expect(audits).toContain("| 7 days | 2/2 | `██████████` **100%** · 2/2 |");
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
    expect(report).toContain("| Staff routes linked | `█████░░░░░` **50%** · 1/2 |");
    expect(report).toContain("| Portal routes linked | `░░░░░░░░░░` **0%** · 0/1 |");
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
    expect(report).toContain("**Documentation** · **Unknown** · The latest full audit failed");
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
    const outstanding = report.split("## Outstanding issues")[1];
    expect(outstanding.indexOf("/issues/8")).toBeLessThan(outstanding.indexOf("/issues/10"));
    expect(outstanding.indexOf("/issues/10")).toBeLessThan(outstanding.indexOf("/issues/7"));
    expect(report).toMatch(/P0 .*33%.*1\/3 \| 1 \| 0 \| 1 \|/);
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
    expect(report).toMatch(/P2 .*0\/1 \| 2 \| 1 \| 0 \|/);
    expect(report).toContain("| 7 days | `██████████` 3 | `████` 1 | 1 |");
    expect(report).toContain("/issues/23");
    expect(report).toContain("Reopened");
    expect(report).not.toContain("/issues/22");
  });

  it("separates current documentation from open workflow alerts and recent failed runs", () => {
    const data = evidence();
    data.tickets = [issue(2146, "Doc agent failing: Full guide audit")];
    const report = renderHealth(data);
    expect(report).toContain("**Documentation** · **Healthy**");
    expect(report).toContain("**Automation** · **Needs Attention**");
    expect(report).toContain("P2 [#2146]");
    data.tickets = [];
    data.audits.push({ ...run, source: "guides", result: "failed", id: 11, created_at: "2026-12-15T09:00:00Z" });
    const historical = renderHealth(data);
    expect(historical).toContain("**Automation** · **Needs Attention**");
    expect(historical).toContain("**67%** · 2/3");
    expect(historical.indexOf("[failed](")).toBeLessThan(historical.indexOf("[verified]("));
  });

  it("retains open PR workflow alerts after a later success without exposing arbitrary titles", () => {
    const data = evidence();
    data.tickets = [
      issue(81, "Doc agent failing: Document changes from PR #123"),
      issue(82, "Doc agent failing: Document API changes from PR #124"),
      issue(83, "Doc agent failing: Document changes from PR #125 @other"),
      issue(84, "Doc agent failing: documentation agent / pending corrections"),
      issue(85, "Doc agent failing: http api agent / publication"),
      issue(86, "Doc agent failing: documentation agent / accuracy @other"),
    ];
    const report = renderHealth(data);
    expect(report).toContain("**Automation** · **Needs Attention**");
    expect(report).toContain("/issues/81) | Investigate failed workflow | Customer guides");
    expect(report).toContain("/issues/82) | Investigate failed workflow | HTTP API reference");
    expect(report).toContain("/issues/84) | Investigate failed workflow | Customer guides");
    expect(report).toContain("/issues/85) | Investigate failed workflow | HTTP API reference");
    expect(report).not.toMatch(/issues\/83|issues\/86|@other/);
  });

  it.each([
    ["sales and accuracy", ["Retry outstanding sales routes", "Retry unsupported guide citations"]],
    ["fulfillment", ["Retry outstanding fulfillment routes"]],
    ["batched accuracy", ["Verify retried guide citations"]],
  ] as const)("counts recovered runs rather than retries for %s and includes failed repairs", (_, retries) => {
    const data = evidence();
    const ok = (name: string) => ({ name, conclusion: "success" });
    const steps = ["Verify full guide coverage", "Validate the generated guide", "Verify guide accuracy evidence",
      ...retries, "Repair guide validation failures",
      "Repair guide validation failures one last time"].map(ok);
    data.audits[0].jobs = [{ ...ok("maintain"), steps }, ok("publish")];
    data.audits[1].jobs = [{ ...ok("maintain"), steps: [{ name: "Repair API reference validation failures", conclusion: "skipped" }] }];
    data.audits.push({ ...run, source: "api", result: "failed", id: 12, created_at: "2026-12-06T00:00:00Z",
      jobs: [{ name: "maintain", conclusion: "failure", steps: [{ name: "Repair API reference validation failures", conclusion: "failure" }] }] });
    const report = renderHealth(data);
    expect(report).toContain("| Writer repairs | 2 · Verified | — |");
    expect(report).toContain("| PR publication | Passed | — |");
    const recovery = report.split("Passed after targeted retry")[1];
    expect(recovery).toMatch(/7 days .*1\/1 .*1\/1/);
    expect(recovery).toMatch(/30 days .*1\/1 .*1\/2/);
    expect(renderHealth(evidence())).toContain("| 7 days | Insufficient Data | Insufficient Data |");
  });

  it.each(["queued", "in_progress"])("leaves a %s audit out of reliability and recovery until it finishes", status => {
    const data = evidence();
    data.audits.push({ ...run, source: "guides", id: 92, created_at: "2026-12-17T09:30:00Z",
      status, conclusion: null, result: "incomplete", jobs: [{ name: "maintain", conclusion: null, steps: [
        { name: "Retry outstanding sales routes", conclusion: "success" },
        { name: "Repair guide validation failures", conclusion: null },
      ] }] });
    const report = renderHealth(data);
    expect(report).toContain("[pending](https://github.com/org/project/actions/runs/92");
    expect(report).toContain("09:30 UTC · pending]");
    for (const days of [7, 30]) {
      expect(report).toContain(`| ${days} days | 2/2 | \`██████████\` **100%** · 2/2 |`);
      expect(report).toContain(`| ${days} days | Insufficient Data | Insufficient Data |`);
    }
  });

  it.each(["Verify fulfillment coverage", "Verify fulfillment retry", "Verify administration retry"])("reports a failure in %s after earlier coverage checks succeeded", step => {
    const data = evidence();
    data.audits[0].result = "failed";
    data.audits[0].jobs = [{ name: "maintain", conclusion: "failure", steps: [
      { name: "Verify sales coverage", conclusion: "success" },
      { name: step, conclusion: "failure" },
      { name: "Verify full guide coverage", conclusion: "skipped" },
    ] }];
    const report = renderHealth(data);
    expect(report).toContain("| Audit | **Failed** | — |");
    expect(report).toContain("| PR publication | — | — |");
  });

  it("adds only outstanding comparisons and uses the final accuracy round without copying log text", () => {
    const records = [
      ["Verify historical comparisons", "Historical audit: reviewed 2/3 · findings 0 private"],
      ["Verify historical retry", "Historical audit: reviewed 1/1 · findings 0 private"],
      ["Verify guide accuracy evidence", "Guide accuracy: 1/6 changes verified, 2 corrections (attempt 1 of 3)"],
      ["Verify repaired guide accuracy evidence", "Guide accuracy: 3/5 changes verified, 0 corrections (attempt 2 of 3)"],
      ["Verify retried repaired guide citations", "Guide accuracy retry: 1/2 changes verified, 0 corrections (attempt 2 of 3)"],
      ["Untrusted reviewer", "Historical audit: reviewed 77/77 · findings 0"],
    ];
    const steps = records.map(([name]) => ({ name, conclusion: "success" }));
    const log = records.map(([name, text]) => `maintain\t${name}\t2026-12-16T00:00:01.000Z ${text}`).join("\n");
    const report = renderHealth({ ...evidence(), guideCounts: guideCounts(steps, log) });
    expect(report).toContain("**100%** · 3/3");
    expect(report).toContain("**80%** · 4/5");
    expect(report).not.toMatch(/private|77\/77/);
    expect(guideCounts(steps, log.replace("1/2 changes", "1/4 changes")).accuracy).toBeUndefined();
    expect(guideCounts(steps, log.replace("2/3", "7/3")).history).toBeUndefined();
    expect(guideCounts(steps, `${log}\n${log}`).accuracy).toBeUndefined();
    expect(guideCounts(steps, "").history).toBeUndefined();
  });

  it("matches unlabeled GitHub CLI records only to the verifier's execution window", () => {
    const steps = [
      ["Verify historical comparisons", "23:44:37"],
      ["Verify historical retry", "23:45:12"],
      ["Verify guide accuracy evidence", "23:51:07"],
      ["Require final guide accuracy evidence", "23:57:20"],
    ].map(([name, time]) => ({
      name, conclusion: "success", started_at: `2026-12-17T${time}Z`, completed_at: `2026-12-17T${time}Z`,
    }));
    const log = [
      "23:44:25Z Historical audit: reviewed 66/66 · findings 0",
      "23:44:37.1032653Z Historical audit: reviewed 2/3 · findings 0",
      "23:45:12Z Historical audit: reviewed 1/1 · findings 0",
      "23:51:07Z Guide accuracy: 9/10 changes verified, 1 corrections (attempt 1 of 3)",
      "23:57:20.1850725Z Guide accuracy: 10/10 changes verified, 0 corrections (attempt 3 of 3)",
    ].map(line => `maintain\tUNKNOWN STEP\t2026-12-17T${line}`).join("\n");
    expect(guideCounts(steps, log)).toEqual({ history: [3, 3], accuracy: [10, 10] });
    expect(guideCounts(steps, log.replace("23:57:20", "23:57:21")).accuracy).toBeUndefined();
    expect(guideCounts(steps, log.replace("attempt 3", "attempt 2")).accuracy).toBeUndefined();
    steps[0].completed_at = steps[1].started_at;
    expect(guideCounts(steps, log).history).toBeUndefined();
  });

  it("leaves partial timelines unknown instead of drawing a zero or guessed closure count", () => {
    const ticket = issue(81, "Docs gap: missing / staff [P1]");
    ticket.timelineItems = { nodes: [{ __typename: "ReopenedEvent", createdAt: yesterday }], pageInfo: { hasPreviousPage: true } };
    expect(renderHealth({ ...evidence(), tickets: [ticket] })).toContain("| 30 days | `██████████` 1 | Unknown | Unknown |");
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
