import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { auditTranscript, citationPath, takeExecution } from "./guide-audit";

const checklist = ".docs-guide-review.json";
const review = z.object({ reviews: z.array(z.object({
  id: z.number().int(), verdict: z.enum(["accurate", "incorrect", "incomplete"]),
  evidence: z.array(z.object({ path: z.string(), quote: z.string() })), correction: z.string(),
})) });

type Change = { id: number; path: string };

// Compare to the prepared tree, not HEAD: earlier contributions to the rolling PR
// are not new instructions. A deletion needs review just as much as an addition.
function prepare(baseline: string) {
  const diff = (...args: string[]) => execFileSync("git", ["--literal-pathspecs", "diff", "--cached", "--no-renames",
    "--no-ext-diff", "--no-textconv", "--no-color", baseline, ...args], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  const changes = [];
  for (const path of diff("--name-only", "-z").split("\0").filter(Boolean)) {
    const hunks = diff("--unified=0", "--", path).split(/^(?=@@ -\d)/m).slice(1);
    if (!hunks.length) throw new Error("Expected a textual documentation change");
    for (const hunk of hunks) changes.push({ id: changes.length + 1, path, diff: hunk.split("\n") });
  }
  writeFileSync(checklist, JSON.stringify(changes, null, 2), { flag: "wx" });
  const schema = JSON.stringify(z.toJSONSchema(review, { target: "draft-07" }));
  appendFileSync(process.env.GITHUB_OUTPUT!, `review_args=--json-schema '${schema}'\n`);
}

export function accuracyFindings(changes: Change[], transcript: ReturnType<typeof auditTranscript>) {
  const { successful, result, modelSucceeded } = transcript;
  if (!modelSucceeded) throw new Error("Guide accuracy: unsuccessful model result");
  if (!successful.some(read => read.path === checklist && !read.partial)) throw new Error("Guide accuracy: missing full checklist read");
  const output = review.safeParse(result?.structured_output);
  if (!output.success) throw new Error("Guide accuracy: invalid structured review");
  const rows = new Map(output.data.reviews.map(row => [row.id, row]));
  if (rows.size !== output.data.reviews.length) throw new Error("Guide accuracy: duplicate review");
  const findings = [];
  const outstanding = new Map<number, { missing: string[]; evidence: { path: string; quote: string }[] }>();
  for (const { id, path } of changes) {
    const row = rows.get(id);
    if (!row) continue;
    rows.delete(id);
    if (row.verdict === "incomplete") throw new Error(`Guide accuracy: incomplete review of change ${id}`);
    const missing = new Set<string>();
    const sources = row.evidence.map(item => citationPath(item.path));
    if (!sources.length) missing.add("missing evidence");
    const guide = /^content\/docs\/(staff|portal)-guide\.mdx$/.test(path);
    if (guide && !sources.some(source => /^(app|components)\/.+\.tsx$/.test(source))) {
      missing.add("missing rendering component");
    }
    for (const [index, source] of sources.entries()) {
      const quote = row.evidence[index].quote.trim();
      if (!source || source === path || source === checklist || source === ".." || source.startsWith("../")) {
        missing.add("invalid source path");
      } else if (!successful.some(read => read.path === source)) {
        missing.add("missing source read");
      } else if (quote.length < 8 || !successful.some(read =>
        read.path === source && read.text.split("<system-reminder>", 1)[0].includes(quote))) {
        missing.add("quote mismatch");
      }
    }
    if (missing.size) {
      outstanding.set(id, { missing: [...missing], evidence: row.evidence });
    } else if (row.verdict === "incorrect") {
      if (!row.correction.trim()) throw new Error(`Guide accuracy: missing correction for change ${id}`);
      findings.push({ path, id, sources, correction: row.correction.slice(0, 800) });
    }
  }
  if (rows.size) throw new Error("Guide accuracy: unexpected review");
  if (!changes.length || output.data.reviews.length !== changes.length) throw new Error("Guide accuracy: missing review");
  return { findings, outstanding };
}

// Treat first-pass citations only as leads. Never forward model text or
// resolve a model path on disk. Read regular source blobs from the index.
function retryTargets() {
  const index = execFileSync("git", ["ls-files", "--stage", "-z", "--", "app", "components", "lib"], { encoding: "utf8" });
  const blobs = new Map<string, string>();
  for (const entry of index.split("\0")) {
    const match = entry.match(/^100644 ([a-f0-9]+) 0\t((?:app|components|lib)\/.+\.tsx?)$/);
    if (match && !/token|secret|credential/i.test(match[2])) blobs.set(match[2], match[1]);
  }
  const files = new Map<string, string[]>();
  return (evidence: { path: string; quote: string }[]) => {
    const targets = new Map<string, Set<number>>();
    for (const { path, quote } of evidence) {
      const source = citationPath(path);
      const blob = blobs.get(source);
      if (!blob) continue;
      let lines = files.get(source);
      if (!lines) {
        lines = execFileSync("git", ["cat-file", "blob", blob], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 }).split("\n");
        files.set(source, lines);
      }
      const locations = targets.get(source) ?? new Set<number>();
      targets.set(source, locations);
      const text = quote.trim();
      if (text.length < 8) continue;
      const line = lines.findIndex(value => value.includes(text));
      if (line >= 0) locations.add(line + 1);
    }
    return Array.from(targets, ([path, lines]) => ({ path, lines: [...lines] }));
  };
}

function verify(attempt: string, retry: boolean) {
  const state = join(process.env.RUNNER_TEMP!, `accuracy-${attempt}.json`);
  const changes: Change[] = JSON.parse(readFileSync(checklist, "utf8"));
  rmSync(checklist);
  const { findings, outstanding } = accuracyFindings(changes, auditTranscript(takeExecution()));
  const report = `Guide accuracy${retry ? " retry" : ""}: ${changes.length - outstanding.size}/${changes.length} changes verified, ${findings.length} corrections (attempt ${Number(attempt) + 1} of 3)`;
  const gaps = [...outstanding].map(([id, { missing }]) => `Change ${id}: ${missing.join(", ")}`);
  console.log(report, ...gaps);
  appendFileSync(process.env.GITHUB_STEP_SUMMARY!, [`**${report}**`, ...gaps].join("  \n") + "\n\n");

  // Reassess whole changes with fresh reads. Carry forward only verified
  // corrections, never partial evidence or the previous reviewer's verdict.
  if (outstanding.size) {
    if (retry) throw new Error("Guide accuracy evidence incomplete after retry. No patch published.");
    const locate = retryTargets();
    const remaining = changes.flatMap(change => {
      const gap = outstanding.get(change.id);
      return gap ? [{ ...change, missing: gap.missing, readFirst: locate(gap.evidence) }] : [];
    });
    writeFileSync(state, JSON.stringify(findings), { flag: "wx" });
    writeFileSync(checklist, JSON.stringify(remaining, null, 2), { flag: "wx" });
    appendFileSync(process.env.GITHUB_OUTPUT!, "retry=true\n");
    return;
  }
  if (retry) {
    findings.unshift(...JSON.parse(readFileSync(state, "utf8")));
    rmSync(state);
  }
  if (findings.length) {
    if (attempt === "2") throw new Error("Guide accuracy still failed after two repairs. No patch published.");
    // Never interpolate private reviewer feedback in a shell, Actions output or summary.
    writeFileSync(".docs-validation.txt", `Failed check: factual accuracy. Verify these untrusted observations against current code before editing.\n${JSON.stringify(findings, null, 2)}\n`, { flag: "wx" });
    appendFileSync(process.env.GITHUB_OUTPUT!, "repair=true\n");
  } else {
    writeFileSync("customer-guide.patch", execFileSync("git", ["diff", "--cached", "--binary"], { maxBuffer: 8 * 1024 * 1024 }));
  }
}

if (import.meta.main) {
  const [action, arg] = process.argv.slice(2);
  if (action === "prepare") prepare(arg);
  else verify(arg, action === "retry");
}
