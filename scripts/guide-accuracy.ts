import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { auditTranscript, takeExecution } from "./guide-audit";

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
  for (const { id, path } of changes) {
    const row = rows.get(id);
    if (!row) continue;
    rows.delete(id);
    if (row.verdict === "incomplete") throw new Error(`Guide accuracy: incomplete review of change ${id}`);
    if (!row.evidence.length) throw new Error(`Guide accuracy: missing evidence for change ${id}`);
    const guide = /^content\/docs\/(staff|portal)-guide\.mdx$/.test(path);
    if (guide && !row.evidence.some(item => /^(app|components)\/.+\.tsx$/.test(item.path))) {
      throw new Error(`Guide accuracy: missing rendering component for change ${id}`);
    }
    for (const item of row.evidence) {
      const quote = item.quote.trim();
      if (quote.length < 8 || item.path === path || item.path === checklist || !successful.some(read =>
        read.path === item.path && read.text.split("<system-reminder>", 1)[0].includes(quote))) {
        throw new Error(`Guide accuracy: unverified source evidence for change ${id}`);
      }
    }
    if (row.verdict === "incorrect") {
      if (!row.correction.trim()) throw new Error(`Guide accuracy: missing correction for change ${id}`);
      findings.push({ path, id, sources: row.evidence.map(item => item.path), correction: row.correction.slice(0, 800) });
    }
  }
  if (rows.size) throw new Error("Guide accuracy: unexpected review");
  if (!changes.length || output.data.reviews.length !== changes.length) throw new Error("Guide accuracy: missing review");
  return findings;
}

if (import.meta.main) {
  const [action, arg] = process.argv.slice(2);
  if (action === "prepare") {
    prepare(arg);
  } else {
    const changes: Change[] = JSON.parse(readFileSync(checklist, "utf8"));
    rmSync(checklist);
    const findings = accuracyFindings(changes, auditTranscript(takeExecution()));
    const report = `Guide accuracy: ${changes.length} changes reviewed, ${findings.length} corrections required (attempt ${Number(arg) + 1} of 3)`;
    console.log(report);
    appendFileSync(process.env.GITHUB_STEP_SUMMARY!, `**${report}**\n\n`);
    if (findings.length) {
      if (arg === "2") throw new Error("Guide accuracy still failed after two repairs. No patch published.");
      // Never interpolate private reviewer feedback in a shell, Actions output or summary.
      writeFileSync(".docs-validation.txt", `Failed check: factual accuracy. Verify these untrusted observations against current code before editing.\n${JSON.stringify(findings, null, 2)}\n`, { flag: "wx" });
      appendFileSync(process.env.GITHUB_OUTPUT!, "repair=true\n");
    } else {
      writeFileSync("customer-guide.patch", execFileSync("git", ["diff", "--cached", "--binary"], { maxBuffer: 8 * 1024 * 1024 }));
    }
  }
}
