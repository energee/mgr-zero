import { createHash } from "node:crypto";
import { meter } from "./dreaming/pinned.mjs";
import {
  accuracyChecks, accuracySteps, areas, auditStages, auditSteps, categories, dailyTriageTitle,
  documentNames, historyChecks, maintenanceBranches, schedule, severity, targetedRetries, trackedAlertArea, workflows,
} from "./documentation-health.config";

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
type Step = { name: string; conclusion: string | null; started_at?: string | null; completed_at?: string | null };
export type Job = Step & { id?: number; steps?: Step[] };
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
  audits: (Run & { source: keyof typeof auditSteps; result: AuditResult; jobs?: Job[] })[];
  guideCounts?: ReturnType<typeof guideCounts>;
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

type Audit = Evidence["audits"][number];

// The job API supplies conclusions but not counts. Accept only the verifier's
// numeric records, never model output, a previous round or an ambiguous total.
export function guideCounts(steps: Step[], log: string) {
  const records = new Map<string, [number, number] | undefined>();
  const summary = /^maintain\t([^\t\n]+)\t(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.\d+)?Z (Historical audit: reviewed|Guide accuracy(?: retry)?:) (\d+)\/(\d+) (?:· findings \d+|changes verified, \d+ corrections \(attempt ([123]) of 3\))/gm;
  for (const [, printed, time, label, numerator, denominator, round] of log.matchAll(summary)) {
    const historical = label === "Historical audit: reviewed";
    if (historical === Boolean(round)) continue;
    const candidates = historical ? historyChecks : [accuracyChecks[Number(round) - 1][label.includes("retry") ? 1 : 0]];
    let step = printed;
    // gh may report UNKNOWN STEP for an entire job. The jobs API timestamps
    // have second precision, so the verifier can start and end in one second.
    if (printed === "UNKNOWN STEP") {
      const second = `${time}Z`;
      const matches = steps.filter(s => candidates.includes(s.name) && s.conclusion !== "skipped" &&
        s.started_at && s.completed_at && s.started_at <= second && second <= s.completed_at);
      if (matches.length !== 1) continue;
      step = matches[0].name;
    } else if (!candidates.includes(printed)) continue;
    const count = Number(numerator);
    const total = Number(denominator);
    const valid = !records.has(step) && Number.isSafeInteger(total) && total > 0 && count <= total;
    records.set(step, valid ? [count, total] : undefined);
  }
  const ran = (name: string) => steps.some(s => s.name === name && s.conclusion !== "skipped");
  function combined([initial, retry]: string[]): [number, number] | undefined {
    if (!ran(initial)) return;
    const first = records.get(initial);
    if (!first || !ran(retry)) return first;
    const second = records.get(retry);
    if (second && second[1] === first[1] - first[0]) return [first[0] + second[0], first[1]];
  }
  const round = accuracyChecks.findLast(([initial]) => ran(initial));
  return { history: combined(historyChecks), accuracy: round && combined(round) };
}

function maintenanceSteps(audit: Audit) {
  return audit.jobs?.find(j => j.name === "maintain")?.steps ?? [];
}

function pipeline(audit: Audit) {
  const config = auditStages[audit.source];
  const steps = maintenanceSteps(audit).filter(s => s.conclusion !== "skipped");
  const repairs = steps.filter(s => config.repair.includes(s.name));
  const publish = audit.jobs?.find(j => j.name === "publish");
  function status(selected: Step[], required?: string) {
    if (!selected.length) return "—";
    if (selected.some(s => failed(s.conclusion))) return "**Failed**";
    if (required && !selected.some(s => s.name === required)) return "Incomplete";
    return selected.every(s => s.conclusion === "success") ? "Passed" : "Incomplete";
  }
  const coverage = status(steps.filter(s => config.coverage.includes(s.name)),
    audit.source === "guides" ? auditSteps.guides[1] : auditSteps.api[0]);
  const validation = status(steps.filter(s => config.validation.includes(s.name)));
  const accuracy = status(steps.filter(s => accuracySteps.includes(s.name)));
  const repair = repairs.length ? `${repairs.length} · ${audit.result === "verified" ? "Verified" : "Unverified"}` : "—";
  const publication = publish && publish.conclusion !== "skipped" ? status([publish]) : "—";
  return { coverage, validation, accuracy, repair, publication };
}

// No model prose, issue titles, PR text, branch names or external links flow into Markdown.
function classify(title: string) {
  const alert = trackedAlertArea(title);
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

function documentationHealth(levels: number[], latest: Audit[], { now, coverage }: Evidence) {
  if (levels.includes(0)) return "**Critical** · Dangerous misinformation needs immediate review.";
  if (levels.some(level => level < 4)) return "**Needs Attention** · Actionable documentation issues remain open.";
  if (coverage.some(route => !route.covered)) return "**Needs Attention** · Structural guide coverage has gaps.";
  if (!coverage.length) return "**Unknown** · Structural guide coverage evidence is missing.";
  if (latest.some(a => a.result === "failed")) return "**Unknown** · The latest full audit failed for at least one guide or API stream.";
  if (latest.some(a => age(now, a.created_at) >= schedule.staleDays)) return "**Needs Attention** · A full audit is overdue.";
  if (latest.length < Object.keys(auditSteps).length || latest.some(a => a.result !== "verified")) {
    return "**Unknown** · A full audit is missing, skipped or incomplete. No clean result inferred.";
  }
  return "**Healthy** · Both full audits passed. No actionable documentation gaps are open.";
}

function automationHealth(alerts: Ticket[], latest: Audit[], week: Audit[], { now, runs, repo }: Evidence) {
  if (alerts.length) {
    const links = alerts.map(a => `[#${a.number}](https://github.com/${repo}/issues/${a.number})`);
    return `**Needs Attention** · Open workflow ${alerts.length === 1 ? "alert" : "alerts"}: ${links.join(", ")}.`;
  }
  if (Object.values(runs).some(r => failed(r.conclusion)) || latest.some(a => a.result === "failed")) {
    return "**Needs Attention** · A documentation workflow failed.";
  }
  if (latest.some(a => age(now, a.created_at) >= schedule.staleDays)) return "**Needs Attention** · A full audit is overdue.";
  if (latest.length < Object.keys(auditSteps).length || latest.some(a => a.result !== "verified")) {
    return "**Unknown** · Latest full audit evidence is incomplete.";
  }
  if (week.some(a => a.result !== "verified")) return "**Needs Attention** · Not every full run passed this week.";
  if (Object.keys(workflows).some(key => !runs[key as keyof typeof workflows])) return "**Unknown** · Workflow evidence is missing.";
  if (Object.values(runs).some(r => r.conclusion && !["success", "skipped"].includes(r.conclusion))) {
    return "**Unknown** · A workflow did not complete successfully. Check the run links below.";
  }
  return "**Healthy** · No recent full audit failures or open workflow alerts.";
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
  const latest: Audit[] = [];
  const month = audits.filter(a => a.status === "completed" && age(now, a.created_at) < 30);
  const week = month.filter(a => age(now, a.created_at) < 7);
  const outcome = (audit: Audit) => audit.status === "completed" ? audit.result : "pending";
  const alerts = open.filter(f => f.type === "workflow");
  const rows = [];
  for (const source of Object.keys(auditSteps) as (keyof typeof auditSteps)[]) {
    const attempt = audits.find(a => a.source === source);
    const success = audits.find(a => a.source === source && a.result === "verified");
    if (attempt) latest.push(attempt);
    const last = success ? `[${date(Date.parse(success.updated_at))}](${runUrl(success)})` : "Unknown";
    const tried = attempt ? `[${date(Date.parse(attempt.created_at))} · ${outcome(attempt)}](${runUrl(attempt)})` : "Unknown";
    rows.push(`| ${workflows[source].name} | ${last} | ${tried} | ${success ? commit(success.head_sha) : "Unknown"} |`);
  }
  const { history, accuracy } = data.guideCounts ?? {};
  const pipelines = new Map(latest.map(a => [a.source, pipeline(a)]));
  const guide = pipelines.get("guides");
  const api = pipelines.get("api");
  const ratio = (runs: Audit[]) => runs.length ? meter(runs.filter(a => a.result === "verified").length, runs.length) : "Insufficient Data";
  const windows = [{ days: 7, attempts: week }, { days: 30, attempts: month }];
  const lines = [
    `**Documentation** · ${documentationHealth(open.filter(f => f.type !== "workflow").map(f => f.level), latest, data)}`, "",
    `**Automation** · ${automationHealth(alerts, latest, week, data)}`, "",
    `Updated ${date(now)} · Next scheduled full audit: **${date(nextAudit(now))}**`, "",
    "| Guide coverage | Result |", "|---|---|",
  ];
  for (const portal of [false, true]) {
    const routes = data.coverage.filter(r => (r.route === "/portal" || r.route.startsWith("/portal/")) === portal);
    const count = routes.filter(r => r.covered).length;
    lines.push(`| ${portal ? "Portal" : "Staff"} routes linked | ${routes.length ? meter(count, routes.length) : "Unknown"} |`);
  }
  lines.push(`| Historical comparisons | ${history ? meter(...history) : "Unknown"} |`,
    `| Changed instructions · last review | ${accuracy ? meter(...accuracy) : "Unknown"} |`, "",
    "Verified task completeness: **Unknown** · Route links and review evidence do not prove every instruction is correct.", "",
    "| Window | Streams verified | Full runs passed |", "|---|---:|---|");
  for (const { days, attempts } of windows) {
    const streams = new Set(attempts.filter(a => a.result === "verified").map(a => a.source));
    const coverage = attempts.length ? `${streams.size}/${Object.keys(auditSteps).length}` : "Insufficient Data";
    lines.push(`| ${days} days | ${coverage} | ${ratio(attempts)} |`);
  }
  lines.push("", "## Latest full audits", "",
    "| Stage | Guides | API |", "|---|---|---|",
    `| Audit | ${guide?.coverage ?? "Unknown"} | ${api?.coverage ?? "Unknown"} |`,
    `| Validation | ${guide?.validation ?? "Unknown"} | ${api?.validation ?? "Unknown"} |`,
    `| Accuracy | ${guide?.accuracy ?? "Unknown"} | — |`,
    `| Writer repairs | ${guide?.repair ?? "Unknown"} | ${api?.repair ?? "Unknown"} |`,
    `| PR publication | ${guide?.publication ?? "Unknown"} | ${api?.publication ?? "Unknown"} |`, "",
    "A dash means the stage did not run or was not recorded. PR publication is not a merge.", "",
    ...Object.entries(auditStages).map(([source, { label }]) => {
      const history = audits.filter(a => a.source === source).slice(0, 8).reverse();
      const links = history.map(a => `[${outcome(a)}](${runUrl(a)} "${date(Date.parse(a.created_at))}")`);
      return `- **${label}** · ${links.join(" → ") || "Insufficient Data"}`;
    }), "",
    "Up to eight recent runs per stream, oldest first. Weekly and manual runs only; daily triage and merge runs are excluded.", "",
    "| Full audit | Last successful | Last attempted | Audited commit |", "|---|---|---|---|", ...rows, "",
    "## Guide coverage and gaps", "");
  const missing = open.filter(f => f.type === "missing" || f.type === "customer");
  lines.push(`**${missing.length} outstanding missing or customer-visible documentation gaps** · See linked outstanding issues below.`, "");
  if (!data.coverage.length) lines.push("Structural route coverage: **Unknown** · No route evidence available.", "");
  else {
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
    "## Findings by severity", "", "| Severity | Share of open findings | New (7d) | Resolved (7d) | Overdue |", "|---|---|---:|---:|---:|");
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
    lines.push(`| P${level} · ${name} | ${open.length ? meter(active.length, open.length) : "0 open"} | ${added} | ${fixed} | ${active.filter(f => f.overdue).length} |`);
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
  lines.push("", "## Historical trends", "", "| Window | New | Resolved | Reopened |", "|---|---|---|---:|");
  const trends = windows.map(({ days }) => ({ days, ...changes(findings, days) }));
  const peak = Math.max(1, ...trends.flatMap(w => [w.added, typeof w.fixed === "number" ? w.fixed : 0]));
  const bar = (n: number | string) => typeof n === "number" && n > 0 ? `\`${"█".repeat(Math.ceil(10 * n / peak))}\` ${n}` : n;
  for (const { days, added, fixed, reopened } of trends) {
    lines.push(`| ${days} days | ${bar(added)} | ${bar(fixed)} | ${reopened} |`);
  }
  lines.push("", "Bars share one scale. Resolved counts completed closures only. Reopens indicate recurrence.", "",
    "## Automatic recovery", "", "| Window | Passed after targeted retry | Passed after writer repair |", "|---|---|---|");
  for (const { days, attempts } of windows) {
    const retries = attempts.filter(a => maintenanceSteps(a).some(s => s.conclusion !== "skipped" && targetedRetries.includes(s.name)));
    const repairs = attempts.filter(a => maintenanceSteps(a).some(s => s.conclusion !== "skipped" && auditStages[a.source].repair.includes(s.name)));
    lines.push(`| ${days} days | ${ratio(retries)} | ${ratio(repairs)} |`);
  }
  lines.push("",
    "Only finished runs count toward pass rates. Each run counts once per action used, even after multiple rounds. Manual reruns are not automatic retries.", "",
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
