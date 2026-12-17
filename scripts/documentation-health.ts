import { createHash } from "node:crypto";
import { areas, auditSteps, categories, dailyTriageTitle, documentNames, maintenanceBranches, schedule, severity, trackedAlerts, workflows } from "./documentation-health.config";

const day = 86_400_000;
const date = (time: number) => new Date(time).toISOString().slice(0, 16).replace("T", " ") + " UTC";
const age = (now: number, at: string) => Math.floor((now - Date.parse(at)) / day);
const failed = (result: string | null) => ["failure", "timed_out", "startup_failure", "action_required"].includes(result ?? "");

export interface Run {
  id: number;
  created_at: string;
  updated_at: string;
  head_sha: string;
  conclusion: string | null;
  status: string;
  event: string;
  display_title: string;
}
type Step = { name: string; conclusion: string | null };
export type Job = Step & { steps?: Step[] };
export interface Ticket {
  number: number;
  title: string;
  createdAt: string;
  state: "OPEN" | "CLOSED";
  timelineItems: {
    nodes: { __typename: string; createdAt: string; stateReason?: string | null }[];
    pageInfo: { hasPreviousPage: boolean };
  };
}
export interface Maintenance {
  number: number;
  state: "OPEN" | "MERGED";
  isDraft: boolean;
  headRefName: string;
  headRepository: { nameWithOwner: string } | null;
  mergeCommit: { oid: string } | null;
  mergedAt: string | null;
  files?: { nodes: { path: string; additions: number; deletions: number }[] };
}
type AuditResult = "failed" | "skipped" | "incomplete" | "verified";
export interface Evidence {
  repo: string;
  now: number;
  tickets: Ticket[];
  maintenance: Maintenance[];
  coverage: { route: string; href: string | undefined; covered: boolean }[];
  runs: Partial<Record<keyof typeof workflows, Run>>;
  audits: (Run & { source: string; result: AuditResult })[];
}

export function isFullAudit(run: Run): boolean {
  return run.event !== "schedule" || run.display_title !== dailyTriageTitle;
}

export function auditResult(source: keyof typeof auditSteps, conclusion: string | null, jobs: Job[]): AuditResult {
  if (failed(conclusion)) return "failed";
  if (conclusion === "skipped") return "skipped";
  const job = jobs.find(j => j.name === "maintain");
  if (conclusion !== "success" || job?.conclusion !== "success") return "incomplete";
  const results = auditSteps[source].map(name => job.steps?.find(s => s.name === name)?.conclusion);
  if (results.includes("skipped")) return "skipped";
  return results.every(r => r === "success") ? "verified" : "incomplete";
}

// No model prose, issue titles, PR text, branch names or external links flow into Markdown.
function classify(title: string) {
  const alert = trackedAlerts.get(title);
  if (alert) return { level: 2, type: "workflow", area: alert, description: title.startsWith("Dreaming stale") ? "Dreaming is stale" : "Investigate failed workflow" };
  const gap = title.match(/^Docs gap: ([a-z]+) \/ ([a-z]+) \[P([0-4])\]$/);
  if (!gap) return;
  const [, type, key, level] = gap;
  const area = areas.get(key);
  const description = categories.get(type);
  if (area && description) return { level: Number(level), type, area, description };
}

export function maintenanceWindow(previous: string | undefined, now: number) {
  const stamp = previous?.match(/^<!-- reported: (\d{4}-\d\d-\d\dT[\d:.]+Z) -->$/m)?.[1];
  const last = stamp ? Date.parse(stamp) : undefined;
  const week = now - 7 * day;
  return { last, start: Math.min(last ?? week, week) };
}

function nextAudit(now: number): number {
  const next = new Date(now);
  next.setUTCHours(schedule.hourUTC, 0, 0, 0);
  next.setUTCDate(next.getUTCDate() + (schedule.dayUTC - next.getUTCDay() + 7) % 7);
  return next.getTime() > now ? next.getTime() : next.getTime() + 7 * day;
}

function health(levels: number[], latest: Evidence["audits"], { runs, now, coverage }: Evidence) {
  if (levels.includes(0)) return "**Critical** · Dangerous misinformation needs immediate review.";
  if (Object.values(runs).some(r => failed(r.conclusion)) || latest.some(a => a.result === "failed")) {
    return "**Needs Attention** · A documentation workflow failed. Check the run links below.";
  }
  if (levels.some(level => level < 4)) return "**Needs Attention** · Actionable documentation issues remain open.";
  if (coverage.some(route => !route.covered)) return "**Needs Attention** · Structural guide coverage has gaps.";
  if (!coverage.length) return "**Unknown** · Structural guide coverage evidence is missing.";
  if (latest.some(a => age(now, a.created_at) >= schedule.staleDays)) return "**Needs Attention** · A full audit is overdue.";
  if (latest.length < Object.keys(auditSteps).length || latest.some(a => a.result !== "verified")) {
    return "**Unknown** · A full audit is missing, skipped or incomplete. No clean result inferred.";
  }
  if (Object.keys(workflows).some(key => !runs[key as keyof typeof workflows])) return "**Unknown** · Workflow evidence is missing.";
  if (Object.values(runs).some(r => r.conclusion && !["success", "skipped"].includes(r.conclusion))) {
    return "**Unknown** · A workflow did not complete successfully. Check the run links below.";
  }
  return "**Healthy** · Both full audit jobs passed. No actionable tracked issues are open.";
}

export function renderHealth(data: Evidence, previous?: string): string {
  const { repo, now, runs } = data;
  const root = `https://github.com/${repo}`;
  const runUrl = (r: Run) => `${root}/actions/runs/${r.id}`;
  const commit = (sha: string) => `[\`${sha.slice(0, 8)}\`](${root}/commit/${sha})`;
  const findings = data.tickets.flatMap(ticket => {
    const info = classify(ticket.title);
    if (!info) return [];
    const days = age(now, ticket.createdAt);
    const limit = severity[info.level].days;
    return [{ ...ticket, ...info, days, overdue: limit !== null && days >= limit }];
  });
  const open = findings.filter(f => f.state === "OPEN").sort((a, b) => a.level - b.level || a.number - b.number);
  const audits = data.audits.filter(isFullAudit).sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id);
  const latest = [];
  const rows = [];
  for (const source of Object.keys(auditSteps) as (keyof typeof auditSteps)[]) {
    const attempt = audits.find(a => a.source === source);
    const success = audits.find(a => a.source === source && a.result === "verified");
    if (attempt) latest.push(attempt);
    const last = success ? `[${date(Date.parse(success.updated_at))}](${runUrl(success)})` : "Unknown";
    const tried = attempt ? `[${date(Date.parse(attempt.created_at))} · ${attempt.result}](${runUrl(attempt)})` : "Unknown";
    rows.push(`| ${workflows[source].name} | ${last} | ${tried} | ${success ? commit(success.head_sha) : "Unknown"} |`);
  }
  const lines = [
    health(open.map(f => f.level), latest, data), "",
    `Updated ${date(now)} · Next scheduled full audit: **${date(nextAudit(now))}**`, "",
    "| Full audit | Last successful | Last attempted | Audited commit |", "|---|---|---|---|", ...rows, "",
    "Full audits only: weekly and manual runs on the default branch. Daily triage and merge runs do not count.", "",
    "## Guide coverage and gaps", "",
    "Verified task completeness: **Unknown** · A working link does not confirm complete instructions.", "",
  ];
  const missing = open.filter(f => f.type === "missing" || f.type === "customer");
  lines.push(`**${missing.length} outstanding missing or customer-visible documentation gaps** · See linked outstanding issues below.`, "");
  if (!data.coverage.length) lines.push("Structural route coverage: **Unknown** · No route evidence available.", "");
  else {
    lines.push("| Structural route coverage | Linked routes | Coverage |", "|---|---:|---:|");
    for (const portal of [false, true]) {
      const routes = data.coverage.filter(r => (r.route === "/portal" || r.route.startsWith("/portal/")) === portal);
      const count = routes.filter(r => r.covered).length;
      lines.push(`| ${portal ? "Portal" : "Staff"} | ${count}/${routes.length} | ${routes.length ? `${Math.round(count / routes.length * 100)}%` : "Unknown"} |`);
    }
    const gaps = data.coverage.filter(r => !r.covered);
    if (gaps.length) {
      lines.push("", "| Route | Structural gap |", "|---|---|");
      for (const route of gaps) lines.push(`| \`${route.route}\` | ${route.href ? "Broken guide target" : "Unmapped route"} |`);
    } else lines.push("", "No broken or unmapped routes found.");
    lines.push("");
  }
  lines.push("## Documentation health", "", "| Category | Open tickets |", "|---|---:|");
  for (const [key, label] of categories) lines.push(`| ${label} | ${open.filter(f => f.type === key).length} |`);
  lines.push("", "Counts reflect tracked issues, not an assertion that unreported problems do not exist.", "",
    "## Findings by severity", "", "| Severity | Open | New (7d) | Resolved (7d) | Overdue |", "|---|---:|---:|---:|---:|");
  function changes(items: typeof findings, days: number) {
    const start = now - days * day;
    const events = items.flatMap(f => f.timelineItems.nodes).filter(e => Date.parse(e.createdAt) > start);
    const partial = items.some(f => f.timelineItems.pageInfo.hasPreviousPage && Date.parse(f.timelineItems.nodes[0].createdAt) > start);
    return {
      added: items.filter(f => Date.parse(f.createdAt) > start).length,
      fixed: partial ? "Unknown" : events.filter(e => e.__typename === "ClosedEvent" && e.stateReason === "COMPLETED").length,
      reopened: partial ? "Unknown" : events.filter(e => e.__typename === "ReopenedEvent").length,
    };
  }
  severity.forEach(({ name }, level) => {
    const active = open.filter(f => f.level === level);
    const { added, fixed } = changes(findings.filter(f => f.level === level), 7);
    lines.push(`| P${level} · ${name} | ${active.length} | ${added} | ${fixed} | ${active.filter(f => f.overdue).length} |`);
  });
  lines.push("", "## Outstanding issues", "");
  if (!open.length) lines.push("No open tracked issues.");
  else {
    lines.push("| Issue | Description | Affected docs | Discovered | Age | Status |", "|---|---|---|---|---:|---|");
    for (const f of open) {
      const reopened = f.timelineItems.nodes.some(e => e.__typename === "ReopenedEvent");
      lines.push(`| P${f.level} [#${f.number}](${root}/issues/${f.number}) | ${f.description} | ${f.area} | ${f.createdAt.slice(0, 10)} | ${f.days}d | ${reopened ? "Reopened" : "Open"}${f.overdue ? " · overdue" : ""} |`);
    }
  }
  lines.push("", "## Historical trends", "", "| Window | New | Resolved | Reopened | Audit streams verified | Full runs passed |", "|---|---:|---:|---:|---:|---:|");
  for (const days of [7, 30]) {
    const { added, fixed, reopened } = changes(findings, days);
    const attempts = audits.filter(a => age(now, a.created_at) < days);
    const verified = attempts.filter(a => a.result === "verified");
    const coverage = attempts.length ? `${new Set(verified.map(a => a.source)).size}/${Object.keys(auditSteps).length}` : "Insufficient Data";
    const reliability = attempts.length ? `${verified.length}/${attempts.length}` : "Insufficient Data";
    lines.push(`| ${days} days | ${added} | ${fixed} | ${reopened} | ${coverage} | ${reliability} |`);
  }
  lines.push("", "Resolved counts explicit completed closures. Reopens indicate recurrence. Audit-stream coverage counts guide/API streams, not pages. Skipped and incomplete attempts are not passes.", "",
    "## Pending documentation", "", "Pending changes are not published documentation. Line counts describe the diff, not the quality or completeness of the writing.", "");
  const maintenance = data.maintenance.filter(p => p.headRepository?.nameWithOwner.toLowerCase() === repo.toLowerCase() && maintenanceBranches.has(p.headRefName));
  const pending = maintenance.filter(p => p.state === "OPEN").sort((a, b) => a.number - b.number);
  function documentChanges(pr: Maintenance): void {
    const filesUrl = `${root}/pull/${pr.number}/files`;
    if (!pr.files) {
      lines.push(`  - Document change evidence unavailable · [Review diff](${filesUrl})`);
      return;
    }
    const files = pr.files.nodes.filter(f => documentNames.has(f.path));
    if (!files.length) lines.push(`  - No recognized document changes · [Review diff](${filesUrl})`);
    for (const file of files) {
      const anchor = createHash("sha256").update(file.path).digest("hex");
      lines.push(`  - [${documentNames.get(file.path)}](${filesUrl}#diff-${anchor}) · +${file.additions} / −${file.deletions} lines`);
    }
    if (files.length < pr.files.nodes.length) lines.push("  - Other changed files omitted; review the full PR diff.");
  }
  if (!pending.length) lines.push("No open maintenance PRs.");
  for (const pr of pending) {
    lines.push(`- ${pr.isDraft ? "Draft" : "Ready for review"} · [#${pr.number}](${root}/pull/${pr.number}) · ${maintenanceBranches.get(pr.headRefName)}`);
    documentChanges(pr);
  }
  lines.push("", "## Recent maintenance", "");
  const { start, last } = maintenanceWindow(previous, now);
  const merged = maintenance.filter((p): p is Maintenance & { mergedAt: string } => p.state === "MERGED" && p.mergedAt !== null && Date.parse(p.mergedAt) > start)
    .sort((a, b) => b.mergedAt.localeCompare(a.mergedAt));
  lines.push(`Maintenance PRs merged since ${date(start)}.`, "");
  if (last !== undefined) {
    const added = merged.filter(p => Date.parse(p.mergedAt) > last).length;
    lines.push(`**${added} new** since the previous report (${date(last)}).`, "");
  }
  if (!merged.length) lines.push("None recorded.");
  if (merged.length > 5) lines.push(`<details><summary>${merged.length} merged updates</summary>`, "");
  for (const pr of merged) {
    const badge = last !== undefined && Date.parse(pr.mergedAt) > last ? "**New** · " : "";
    lines.push(`- ${badge}${pr.mergedAt.slice(0, 10)} · ${maintenanceBranches.get(pr.headRefName)} · [#${pr.number}](${root}/pull/${pr.number}) · ${pr.mergeCommit ? commit(pr.mergeCommit.oid) : "Unknown commit"}`);
    documentChanges(pr);
  }
  if (merged.length > 5) lines.push("", "</details>");
  lines.push("", "## Workflow status", "", "| Workflow | Latest run | Started |", "|---|---|---|");
  for (const [key, workflow] of Object.entries(workflows)) {
    const r = runs[key as keyof typeof workflows];
    lines.push(r ? `| ${workflow.name} | [${r.conclusion ?? r.status}](${runUrl(r)}) | ${date(Date.parse(r.created_at))} |` : `| ${workflow.name} | [Unknown](${root}/actions/workflows/${workflow.file}) | Unknown |`);
  }
  lines.push("", `<!-- reported: ${new Date(now).toISOString()} -->`);
  return lines.join("\n");
}
