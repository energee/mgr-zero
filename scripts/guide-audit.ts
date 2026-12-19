import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { z } from "zod";
import { guideHrefFor } from "../lib/mgr/guide-anchors";
import { guidePages, headingIds } from "./guide-coverage";
import { guideAreas } from "./documentation-health.config";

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

const review = z.object({ routes: z.array(z.object({
  route: z.string(), task: z.string(), verdict: z.enum(["checked", "corrected", "reported", "incomplete"]),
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
  const requests = new Map<string, { path: string; partial: boolean }>();
  const successful: { path: string; partial: boolean; text: string }[] = [];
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
          requests.set(block.id, { path: relative(process.cwd(), resolve(file_path)), partial: !!offset || !!limit });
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

export function auditEvidence(batch: Batch, messages: Message[], outstanding: Batch["routes"] = []) {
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
    const assessment = !!row?.task.trim() && row.verdict !== "incomplete" && (!!href || row.verdict === "reported");
    if (row?.verdict === "incomplete") incomplete++;
    if (!source) missing.source++;
    if (!guide) missing.guide++;
    if (!assessment) missing.assessment++;
    if (source && guide && assessment) covered++;
    else outstanding.push(assignedRoute);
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

if (import.meta.main) {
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
    const evidence = auditEvidence(batch, takeExecution(), outstanding);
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
    if (!modelSucceeded) throw new Error(`Incomplete ${batch.area} audit: no successful model result`);
    if (!evidence.complete) {
      // Retain only whole, independently evidenced routes. Never splice reads across writers.
      if (mode !== "--allow-retry" || !outstanding.length || assessments.duplicates || assessments.unexpected) {
        throw new Error(`Incomplete ${batch.area} audit: ${covered}/${expected} routes evidenced`);
      }
      plan.unshift({ ...batch, routes: outstanding, retry: true });
      appendFileSync(process.env.GITHUB_OUTPUT!, "retry=true\n");
    }
    // A later writer cannot overwrite findings from an earlier area.
    const findings = ".docs-agent-findings.jsonl";
    if (existsSync(findings)) {
      const lines = readFileSync(findings, "utf8").trim();
      if (lines) appendFileSync(join(process.env.RUNNER_TEMP!, "doc-findings.jsonl"), lines + "\n");
      rmSync(findings);
    }
  }
  writeFileSync(state, JSON.stringify(plan));
  if (plan.length) writeFileSync(".docs-agent-routes.json", JSON.stringify(plan[0]));
}
