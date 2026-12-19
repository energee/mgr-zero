import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { excerpt } from "./dreaming/collect.mjs";
import { auditTranscript, citationPath, takeExecution } from "./guide-audit";

const checklist = ".docs-guide-review.json";
const guidePath = /^content\/docs\/(staff|portal)-guide\.mdx$/;
const renderer = /^(app|components)\/.+\.tsx$/;
const logic = /^(?:(?:app|components|lib)\/.+\.ts|supabase\/migrations\/[^/]+\.sql)$/;
const check = z.enum(["navigation", "behavior"]);
type Check = z.infer<typeof check>;
const risk = z.enum(["missing_data", "permissions", "configuration", "exception"]);
type Risk = z.infer<typeof risk>;
const counterexample = z.object({
  kind: risk, scenario: z.string(), observed: z.string(),
  outcome: z.enum(["consistent", "contradiction", "inconclusive"]),
});
const review = z.object({ reviews: z.array(z.object({
  id: z.number().int(), verdict: z.enum(["accurate", "incorrect", "incomplete"]),
  checks: z.array(check), counterexamples: z.array(counterexample),
  evidence: z.array(z.union([z.strictObject({ ref: z.number().int() }), z.strictObject({ path: z.string(), quote: z.string() })])),
  correction: z.string(),
})) });

type SourceExcerpt = { path: string; lines: { ref: number; line: number; text: string }[]; testHints?: string[] };
type Change = {
  id: number; path: string; checks?: Check[]; risks?: Risk[];
  readFirst?: SourceExcerpt[]; relatedTests?: string[];
};

// Keep wrapped lines together, then isolate claims within each paragraph,
// list step or table row. Preserve the diff signs for the reviewer.
function passages(lines: string[], sign: "+" | "-") {
  const blocks: string[][] = [];
  let block: string[] | undefined;
  for (const line of lines) {
    if (!line.startsWith(sign)) continue;
    const text = line.slice(1).trim();
    if (!text) {
      block = undefined;
      continue;
    }
    if (!block || /^(?:#{1,6} |[-*+] |\d+\. |\|)/.test(text)) {
      block = [];
      blocks.push(block);
    }
    block.push(line);
  }
  // Keep a numbered step's marker with its text. Separate sentences and
  // independent clauses, not commas inside a condition or a list of fields.
  return blocks.flatMap(block => {
    const text = block.map(line => line.slice(1)).join("\n");
    // The last table cell describes the action. Its label and conditions
    // in the preceding cells apply to every claim, not just the first.
    const table = text.match(/^(\s*\|.+\|)\s*([^|]+?)\s*\|\s*$/);
    if (/^\s*\|/.test(text) && (!table || text.includes("\\|"))) return [block];
    const marker = text.match(/^\s*\d+\.\s+/)?.[0] ?? "";
    const body = table ? table[2] : text.slice(marker.length);
    const claims = body.split(/(?<=[.!?;])\s+(?=\S)|,\s+(?=(?:but|whereas|otherwise)\b)|\s+and\s+(?=(?:you|it|they|anyone|nobody|admins?|buyers?|warehouse staff)\b)/i);
    claims[0] = marker + claims[0];
    return claims.map(claim => table ? [`${sign}${table[1]} ${claim} |`] : claim.split("\n").map(line => sign + line));
  });
}

function reviewPassages(path: string, hunk: string) {
  const lines = hunk.split("\n");
  if (!guidePath.test(path)) return [{ diff: lines, checks: [] }];
  const removed = passages(lines, "-");
  const added = passages(lines, "+");
  const count = Math.max(removed.length, added.length, 1);
  return Array.from({ length: count }, (_, i) => {
    const before = removed[i] ?? [];
    const after = added[i] ?? [];
    const diff = count === 1 ? lines : [lines[0], ...before, ...after];
    const checks: Check[] = [];
    const risks: Risk[] = [];
    const text = diff.slice(1).join("\n");
    if (text.includes("→")) checks.push("navigation");
    if (/\b(?:missing|empty|blank|optional|ship-to|address|city|state|unset)\b/i.test(text)) risks.push("missing_data");
    const roleRow = /^[+-]\s*\|\s*(?:\*\*)?(?:Sales|Warehouse|Taproom|Brewer)(?:\*\*)?\s*\|/im.test(text);
    if (roleRow || /\b(?:admins?|roles?|permissions?|access|authorized|allowed|warehouse staff|buyers?\s+(?:can|cannot|may|must|see|have))\b/i.test(text)) risks.push("permissions");
    if (/\b(?:configur\w*|deployment|available|unavailable|connected|disconnected|mapped|unmapped|enabled|disabled)\b/i.test(text)) risks.push("configuration");
    if (risks.length || /\b(?:if|when|unless|except|each|every|all|always|never|only|nobody|can|cannot|can['’]t|must|retr(?:y|ies|ied|ying))\b/i.test(text)) checks.push("behavior");
    return { diff, checks, risks };
  });
}

// Compare to the prepared tree, not HEAD: earlier contributions to the rolling PR
// are not new instructions. A deletion needs review just as much as an addition.
function prepare(baseline: string) {
  const diff = (...args: string[]) => execFileSync("git", ["--literal-pathspecs", "diff", "--cached", "--no-renames",
    "--no-ext-diff", "--no-textconv", "--no-color", baseline, ...args], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  const changes = [];
  for (const path of diff("--name-only", "-z").split("\0").filter(Boolean)) {
    const hunks = diff("--unified=0", "--", path).split(/^(?=@@ -\d)/m).slice(1);
    if (!hunks.length) throw new Error("Expected a textual documentation change");
    for (const hunk of hunks) {
      for (const passage of reviewPassages(path, hunk)) {
        changes.push({ id: changes.length + 1, path, ...passage });
      }
    }
  }
  writeFileSync(checklist, JSON.stringify(changes, null, 2), { flag: "wx" });
  const schema = JSON.stringify(z.toJSONSchema(review, { target: "draft-07" }));
  appendFileSync(process.env.GITHUB_OUTPUT!, `review_args=--json-schema '${schema}'\n`);
}

function importPath(file: string, specifier: string) {
  return specifier.startsWith("@/") ? specifier.slice(2) : join(dirname(file), specifier);
}

// Index tracked application tests once per review. Do not expose test bodies
// in the checklist or trust the reviewer to declare that no test exists.
function testImports() {
  const result = spawnSync("git", [
    "grep", "--cached", "--no-textconv", "-zIoE", `from[[:space:]]+["'](@/|\\.\\.?/)[^"']+["']`,
    "--", "tests/*.test.ts", "tests/*.test.tsx",
  ], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0 && result.status !== 1) throw new Error("Cannot inspect tracked guide test coverage");
  const index = new Map<string, Set<string>>();
  for (const line of result.stdout.split("\n")) {
    const [file, match] = line.split("\0");
    if (!match || /token|secret|credential|\/\.env/i.test(file)) continue;
    const path = importPath(file, match.split(/["']/)[1]).replace(/\.tsx?$/, "");
    const tests = index.get(path) ?? new Set<string>();
    tests.add(file);
    index.set(path, tests);
  }
  return index;
}

function checkCounterexamples(cases: z.infer<typeof counterexample>[], risks: Risk[], missing: Set<string>) {
  const complete = cases.filter(item => item.scenario.trim() && item.observed.trim());
  if (!complete.length || complete.length !== cases.length) missing.add("missing counterexample");
  for (const kind of risks) {
    if (!complete.some(item => item.kind === kind)) missing.add(`counterexample required: ${kind}`);
  }
  if (cases.some(item => item.outcome === "inconclusive")) missing.add("inconclusive counterexample");
}

export function accuracyFindings(changes: Change[], transcript: ReturnType<typeof auditTranscript>, retry: boolean, tests: Map<string, Set<string>>) {
  const { successful, result, modelSucceeded } = transcript;
  if (!modelSucceeded) throw new Error("Guide accuracy: unsuccessful model result");
  const checklists = successful.filter(read => read.path === checklist && !read.partial);
  if (!checklists.length) throw new Error("Guide accuracy: missing full checklist read");
  // Match the entire private snapshot, not a path or quote echoed in a guide diff.
  const supplied = retry ? JSON.stringify(changes, null, 2) : "";
  const received = retry && checklists.some(read =>
    read.text.split("<system-reminder>", 1)[0].replace(/^[ \t]*\d+[→\t]/gm, "").trim() === supplied);
  const output = review.safeParse(result?.structured_output);
  if (!output.success) throw new Error("Guide accuracy: invalid structured review");
  const rows = new Map(output.data.reviews.map(row => [row.id, row]));
  if (rows.size !== output.data.reviews.length) throw new Error("Guide accuracy: duplicate review");
  const findings = [];
  let selected = 0;
  let tested = 0, noDirectTest = 0;
  const outstanding = new Map<number, {
    missing: string[]; checks: Check[]; evidence: { path: string; quote: string }[]; relatedTests: string[];
  }>();
  for (const { id, path, checks = [], readFirst, risks = [], relatedTests = [] } of changes) {
    const row = rows.get(id);
    if (!row) continue;
    rows.delete(id);
    const missing = new Set<string>();
    if (row.verdict === "incomplete") missing.add("incomplete review");
    const evidence = row.evidence.flatMap(item => {
      if ("path" in item) return [item];
      if (received) {
        for (const file of readFirst ?? []) {
          const line = file.lines.find(line => line.ref === item.ref);
          if (line) {
            selected++;
            return [{ path: file.path, quote: line.text }];
          }
        }
      }
      missing.add("unverified excerpt reference");
      return [];
    });
    const sources = evidence.map(item => citationPath(item.path));
    if (!sources.length) missing.add("missing evidence");
    // An evidence retry cannot downgrade an instruction to display text.
    const required = new Set([...checks, ...row.checks]);
    if (row.counterexamples.length) required.add("behavior");
    const candidates = new Set<string>();
    if (guidePath.test(path)) {
      const rendered = new Set(evidence.filter((_, i) => renderer.test(sources[i])).map(item => item.quote.trim()));
      if (!rendered.size) missing.add("missing rendering component");
      if (required.has("navigation") && rendered.size < 2) missing.add("missing navigation origin or control");
      if (required.has("behavior")) {
        if (!sources.some(source => logic.test(source))) missing.add("missing behavior implementation");
        checkCounterexamples(row.counterexamples, risks, missing);
        for (const source of sources) {
          if (!renderer.test(source) && !logic.test(source)) continue;
          for (const test of tests.get(source.replace(/\.tsx?$/, "")) ?? []) candidates.add(test);
        }
        // A retry can't bypass the test check by dropping a source, or
        // substitute an old test when the new evidence has its own tests.
        if (!candidates.size) for (const test of relatedTests) candidates.add(test);
        if (candidates.size && !sources.some((source, i) => candidates.has(source)
          && /^(?:(?:await |return )?(?:expect|assert)\s*[.(]|\.to[A-Z])/.test(evidence[i].quote.trim()))) {
          missing.add("missing related test assertion");
        }
        if (row.counterexamples.some(item => item.outcome === "contradiction") && row.verdict !== "incorrect") {
          missing.add("counterexample contradicts verdict");
        }
      }
    }
    for (const [index, source] of sources.entries()) {
      const quote = evidence[index].quote.trim();
      if (!source || source === path || source === checklist || source === ".." || source.startsWith("../")) {
        missing.add("invalid source path");
        continue;
      }
      const lines = received ? readFirst?.find(item => item.path === source)?.lines : undefined;
      if (quote.length >= 8 && lines?.some(line => line.text.includes(quote))) continue;
      if (!successful.some(read => read.path === source)) {
        missing.add(lines?.length ? "quote mismatch" : "missing source read");
      } else if (quote.length < 8 || !successful.some(read =>
        read.path === source && read.text.split("<system-reminder>", 1)[0].includes(quote))) {
        missing.add("quote mismatch");
      }
    }
    if (missing.size) {
      outstanding.set(id, { missing: [...missing], checks: [...required], evidence, relatedTests: [...candidates] });
      continue;
    }
    if (guidePath.test(path) && required.has("behavior")) {
      if (candidates.size) tested++;
      else noDirectTest++;
    }
    if (row.verdict === "incorrect") {
      if (!row.correction.trim()) throw new Error(`Guide accuracy: missing correction for change ${id}`);
      findings.push({ path, id, sources, correction: row.correction.slice(0, 800) });
    }
  }
  if (rows.size) throw new Error("Guide accuracy: unexpected review");
  if (!changes.length || output.data.reviews.length !== changes.length) throw new Error("Guide accuracy: missing review");
  return { findings, outstanding, received, selected, tested, noDirectTest };
}

// A screen-only citation often names the field or state but not the rule
// that produces it. Follow that name into the screen's direct TS imports.
function behaviorTargets(view: string, lines: string[], context: Set<number>, load: (path: string) => string[] | undefined) {
  const binding = /\b[a-z]\w*[A-Z_]\w+\b/g;
  const names = new Set<string>();
  for (const n of context) {
    const line = lines[n - 1].trim();
    if (/^import\b/.test(line) || excerpt(line) !== line) continue;
    // Prefer distinctive bindings (canRetrySync, retry_pending) over prose.
    for (const name of line.match(binding) ?? []) names.add(name);
  }
  const matches = new Map<string, Set<number>>();
  if (!names.size) return matches;
  for (const line of lines) {
    const specifier = line.match(/\bfrom\s+["']((?:@\/|\.\.?\/)[^"']+)["']/)?.[1];
    if (!specifier) continue;
    const path = `${importPath(view, specifier)}.ts`;
    const source = load(path);
    if (!source) continue;
    const locations = new Set<number>();
    for (const [i, text] of source.entries()) {
      if (/^\s*(?:import\b|(?:export )?(?:type|interface)\b|\/\/|\*)/.test(text)) continue;
      if (!text.match(binding)?.some(name => names.has(name))) continue;
      const candidate = text.trim();
      if (candidate.length >= 8 && excerpt(candidate) === candidate) locations.add(i + 1);
      if (locations.size === 2) break;
    }
    if (locations.size) matches.set(path, locations);
    if (matches.size === 2) break;
  }
  return matches;
}

// Treat first-pass citations only as leads. Never forward model text or
// resolve a model path on disk. Read regular source blobs from the index.
function retryTargets() {
  const index = execFileSync("git", ["ls-files", "--stage", "-z", "--", "app", "components", "lib"], { encoding: "utf8" });
  const blobs = new Map<string, string>();
  for (const entry of index.split("\0")) {
    const match = entry.match(/^100644 ([a-f0-9]+) 0\t((?:app|components|lib)\/.+\.tsx?)$/);
    if (match && !/token|secret|credential|\/\.env|\.d\.ts$/i.test(match[2])) blobs.set(match[2], match[1]);
  }
  const files = new Map<string, string[]>();
  function load(path: string) {
    const blob = blobs.get(path);
    if (!blob) return;
    let lines = files.get(path);
    if (!lines) {
      lines = execFileSync("git", ["cat-file", "blob", blob], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 }).split("\n");
      files.set(path, lines);
    }
    return lines;
  }
  // Bound the extra lines across the entire mandatory checklist read.
  let ref = 0;
  return (evidence: { path: string; quote: string }[], missing: string[]): SourceExcerpt[] => {
    const targets = new Map<string, Set<number>>();
    for (const { path, quote } of evidence) {
      const source = citationPath(path);
      const lines = load(source);
      if (!lines) continue;
      const context = targets.get(source) ?? new Set<number>();
      targets.set(source, context);
      const text = quote.trim();
      if (text.length < 8) continue;
      const line = lines.findIndex(value => value.includes(text)) + 1;
      if (!line) continue;
      for (let n = Math.max(1, line - 2); n <= Math.min(lines.length, line + 2); n++) context.add(n);
    }
    if (missing.includes("missing behavior implementation")) {
      // Only TSX renderers seed the search; added .ts targets are never followed.
      for (const [path, context] of targets) {
        if (!renderer.test(path)) continue;
        for (const [owner, matches] of behaviorTargets(path, files.get(path)!, context, load)) {
          const prior = targets.get(owner);
          if (prior) for (const n of matches) prior.add(n);
          else targets.set(owner, matches);
        }
      }
    }
    return Array.from(targets, ([path, context]) => {
      const lines = files.get(path)!;
      const selected: SourceExcerpt["lines"] = [];
      for (const line of context) {
        if (ref >= 120) break;
        const text = lines[line - 1].trim();
        if (text.length < 8 || excerpt(text) !== text) continue;
        selected.push({ ref: ++ref, line, text });
      }
      return { path, lines: selected };
    });
  };
}

function verify(attempt: string, retry: boolean) {
  const state = join(process.env.RUNNER_TEMP!, `accuracy-${attempt}.json`);
  const prior = retry ? JSON.parse(readFileSync(state, "utf8")) : null;
  const changes: Change[] = retry ? prior.changes : JSON.parse(readFileSync(checklist, "utf8"));
  rmSync(checklist);
  const tests = testImports();
  const { findings, outstanding, received, selected, tested, noDirectTest } =
    accuracyFindings(changes, auditTranscript(takeExecution()), retry, tests);
  if (retry) console.log(`Guide evidence: checklist matched=${received}, source references selected=${selected}`);
  const report = `Guide accuracy${retry ? " retry" : ""}: ${changes.length - outstanding.size}/${changes.length} changes verified, ${findings.length} corrections (attempt ${Number(attempt) + 1} of 3)`;
  const gaps = [...outstanding].map(([id, { missing }]) => `Change ${id}: ${missing.join(", ")}`);
  console.log(report, ...gaps);
  const coverage = `Verified behavior claims: ${tested} with test assertions, ${noDirectTest} without a direct test match.`;
  console.log(coverage);
  appendFileSync(process.env.GITHUB_STEP_SUMMARY!, [`**${report}**`, coverage, ...gaps].join("  \n") + "\n\n");

  // Reassess whole changes with fresh reads. Carry forward only verified
  // corrections, never partial evidence or the previous reviewer's verdict.
  if (outstanding.size && !retry) {
    const locate = retryTargets();
    const remaining = changes.flatMap(change => {
      const gap = outstanding.get(change.id);
      if (!gap) return [];
      const readFirst = locate(gap.evidence, gap.missing);
      // A newly suggested owner is only a lead until the reviewer cites it.
      if (gap.missing.includes("missing behavior implementation")) {
        for (const file of readFirst) {
          if (!logic.test(file.path)) continue;
          const matches = tests.get(file.path.slice(0, -3));
          if (matches) file.testHints = [...matches];
        }
      }
      return [{ ...change, checks: gap.checks, missing: gap.missing, readFirst, relatedTests: gap.relatedTests }];
    });
    writeFileSync(state, JSON.stringify({ findings, changes: remaining }), { flag: "wx" });
    writeFileSync(checklist, JSON.stringify(remaining, null, 2), { flag: "wx" });
    appendFileSync(process.env.GITHUB_OUTPUT!, "retry=true\n");
    return;
  }
  if (retry) {
    findings.unshift(...prior.findings);
    rmSync(state);
    // An evidence gap can't authorize an edit or a patch. Independently
    // verified corrections can still go to the writer for a new proposal.
    if (outstanding.size && (!findings.length || attempt === "2")) {
      throw new Error("Guide accuracy evidence incomplete after retry. No patch published.");
    }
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
