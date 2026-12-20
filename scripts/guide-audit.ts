import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { z } from "zod";
import { guideHrefFor } from "../lib/mgr/guide-anchors";
import { guidePages, headingIds } from "./guide-coverage";
import { areas, categories, guideAreas, severity } from "./documentation-health.config";

type Area = typeof guideAreas[number];

function areaOf(route: string): Area {
  switch (route.split("/")[1]) {
    case "portal": return "portal";
    case "orders": case "customers": case "pricing": return "sales";
    case "pick": case "routes": case "work": case "invoices": return "fulfillment";
    case "beer": case "catalog": case "inventory": case "locations": case "kegs": case "menu": case "transfers": case "taproom": case "replenishment": return "stock";
    case "recipes": case "batches": case "cellar": case "packaging": case "materials": case "vendors": case "purchase-orders": case "planning": case "compliance": return "production";
    default: return "administration"; // New top-level routes must not disappear from the audit.
  }
}

type Batch = {
  area: Area;
  last: boolean;
  retry?: boolean;
  routes: { route: string; pages: string[]; href?: string }[];
};

export function auditPlan(root = "."): Batch[] {
  const batches = new Map<Area, Batch>();
  for (const area of guideAreas) batches.set(area, { area, last: area === guideAreas.at(-1), routes: [] });
  for (const [route, pages] of guidePages(root)) {
    batches.get(areaOf(route))!.routes.push({ route, pages, href: guideHrefFor(route) });
  }
  return [...batches.values()];
}

export const finding = z.object({
  category: z.enum([...categories.keys()].filter(key => key !== "workflow")), area: z.enum([...areas.keys()]),
  severity: z.enum(severity.map((_, index) => `P${index}`)), detail: z.string(),
});
type Finding = z.infer<typeof finding>;

const review = z.object({ routes: z.array(z.object({
  route: z.string(), task: z.string(), verdict: z.enum(["checked", "reported", "incomplete"]),
  findings: z.array(finding),
})) });

// The SDK records a request and its result in different messages. A denied
// request, a search hit or text in the model's answer is not a file read.
type Block = {
  type: string; id?: string; name?: string; input?: { file_path?: string; offset?: number; limit?: number };
  tool_use_id?: string; is_error?: boolean; content?: string | { text?: string }[];
};
type Message = {
  type: string; message?: { content: Block[] | string }; subtype?: string; is_error?: boolean;
  permission_denials?: unknown[]; structured_output?: unknown;
};

// Match citations to the same workspace-relative paths as native Read calls.
// Location suffixes do not change the file; outside paths stay outside.
export function citationPath(citation: string) {
  const file = citation.trim().replace(/(?:#.*|:\d+(?:-\d+)?)$/, "");
  return relative(process.cwd(), resolve(file));
}

export function takeExecution(): Message[] {
  const execution = process.env.EXECUTION_FILE;
  if (!execution) throw new Error("Guide audit execution file unavailable; coverage unknown");
  const messages = readFileSync(execution, "utf8");
  rmSync(execution);
  return JSON.parse(messages);
}

export function auditTranscript(messages: Message[]) {
  type Request = { path: string; partial: boolean; offset?: number; limit?: number };
  const requests = new Map<string, Request>();
  const successful: (Request & { text: string })[] = [];
  let failed = 0;
  const tools = { Read: 0, Grep: 0, Glob: 0, Edit: 0, Write: 0 };
  for (const message of messages) {
    const blocks = message.message?.content;
    if (!Array.isArray(blocks)) continue;
    for (const block of blocks) {
      if (message.type === "assistant" && block.type === "tool_use" && block.name && Object.hasOwn(tools, block.name)) {
        tools[block.name as keyof typeof tools]++;
        if (block.name === "Read" && block.input?.file_path && block.id) {
          const { file_path, offset, limit } = block.input;
          if (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0)) continue;
          if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) continue;
          // Native Read treats zero as the beginning, just like an omitted offset.
          requests.set(block.id, { path: relative(process.cwd(), resolve(file_path)), partial: !!offset || !!limit, offset: offset || undefined, limit });
        }
      }
      if (message.type !== "user" || block.type !== "tool_result" || !block.tool_use_id) continue;
      const request = requests.get(block.tool_use_id);
      if (!request) continue;
      if (block.is_error || !block.content) {
        failed++;
        continue;
      }
      const text = typeof block.content === "string" ? block.content : block.content.map(part => part.text).join("\n");
      if (text.trim()) successful.push({ ...request, text });
    }
  }
  const result = messages.findLast(message => message.type === "result");
  const modelSucceeded = result?.subtype === "success" && result.is_error === false;
  return { successful, failed, tools, result, modelSucceeded };
}

export function auditEvidence(batch: Batch, messages: Message[], outstanding: Batch["routes"] = [], findings: Finding[] = []) {
  const { successful, failed, tools, result, modelSucceeded } = auditTranscript(messages);
  const guidePath = batch.area === "portal" ? "content/docs/portal-guide.mdx" : "content/docs/staff-guide.mdx";
  const assigned = new Set(batch.routes.flatMap(row => row.pages));
  const reads = { checklist: 0, fullPage: 0, partialPage: 0, guide: 0, failed };
  const pagesRead = new Set<string>();
  const sections = new Set<string>();
  for (const { path, text, partial } of successful) {
    if (path === ".docs-agent-routes.json") reads.checklist++;
    if (path === guidePath) {
      reads.guide++;
      // Do not count links, a bare heading at the end of a chunk, or the SDK's safety reminder.
      const lines = text.split("<system-reminder>", 1)[0].replace(/^[ \t]*\d+[→\t]/gm, "").trimEnd();
      const end = lines.lastIndexOf("\n");
      if (end > 0) {
        for (const id of headingIds(lines.slice(0, end))) sections.add(id);
      }
    } else if (assigned.has(path)) {
      if (partial) reads.partialPage++;
      else {
        reads.fullPage++;
        pagesRead.add(path);
      }
    }
  }
  const output = review.safeParse(result?.structured_output);
  const rows = output.success ? output.data.routes : [];
  const reviewed = new Map(rows.map(row => [row.route, row]));
  const duplicates = rows.length - reviewed.size;
  const missing = { source: 0, guide: 0, assessment: 0 };
  let covered = 0;
  let incomplete = 0;
  // Count independently: one route can lack all three kinds of evidence.
  for (const assignedRoute of batch.routes) {
    const { route, pages, href } = assignedRoute;
    const row = reviewed.get(route);
    reviewed.delete(route);
    const source = pages.every(page => pagesRead.has(page));
    const guide = href ? sections.has(href.split("#")[1]) : sections.size > 0;
    const assessment = row !== undefined && !!row.task.trim() && row.verdict !== "incomplete" && (!!href || row.verdict === "reported")
      && (row.verdict === "reported") === (row.findings.length > 0) && row.findings.every(item => item.detail.trim());
    if (row?.verdict === "incomplete") incomplete++;
    if (!source) missing.source++;
    if (!guide) missing.guide++;
    if (!assessment) missing.assessment++;
    if (source && guide && assessment) {
      covered++;
      findings.push(...row.findings);
    } else outstanding.push(assignedRoute);
  }
  const expected = batch.routes.length;
  const complete = modelSucceeded && expected > 0 && covered === expected && rows.length === expected;
  // Only trusted labels, counts and booleans may leave the runner.
  const status = result?.structured_output == null ? "absent" : "invalid";
  const assessments = {
    status: output.success ? "valid" : status, rows: rows.length,
    incomplete, duplicates, unexpected: reviewed.size,
  };
  const denials = Array.isArray(result?.permission_denials) ? result.permission_denials.length : null;
  return { area: batch.area, covered, expected, complete, missing, assessments, reads, tools, denials, modelSucceeded };
}

// Select one complete task, not a prefix of a model-written diff. All other
// observations stay in the original findings artifact or the issue backlog.
function propose() {
  const file = join(process.env.RUNNER_TEMP!, "doc-findings.jsonl");
  const backlog = "docs-backlog.json";
  const tasks: Finding[] = [];
  const daily = existsSync(backlog);
  if (daily) {
    const ticket = finding.omit({ detail: true }).extend({ details: z.array(z.string()) });
    const tickets = z.array(ticket).parse(JSON.parse(readFileSync(backlog, "utf8")));
    for (const { details, ...item } of tickets) {
      for (const detail of details.length ? details : [""]) tasks.push({ ...item, detail });
    }
  } else if (existsSync(file)) {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (line.trim()) tasks.push(finding.parse(JSON.parse(line)));
    }
  }
  const eligible = tasks.filter(item => item.area !== "api" && item.severity !== "P4");
  eligible.sort((a, b) => a.severity.localeCompare(b.severity));
  // Full audits lead with urgent work. Daily runs rotate through the whole
  // backlog so a single unresolved ticket can't block every other proposal.
  const pool = daily ? eligible : eligible.filter(item => item.severity === eligible[0].severity);
  const run = z.coerce.number().int().positive().parse(process.env.GITHUB_RUN_NUMBER);
  const selected = pool.length ? [pool[(run - 1) % pool.length]] : [];
  writeFileSync(backlog, JSON.stringify(selected));
  const summary = `Guide proposal: ${selected.length} task selected from ${eligible.length} actionable observations.`;
  console.log(summary);
  appendFileSync(process.env.GITHUB_STEP_SUMMARY!, `${summary}\n\n`);
}

if (import.meta.main && process.argv[2] === "propose") {
  propose();
} else if (import.meta.main) {
  const action = process.argv[2];
  const state = join(process.env.RUNNER_TEMP!, "guide-batches.json");
  const plan: Batch[] = action === "start" ? auditPlan() : JSON.parse(readFileSync(state, "utf8"));
  if (action === "start") {
    // Claude Code's --json-schema validator rejects Zod's default 2020-12 dialect.
    const schema = JSON.stringify(z.toJSONSchema(review, { target: "draft-07" }));
    appendFileSync(process.env.GITHUB_OUTPUT!, `full=true\nargs=--json-schema '${schema}'\n`);
  } else {
    const batch = plan.shift();
    if (!batch || batch.area !== action) throw new Error("Missing or out-of-order guide audit");
    const mode = process.argv[3];
    if (!!batch.retry !== (mode === "--retry")) throw new Error("Unexpected guide audit retry");
    const outstanding: Batch["routes"] = [];
    const findings: Finding[] = [];
    const evidence = auditEvidence(batch, takeExecution(), outstanding, findings);
    const { tools, denials, covered, expected, missing, reads, assessments, modelSucceeded } = evidence;
    console.log("Guide audit evidence:", JSON.stringify(evidence));
    const summary = [
      `**${batch.area}${batch.retry ? " retry" : ""}**: ${covered}/${expected} routes · Model: ${modelSucceeded ? "succeeded" : "failed or incomplete"} · Permission denials: ${denials ?? "unknown"}`,
      `Missing evidence (routes, overlapping): source ${missing.source}, guide ${missing.guide}, assessment ${missing.assessment}`,
      `Read results: ${reads.checklist} checklist, ${reads.fullPage} full page, ${reads.partialPage} partial page, ${reads.guide} guide, ${reads.failed} failed`,
      `Assessments: ${assessments.status} · ${assessments.rows} rows, ${assessments.incomplete} incomplete, ${assessments.duplicates} duplicate, ${assessments.unexpected} unexpected`,
      Object.entries(tools).map(([name, count]) => `${name}: ${count}`).join(", "),
    ];
    appendFileSync(process.env.GITHUB_STEP_SUMMARY!, summary.join("  \n") + "\n\n");
    // Keep independently evidenced gaps even when the batch cannot advance.
    for (const item of findings) appendFileSync(join(process.env.RUNNER_TEMP!, "doc-findings.jsonl"), JSON.stringify(item) + "\n");
    if (!modelSucceeded) throw new Error(`Incomplete ${batch.area} audit: no successful model result`);
    if (!evidence.complete) {
      if (mode !== "--allow-retry" || !outstanding.length || assessments.duplicates || assessments.unexpected) {
        throw new Error(`Incomplete ${batch.area} audit: ${covered}/${expected} routes evidenced`);
      }
      plan.unshift({ ...batch, routes: outstanding, retry: true });
      appendFileSync(process.env.GITHUB_OUTPUT!, "retry=true\n");
    }
  }
  writeFileSync(state, JSON.stringify(plan));
  if (plan.length) writeFileSync(".docs-agent-routes.json", JSON.stringify(plan[0]));
}
