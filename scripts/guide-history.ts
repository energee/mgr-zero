import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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
const review = z.object({ reviews: z.array(z.object({
  commit: z.string(), source: z.string(), document: z.string(), task: z.string(),
  verdict: z.enum(["checked", "reported", "incomplete"]), finding: finding.nullable(),
})) });

type Assignment = { commit: string; anchors: string[] };

export function historyFindings(assignments: Assignment[], transcript: ReturnType<typeof auditTranscript>) {
  const { successful, modelSucceeded, result } = transcript;
  const output = review.safeParse(result?.structured_output);
  if (!modelSucceeded || !output.success || !successful.some(read => read.path === checklist && !read.partial)) {
    throw new Error("Historical audit missing successful checklist read or structured result");
  }
  const reads = new Set(successful.map(read => read.path));
  const pending = new Map(assignments.map(change => [change.commit, change.anchors]));
  const findings = [];
  for (const row of output.data.reviews) {
    const anchors = pending.get(row.commit);
    if (!anchors || (anchors.length && !anchors.includes(row.source) && !anchors.includes(row.document)) ||
        !row.task.trim() || row.verdict === "incomplete" ||
        !source.test(row.source) || !reads.has(row.source) || !document.test(row.document) || !reads.has(row.document) ||
        (row.verdict === "reported") !== !!row.finding || (row.finding && !row.finding.detail.trim())) {
      throw new Error("Historical audit requires one evidenced comparison per sampled change");
    }
    pending.delete(row.commit);
    if (row.finding) findings.push(row.finding);
  }
  if (pending.size) throw new Error("Incomplete historical audit");
  return findings;
}

if (import.meta.main) {
  const state = join(process.env.RUNNER_TEMP!, "history-commits.json");
  const summary = process.env.GITHUB_STEP_SUMMARY!;
  if (process.argv[2] === "start") {
    const sample = historySample(Date.now());
    if (sample.length) {
      const assignments = sample.map(({ commit, sources, documents }) => ({
        commit, anchors: [...sources, ...documents].filter(path => existsSync(path)),
      }));
      writeFileSync(state, JSON.stringify(assignments));
      writeFileSync(checklist, JSON.stringify(sample, null, 2));
      const schema = JSON.stringify(z.toJSONSchema(review, { target: "draft-07" }));
      appendFileSync(process.env.GITHUB_OUTPUT!, `history=true\nhistory_args=--json-schema '${schema}'\n`);
    } else {
      appendFileSync(summary, "**Historical audit**: no eligible changes in this window. No comparisons made.\n\n");
    }
  } else {
    const assignments: Assignment[] = JSON.parse(readFileSync(state, "utf8"));
    rmSync(checklist);
    const findings = historyFindings(assignments, auditTranscript(takeExecution()));
    for (const item of findings) appendFileSync(join(process.env.RUNNER_TEMP!, "doc-findings.jsonl"), JSON.stringify(item) + "\n");
    const commits = assignments.map(change => change.commit);
    const report = `Historical audit: reviewed ${commits.length} · findings ${findings.length}`;
    console.log(report);
    appendFileSync(summary, `**${report}** · ${commits.map(sha => `\`${sha.slice(0, 8)}\``).join(", ")}\n\n`);
  }
}
