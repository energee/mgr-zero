import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { z } from "zod";
import { areas, categories, severity } from "./documentation-health.config";
import { excerpt } from "./dreaming/collect.mjs";
import { auditTranscript, takeExecution } from "./guide-audit";

const checklist = ".docs-agent-history.json";
const source = /^(?:app\/\((?:app|portal)\)\/|app\/api\/|components\/mgr\/|lib\/).+\.tsx?$/;
const document = /^content\/docs\/.+\.mdx$/;
const windowSize = 32;
const weekMs = 7 * 86400000;
const monday = Date.UTC(1970, 0, 5);

function git(...args: string[]) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 8 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}

// Count commit metadata, but compute file statistics for just one older first-parent window.
export function historySample(now: number) {
  const week = Math.floor((now - monday) / weekMs);
  const before = `--before=${new Date(monday + week * weekMs - 8 * 86400000).toISOString()}`;
  const count = Number(git("rev-list", "--first-parent", "--count", before, "HEAD"));
  if (!count) return [];
  const windows = Math.ceil(count / windowSize);
  const skip = (week % windows) * windowSize;
  const log = git("log", "--first-parent", "--diff-merges=first-parent", "--no-renames", "--numstat",
    "--format=@@%H %s", before, `--skip=${skip}`, `--max-count=${windowSize}`, "HEAD");
  const candidates = log.split(/^@@/m).slice(1).flatMap(entry => {
    const [header, ...lines] = entry.split("\n");
    const files = lines.map(line => line.split("\t")).filter(parts =>
      parts.length === 3 && !parts[2].split("/").some(part => part.startsWith(".env") || part.includes("token")));
    const sources = files.map(parts => parts[2]).filter(path => source.test(path));
    const docs = files.filter(parts => document.test(parts[2])).sort((a, b) => Number(b[1]) - Number(a[1]));
    if (!sources.length && !(Number(docs[0]?.[1]) > 0)) return [];
    const kind = !docs.length ? "code only" : sources.length ? "code and docs" : "docs removal";
    return [{ commit: header.split(" ", 1)[0], subject: excerpt(header.slice(header.indexOf(" ") + 1)), kind,
      sources: sources.slice(0, 10), documents: docs.slice(0, 6).map(parts => parts[2]) }];
  });

  // Include deleted instructions even on documentation-only PRs. Rotate within a window on later visits.
  const turn = Math.floor(week / windows);
  return ["code only", "docs removal", "code and docs"].flatMap(kind => {
    const matches = candidates.filter(candidate => candidate.kind === kind);
    if (!matches.length) return [];
    const candidate = matches[turn % matches.length];
    const changes = [...candidate.documents.slice(0, 1), ...candidate.sources.slice(0, 2)].map(path => {
      const patch = git("--literal-pathspecs", "show", "--format=", "--diff-merges=first-parent",
        "--no-ext-diff", "--no-textconv", "--no-renames", "--unified=0", candidate.commit, "--", path);
      const lines = patch.split("\n").filter(line => /^[+-]/.test(line) && !/^(\+\+\+|---)/.test(line));
      return { path, lines: lines.slice(0, 12).map(excerpt) };
    });
    return [{ ...candidate, changes }];
  });
}

const finding = z.object({
  category: z.enum([...categories.keys()].filter(key => key !== "workflow")), area: z.enum([...areas.keys()]),
  severity: z.enum(severity.map((_, index) => `P${index}`)), detail: z.string(),
});
function review(commits: string[]) {
  return z.object({ reviews: z.array(z.object({
    commit: z.enum(commits), source: z.string(), document: z.string(), task: z.string(),
    verdict: z.enum(["checked", "reported", "incomplete"]), finding: finding.nullable(),
  })) });
}

type Assignment = { commit: string; anchors: string[] };

// A one-sided diff lacks the other half of the comparison. Suggest existing
// counterparts without counting them as changed paths or as successful reads.
function assignment(change: ReturnType<typeof historySample>[number]) {
  const anchors = [...change.sources, ...change.documents].filter(path => existsSync(path));
  const doc = anchors.find(path => document.test(path));
  const area = doc?.match(/^content\/docs\/api\/([a-z-]+)\.mdx$/)?.[1];
  const command = area && `lib/commands/${area}.ts`;
  const implementation = anchors.find(path => source.test(path)) ?? (command && existsSync(command) ? command : null);
  const portal = implementation?.startsWith("app/(portal)/") || implementation === "lib/commands/portal.ts";
  const guide = `content/docs/${portal ? "portal" : "staff"}-guide.mdx`;
  return { ...change, anchors, readFirst: {
    source: implementation, document: doc ?? (existsSync(guide) ? guide : null),
  } };
}

// Match the SDK's workspace-relative paths even when the citation includes
// a local absolute path, section or line range. An outside path stays ../...
function citationPath(citation: string) {
  const file = citation.trim().replace(/(?:#.*|:\d+(?:-\d+)?)$/, "");
  return relative(process.cwd(), resolve(file));
}

export function historyFindings(assignments: Assignment[], transcript: ReturnType<typeof auditTranscript>) {
  const { successful, modelSucceeded, result } = transcript;
  if (!modelSucceeded) throw new Error("Historical audit: unsuccessful model result");
  if (!successful.some(read => read.path === checklist && !read.partial)) throw new Error("Historical audit: missing full checklist read");
  const output = review(assignments.map(change => change.commit)).safeParse(result?.structured_output);
  if (!output.success) throw new Error("Historical audit: invalid structured result or unexpected commit");
  const rows = new Map(output.data.reviews.map(row => [row.commit, row]));
  if (rows.size !== output.data.reviews.length) throw new Error("Historical audit: duplicate commit");
  const reads = new Set(successful.map(read => read.path));
  const findings = [];
  const outstanding = new Map<string, string[]>();
  for (const { commit, anchors } of assignments) {
    const row = rows.get(commit);
    if (!row) {
      outstanding.set(commit, ["missing review"]);
      continue;
    }
    // Retry hints and public counts come only from these fixed labels.
    const missing = [];
    if (!row.task.trim() || row.verdict === "incomplete") missing.push("incomplete task");
    const implementation = citationPath(row.source);
    const doc = citationPath(row.document);
    if (!source.test(implementation)) missing.push("invalid source citation");
    else if (!reads.has(implementation)) missing.push("source read");
    if (!document.test(doc)) missing.push("invalid document citation");
    else if (!reads.has(doc)) missing.push("document read");
    if (anchors.length && !anchors.includes(implementation) && !anchors.includes(doc)) missing.push("changed path");
    if ((row.verdict === "reported") !== !!row.finding || (row.finding && !row.finding.detail.trim())) missing.push("finding mismatch");
    if (missing.length) outstanding.set(commit, missing);
    else if (row.finding) findings.push(row.finding);
  }
  return { findings, outstanding };
}

if (import.meta.main) {
  const state = join(process.env.RUNNER_TEMP!, "history-commits.json");
  const summary = process.env.GITHUB_STEP_SUMMARY!;
  if (process.argv[2] === "start") {
    const sample = historySample(Date.now());
    if (sample.length) {
      const assignments = sample.map(assignment);
      writeFileSync(state, JSON.stringify(assignments));
      writeFileSync(checklist, JSON.stringify(assignments, null, 2));
      const schema = JSON.stringify(z.toJSONSchema(review(sample.map(change => change.commit)), { target: "draft-07" }));
      appendFileSync(process.env.GITHUB_OUTPUT!, `history=true\nhistory_args=--json-schema '${schema}'\n`);
    } else {
      appendFileSync(summary, "**Historical audit**: no eligible changes in this window. No comparisons made.\n\n");
    }
  } else {
    const assignments: Assignment[] = JSON.parse(readFileSync(state, "utf8"));
    rmSync(checklist);
    const { findings, outstanding } = historyFindings(assignments, auditTranscript(takeExecution()));
    for (const item of findings) appendFileSync(join(process.env.RUNNER_TEMP!, "doc-findings.jsonl"), JSON.stringify(item) + "\n");
    const report = `Historical audit: reviewed ${assignments.length - outstanding.size}/${assignments.length} · findings ${findings.length}`;
    const details = assignments.map(({ commit }) => `${commit.slice(0, 8)}: ${outstanding.get(commit)?.join(", ") ?? "verified"}`);
    console.log(report, ...details);
    appendFileSync(summary, `**${report}** · ${details.join(" · ")}\n\n`);
    if (outstanding.size) {
      if (process.argv[2] !== "verify") throw new Error("Historical audit incomplete after retry");
      const retry = assignments.filter(change => outstanding.has(change.commit))
        .map(change => ({ ...change, missing: outstanding.get(change.commit) }));
      writeFileSync(state, JSON.stringify(retry));
      writeFileSync(checklist, JSON.stringify(retry, null, 2));
      appendFileSync(process.env.GITHUB_OUTPUT!, "retry=true\n");
    }
  }
}
