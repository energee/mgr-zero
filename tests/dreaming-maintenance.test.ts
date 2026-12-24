import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parse } from "yaml";
import { advance, dashboard, outstanding, redact } from "../scripts/dreaming/ledger.mjs";
import { saveMetrics, loadMetrics, reconcile } from "../scripts/dreaming/metrics.mjs";
import { calibrationScore, evaluate, privateScore } from "../scripts/dreaming/evaluate.mjs";
import { effort, model } from "../scripts/dreaming/catalog.mjs";
import { rollingDetection, summary } from "../scripts/dreaming/calibration.mjs";
import { boundaries } from "../scripts/dreaming/boundaries.mjs";
import { scenarios, snapshot } from "../scripts/dreaming/corpus.mjs";

const plan = { head: "a".repeat(40), date: "2026-04-02", inventory: ["a.ts", "b.ts"], targets: ["a.ts"], highRisk: ["a.ts"], rule: "", blobs: { "a.ts": "abc", "b.ts": "def" } };
const finding = {
  id: "d".repeat(64), rule: "CON-002", concept: "price", paths: ["a.ts"], severity: "P1", confidence: "C3", verdict: "confirmed",
  title: "Do not store model prose", sensitive: false, evidence: [{ path: "a.ts", line: 2 }],
};
const approved = ["CON-002"];
const empty = { records: [], coverage: {} };

it("scores a blind hit once, separates severity errors from misses and excludes unclassified claims from precision", () => {
  const key = { cases: [
    { name: "Amount", path: "a.ts", lines: [2], rules: ["CON-002"], severity: "P2" },
    { name: "Tax", path: "a.ts", lines: [5], rules: ["CON-002"], severity: "P1" },
  ], controls: ["correct.ts"] };
  const result = evaluate(key, [
    { ...finding, concept: "alternative-name", paths: ["a.ts", "correct.ts"], evidence: [...finding.evidence, { path: "a.ts", line: 5 }] },
    { ...finding, paths: ["correct.ts"] }, { ...finding, paths: ["other.ts"] },
    { ...finding, paths: ["correct.ts"], confidence: "C2" }, { ...finding, paths: ["correct.ts"], sensitive: true },
  ]);
  expect(result).toMatchObject({ detected: 1, total: 2, correctSeverity: 0, falsePositives: 1, unmatched: 1 });
});

it("requires one verified finding to cite both implementations, not two unrelated claims", () => {
  const key = { cases: [{ name: "Conflicting totals", path: "a.ts", lines: [2], rules: ["CON-002"], severity: "P1",
    requires: [{ path: "b.ts", lines: [6, 7] }] }] };
  const peer = { path: "b.ts", line: 7 };
  const other = { ...finding, paths: ["b.ts"], evidence: [peer] };
  expect(evaluate(key, [finding, other]).detected).toBe(0);
  expect(evaluate(key, [{ ...finding, evidence: [...finding.evidence, { ...peer, line: 5 }] }]).detected).toBe(0);
  expect(evaluate(key, [{ ...finding, evidence: [...finding.evidence, peer] }]).detected).toBe(1);
});

it("credits the online balance call but separates an unkeyed supporting citation from a miss", () => {
  const credit = scenarios.find(row => row.path === "counter.ts");
  const key = { head: plan.head, cases: [{ ...credit, requires: credit.context }], controls: [] };
  const claim = { ...finding, paths: ["counter.ts"], rule: "CON-001" };
  const cite = (line: number) => ({ ...claim, evidence: [
    { path: "counter.ts", line: 6 }, { path: "account.ts", line: 5 }, { path: "online.ts", line },
  ] });
  const score = (...claims: ReturnType<typeof cite>[]) => calibrationScore(key, claims, {}, undefined);
  const gap = cite(4);
  const hit = cite(5);
  const miss = { ...gap, evidence: gap.evidence.slice(0, 2) };
  const report = summary([{ ...credit, scores: [score(hit), score(gap), score(miss)] }]);
  expect(report).toContain("P1 | Citation gap | Missed | 1/3 (33%)");
  expect(report).toContain("Missed **1** · Citation gaps **1**");
  expect(score({ ...gap, confidence: "C2" }).results[0].citationGap).toBe(false);
  expect(score(gap, cite(7)).results[0]).toMatchObject({ detected: true, citationGap: false });

  const receipt = { ...privateScore(key, plan.head, [{ ...gap, sensitive: true }]), flagged: 0 };
  expect(receipt).toEqual({ hit: null, ruleMatches: null, citationGap: true, unmatched: 1, falsePositives: 0, flagged: 0 });
  const restricted = { P1: 1 };
  expect(calibrationScore(key, [], restricted, receipt).results[0]).toMatchObject({ detected: false, citationGap: true });
  expect(calibrationScore(key, [hit], restricted, receipt).results[0].citationGap).toBe(false);
  const privateHit = { ...privateScore(key, plan.head, [{ ...hit, sensitive: true }]), flagged: 0 };
  expect(calibrationScore(key, [gap], restricted, privateHit).results[0]).toMatchObject({ detected: true, citationGap: false });
  expect(() => calibrationScore(key, [], restricted, { ...privateHit, citationGap: true })).toThrow(/Invalid private/);
});

it("credits alternate classifications only for the same verified producer and consumer evidence", () => {
  // Use original line numbers so shallow CI checkouts need no historical Git blobs.
  const vendor = scenarios.find(row => row.path === "vendors-view.ts");
  const requires = vendor.context.filter((row: { lines?: number[] }) => row.lines);
  const key = { head: plan.head, cases: [{ ...vendor, requires }] };
  const consumer = { path: "vendors-view.ts", line: 70 };
  const filter = { path: "lead-times.sql", line: 29 };
  const claim = { ...finding, paths: [consumer.path], severity: "P2", rule: "CON-001", evidence: [consumer, filter] };
  for (const rule of ["CON-001", "CON-008"]) {
    const match = { ...claim, rule };
    expect(evaluate(key, [match])).toMatchObject({ detected: 1, correctSeverity: 1, unmatched: 0 });
    expect(privateScore(key, plan.head, [{ ...match, sensitive: true }]).hit).toBe("P2");
  }
  const wrongRule = { ...claim, rule: "CON-002" };
  expect(evaluate(key, [wrongRule])).toMatchObject({ detected: 1, correctRule: 0, correctSeverity: 1, unmatched: 0 });
  expect(evaluate(key, [wrongRule, { ...claim, severity: "P1" }])).toMatchObject({
    detected: 1, correctRule: 0, correctSeverity: 1, unmatched: 1,
  });
  for (const change of [{ evidence: [consumer, { ...filter, line: 30 }] }, { evidence: [filter] }]) {
    const unrelated = { ...claim, ...change };
    expect(evaluate(key, [unrelated])).toMatchObject({ detected: 0, unmatched: 1 });
    expect(privateScore(key, plan.head, [{ ...unrelated, sensitive: true }]).hit).toBeNull();
  }
});

it("credits only confirmed private evidence for the exact case, never severity counts alone", () => {
  const key = { head: plan.head, cases: [{ path: "a.ts", lines: [2], rules: ["CON-002"], severity: "P2",
    requires: [{ path: "b.ts", lines: [7] }] }], controls: ["correct.ts"] };
  const match = { ...finding, sensitive: true, evidence: [...finding.evidence, { path: "b.ts", line: 7 }] };
  const restricted = { P1: 1 };
  expect(() => privateScore(key, "b".repeat(40), [match])).toThrow(/answer mismatch/);
  for (const change of [{ confidence: "C2" }, { verdict: "refuted" }, { severity: "P0" },
    { paths: ["b.ts"] }, { evidence: finding.evidence }, { sensitive: false }]) {
    expect(privateScore(key, plan.head, [{ ...match, ...change }]).hit).toBeNull();
  }
  const receipt = { ...privateScore(key, plan.head, [match]), flagged: 1 };
  expect(receipt).toEqual({ hit: "P1", ruleMatches: true, falsePositives: 0, unmatched: 0, flagged: 1 });
  const mismatch = privateScore(key, plan.head, [{ ...match, rule: "CON-001", severity: "P2" }]);
  expect(mismatch).toEqual({ hit: "P2", ruleMatches: false, falsePositives: 0, unmatched: 0 });
  expect(calibrationScore(key, [], { P2: 1 }, { ...mismatch, flagged: 0 })).toMatchObject({
    detected: 1, correctRule: 0, correctSeverity: 1, privateHit: true,
  });
  for (const invalid of [{ ruleMatches: null }, { ruleMatches: "true" }, { hit: null }]) {
    expect(() => calibrationScore(key, [], restricted, { ...receipt, ...invalid })).toThrow(/Invalid private/);
  }
  expect(calibrationScore(key, [], restricted, receipt)).toMatchObject({ detected: 1, correctSeverity: 0, privateHit: true });
  expect(calibrationScore(key, [], restricted)).toMatchObject({ detected: 0 });
  expect(() => calibrationScore(key, [], { P2: 1 }, receipt)).toThrow(/Invalid private/);
  const alsoPublic = { ...match, sensitive: false, severity: "P2" };
  expect(calibrationScore(key, [alsoPublic], restricted, receipt)).toMatchObject({ detected: 1, correctSeverity: 1, privateHit: false });
  const alarm = privateScore(key, plan.head, [{ ...match, paths: ["correct.ts"] }]);
  expect(calibrationScore(key, [], restricted, { ...alarm, flagged: 0 })).toMatchObject({ detected: 0, falsePositives: 1 });
});

it("counts a false alarm on intentional differences without treating controls as defects", () => {
  const control = { cases: [], controls: ["a.ts", "b.ts"] };
  const clean = { ...evaluate(control, []), restricted: {} };
  const alarm = { ...evaluate(control, [{ ...finding, paths: ["a.ts", "b.ts"] }]), restricted: {} };
  const hit = { ...evaluate([{ path: "a.ts", lines: [2], rule: finding.rule, severity: "P1" }], [finding]), restricted: {} };
  const text = summary([
    { name: "Difference", control: true, scores: [clean, alarm, { ...clean, restricted: { P2: 1 } }] },
    { name: "Wrong total", severity: "P1", scores: [hit, null, null] },
  ]);
  expect(text).toContain("4/6 trials");
  expect(text).toContain("**100%** · 1/1");
  expect(text).toContain("False positives on controls **1**");
  expect(text).toContain("**50%** · 1/2");
  expect(text).toContain("| Difference | Clean | Clean | False positive | Withheld | — |");
});

it("separates missed, inconsistent and incomplete trials from consistent verified findings", () => {
  const key = { cases: [{ name: "Amount", path: "a.ts", lines: [2], rules: ["CON-002"], severity: "P2" }] };
  const hit = { ...evaluate(key, [finding]), restricted: {} };
  // A reviewer can identify the exact line and severity but lack proof that the input reaches it.
  const miss = { ...evaluate(key, [{ ...finding, severity: "P2", confidence: "C2" }]), restricted: {} };
  const low = { ...evaluate(key, [{ ...finding, severity: "P3" }]), restricted: {} };
  const exact = { ...evaluate(key, [{ ...finding, severity: "P2", rule: "CON-001" }]), restricted: {} };
  const text = summary([
    { name: "Amount", severity: "P2", scores: [hit, miss, null] },
    { name: "Tax", severity: "P2", scores: [low, low, exact] },
  ]);
  expect(text).toContain("5/6 trials");
  expect(text).toContain("| Benchmark recall |");
  expect(text).toContain("**80%** · 4/5");
  expect(text).toContain("**75%** · 3/4");
  expect(text).toContain("| Tax | P2 | P3 | P3 | P2 (rule mismatch) | 3/3 (100%) |");
  expect(summary([{ name: "Tax", severity: "P2", scores: [miss, miss, miss] }])).toContain("| Correct classification among hits | — |");
  expect(text).toContain("**25%** · 1/4");
  expect(text).toContain("Underrated **2** · Overrated **1**");
  expect(text).toContain("1/2 cases");
  expect(text).toContain("| Amount | P2 | P1 | Missed | Incomplete | 1/2 (50%) |");
  expect(text).not.toContain(finding.title);
  expect(summary([{ name: "Tax", severity: "P2", scores: [miss, miss, miss] }])).toContain("| Scored precision | — |");
});

it("tracks repeated detection, not just the latest score, and keeps only five complete runs", () => {
  const cases = [{ name: "Revenue", severity: "P2" }, { name: "Eligibility", severity: "P3" }];
  const previous = `### Calibration · [checks](https://github.com/example/demo/actions/runs/10)

Complete · 9/9 trials · Detected in every trial **1/2 cases**
| Revenue | P2 | Missed | P2 | P2 | 2/3 (67%) |
| Eligibility | P3 | P3 | P3 | P3 | 3/3 (100%) |
| Comparison | Clean | Clean | Clean | Clean | — |`;
  const evidence = "a".repeat(64);
  const initial = rollingDetection(previous, cases, "10", [2, 3], evidence);
  expect(initial).toContain("**83%** · 5/6");
  const first = rollingDetection(initial, cases, "11", [3, 3], evidence);
  expect(first).toContain("**92%** · 11/12");
  expect(first).toContain("Detected every time: **1/2 cases**");
  expect(first).toContain("Revenue: 5/6");
  expect(rollingDetection(first, cases, "12", null, evidence)).toBe(first);
  const failed = rollingDetection(first, cases, "12", undefined, undefined);
  expect(rollingDetection(failed, cases, "13", [3, 3], evidence)).toContain("17/18");
  expect(rollingDetection(first, cases, "12", [3, 3], "b".repeat(64))).toContain("**100%** · 6/6");
  const retry = rollingDetection(first, cases, "11", [3, 2], evidence);
  expect(retry).toContain("**83%** · 10/12");
  expect(retry).toContain("Eligibility: 5/6");
  expect(rollingDetection(first, cases.slice(1), "12", [3], evidence)).toContain("**100%** · 3/3");
  expect(() => rollingDetection(previous, cases, "9", [3, 3], evidence)).toThrow(/newer calibration/);
  expect(() => rollingDetection(first, cases, "12", [4, 0], evidence)).toThrow(/Invalid calibration history/);
  let recent = retry;
  for (const id of ["12", "13", "14", "15"]) recent = rollingDetection(recent, cases, id, [3, 3], evidence);
  expect(recent).toContain("**97%** · 29/30");
  expect(recent).not.toContain("Revenue:");
  expect(recent).toContain("Eligibility: 14/15");
});

it("distinguishes a depleted matching count from a shortage that can still be raised", () => {
  expect(boundaries("correction").map(row => [row.reference, row.probe])).toEqual([
    [true, true], [false, true], [true, true], [false, false],
  ]);
});

it("checks exact reservation and half-cent boundaries independently of model conclusions", () => {
  expect(boundaries("stock").map(row => [row.reference, row.probe])).toEqual([
    [true, true], [true, true], [false, true], [false, true],
  ]);
  expect(boundaries("line-cents").map(row => [row.reference, row.probe])).toEqual([[100, 100], [58, 57], [2, 1], [0, 1]]);
});

it("distinguishes a frozen credit from the signed synced total, including a known zero", () => {
  expect(boundaries("document-total").map(row => [row.reference, row.probe])).toEqual([
    [8056, 8056], [-7600, -7600], [-7600, -7600], [-51792, -48400], [0, -7600],
  ]);
});

it("separates rejected valid products from invalid parent inputs that pass the form", () => {
  expect(boundaries("child-product").map(row => [row.reference, row.probe])).toEqual([
    [6, 6], [0.6, 0.6000000000000001], [0.06, 0.06], [0.42, 0.42000000000000004],
  ]);
  const parents = boundaries("parent-scale");
  expect(parents.map(row => [row.reference, row.probe])).toEqual([
    [true, true], [true, true], [false, true], [false, true],
  ]);
  // These accepted inputs fail the nonzero movement constraint regardless of volume.
  const rejected = parents.filter(row => row.probe && !row.reference);
  expect(rejected.map(({ input }) => "parentQty" in input && Math.round(input.parentQty * 100))).toEqual([0, 0]);
});

it("replays only reachable pinned dependencies and exposes arithmetic without the scoring key", () => {
  const cwd = mkdtempSync(join(tmpdir(), "dreaming-imports-"));
  const repo = join(cwd, "source");
  const replay = (index: number) => execFileSync("node", [join(process.cwd(), "scripts/dreaming/corpus.mjs"), join(cwd, `case-${index}`), String(index)], {
    cwd: repo, encoding: "utf8", stdio: "pipe",
  });
  try {
    const commit = snapshot(repo, {
      "entry.tsx": 'import { check } from "@/guard";\nexport const submit = check;\n',
      "guard.ts": 'import "./entry"; import "./limit"; import "./other";\n',
      "limit.ts": "export const limit = 6;\n",
      "other.ts": "throw new Error('unrelated');\n",
      "unused.ts": "export const secret = 42;\n",
    });
    writeFileSync(join(repo, "limit.ts"), "post-fix change");
    writeFileSync(join(repo, ".github/dreaming.json"), JSON.stringify({ alias: "@/" }));
    const scenario = { commit, source: "entry.tsx", path: "form.tsx", range: [2, 2], lines: [2], rules: ["CON-001"], severity: "P2" };
    writeFileSync(join(repo, ".github/dreaming-calibration.json"), JSON.stringify([
      { ...scenario, dependencies: ["limit.ts", "guard.ts"], boundary: "child-product" },
      { ...scenario, dependencies: ["unused.ts"] },
      { ...scenario, dependencies: ["guard.ts"], path: "guard.ts" },
    ]));
    replay(1);
    const dir = join(cwd, "case-1");
    expect(execFileSync("git", ["ls-files"], { cwd: dir, encoding: "utf8" }).trim().split("\n"))
      .toEqual(["examples.json", "form.tsx", "guard.ts", "limit.ts"]);
    expect(readFileSync(join(dir, "limit.ts"), "utf8")).toBe("export const limit = 6;\n");
    const examples = JSON.parse(readFileSync(join(dir, "examples.json"), "utf8"));
    expect(examples[1]).toEqual({ parentQty: 0.1, component: 6, jsNumber: 0.6000000000000001, rpcNumericText: "0.6000000000000001" });
    const observed = examples.map((row: { rpcNumericText: string }) => row.rpcNumericText);
    expect(observed).toEqual(["6", "0.6000000000000001", "0.06", "0.42000000000000004"]);
    expect(() => replay(2)).toThrow(/Unreachable replay dependencies/);
    expect(() => replay(3)).toThrow(/Invalid replay source/);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

it("gives the reviewer the same signed numeric measurements as the preflight and rejects a shadowing excerpt", () => {
  const cwd = mkdtempSync(join(tmpdir(), "dreaming-numeric-"));
  const repo = join(cwd, "source");
  const run = (...args: string[]) => execFileSync("node", [join(process.cwd(), "scripts/dreaming/corpus.mjs"), ...args], {
    cwd: repo, encoding: "utf8", stdio: "pipe",
  });
  try {
    const commit = snapshot(repo, { "entry.ts": "export const quantity = 1;\n" });
    expect(run("probe")).toBe("");
    expect(run("rpc")).toBe("");
    const scenario = { commit, source: "entry.ts", path: "form.ts", range: [1, 1], lines: [1], boundary: "parent-scale" };
    writeFileSync(join(repo, ".github/dreaming-calibration.json"), JSON.stringify([scenario, { ...scenario, path: "numeric.sql" }]));
    const preflight = run("probe");
    const measurements = Array.from(preflight.matchAll(/\((-?\d+(?:\.\d+)?), (-?\d+\.\d+)\)/g),
      ([, input, expected]) => [Number(input), Number(expected)]);
    expect(measurements).toEqual(expect.arrayContaining([
      [-0.004, 0], [0.006, 0.01], [0.024, 0.02], [-0.015, -0.02], [0.015, 0.02],
    ]));
    const replay = join(cwd, "replay");
    run(replay, "1");
    expect(readFileSync(join(replay, "numeric.sql"), "utf8")).toBe(preflight);
    expect(() => run(join(cwd, "collision"), "2")).toThrow(/Reserved probe path/);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

it("requires both passes to inspect pinned SQL and form evidence, not later working copies", () => {
  const cwd = mkdtempSync(join(tmpdir(), "portable-evidence-"));
  const kit = join(process.cwd(), "scripts/dreaming");
  const sample = join(cwd, "sample");
  const run = (dir: string, bin: string, ...args: string[]) => execFileSync(bin, args, { cwd: dir, encoding: "utf8", stdio: "pipe" }).trim();
  try {
    // Bootstrap a repository containing the synthetic controls, without MGR history.
    run(cwd, "node", join(kit, "corpus.mjs"), sample, "0");
    const commit = run(sample, "git", "rev-parse", "HEAD");
    const source = "warehouse.ts";
    const original = readFileSync(join(sample, source), "utf8").split("\n");
    writeFileSync(join(sample, source), "post-fix answer");
    writeFileSync(join(sample, ".github/dreaming-calibration.json"), JSON.stringify([
      { name: "Hidden label", commit, source, path: "ledger.sql", range: [2, 4], lines: [3], rules: ["CON-001"], severity: "P2",
        context: [{ source, path: "entry.tsx", range: [6, 9] }] },
      { name: "Other case", commit, source, path: "different.ts", range: [1, 4], lines: [2], rules: ["CON-001"], severity: "P1" },
    ]));
    const replay = join(cwd, "replay");
    run(sample, "node", join(kit, "corpus.mjs"), replay, "1");
    const audit = join(kit, "audit.mjs");
    const plan = JSON.parse(run(replay, "node", audit, "plan"));
    expect(plan.targets.sort()).toEqual(["entry.tsx", "ledger.sql"]);
    expect(JSON.stringify(plan)).not.toContain("Hidden label");
    expect(readFileSync(join(replay, "ledger.sql"), "utf8")).toBe(original.slice(1, 4).join("\n") + "\n");
    expect(JSON.stringify(plan)).not.toContain("post-fix answer");
    const base = { version: 1, head: plan.head, inspected: plan.targets };
    writeFileSync(join(replay, "plan.json"), JSON.stringify(plan));
    writeFileSync(join(replay, "investigation.json"), JSON.stringify({ ...base, findings: [] }));
    writeFileSync(join(replay, "verification.json"), JSON.stringify({ ...base, inspected: ["ledger.sql"], verdicts: [] }));
    expect(() => run(replay, "node", audit, "bundle")).toThrow(/verification did not inspect/);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

it("rebuilds a synthetic-only sample outside MGR and scores a clean review as a miss, not a pass", () => {
  const cwd = mkdtempSync(join(tmpdir(), "portable-calibration-"));
  const kit = join(process.cwd(), "scripts/dreaming");
  const sample = join(cwd, "sample");
  const run = (dir: string, script: string, ...args: string[]) => execFileSync("node", [join(kit, script), ...args], {
    cwd: dir, encoding: "utf8", env: { ...process.env, RUNNER_TEMP: cwd, AUDIT_SCOPE: "", AUDIT_RULE: "" }, stdio: "pipe",
  });
  try {
    run(cwd, "corpus.mjs", sample, "0");
    const { head, targets } = JSON.parse(run(sample, "audit.mjs", "plan"));
    expect(targets.sort()).toEqual(["checkout.ts", "examples.json", "orders.ts", "warehouse.ts"]);
    expect(JSON.parse(readFileSync(join(sample, "examples.json"), "utf8"))[0]).toEqual({ onHand: 10, reserved: 0, requested: 10 });
    const base = { head, version: 1, inspected: targets };
    const bundle = { investigation: { ...base, findings: [] }, verification: { ...base, verdicts: [] }, restricted: {}, alerts: {} };
    const first = join(cwd, "sample-0-1.json");
    writeFileSync(first, JSON.stringify(bundle));
    expect(run(cwd, "calibration.mjs", cwd)).toContain("| Reservation arithmetic | P1 | Missed | Incomplete | Incomplete | 0/1 (0%) |");
    const withheld = { ...bundle, restricted: { P0: 1, P2: 2 }, alerts: { P0: 1 } };
    writeFileSync(first, JSON.stringify(withheld));
    expect(run(cwd, "calibration.mjs", cwd)).toContain("Restricted reports: P0: 1 · P2: 2");
    expect(() => run(sample, "audit.mjs", "report", first)).toThrow(/private triage/);
    bundle.verification.head = "a".repeat(40);
    writeFileSync(first, JSON.stringify(bundle));
    expect(() => run(cwd, "calibration.mjs", cwd)).toThrow(/head mismatch/);
    const [answer] = JSON.parse(run(cwd, "corpus.mjs", "answers", join(cwd, "answers")));
    const evidence = { path: "orders.ts", line: 3, quote: "  const available = onHand + reserved;" };
    const claim = { rule: "CON-005", concept: "reservation", paths: ["orders.ts"], title: "Private example",
      impact: "Wrong total", expected: "Subtract", evidence: [evidence, { path: "warehouse.ts", line: 3, quote: "  return onHand - reserved;" }],
      fix: "Subtract", risk: "Check permissions", acceptance: "No overselling", sensitive: false };
    const verdict = { finding: 0, verdict: "confirmed", severity: "P1", confidence: "C3", sensitive: false, evidence: [evidence],
      refutation: { attempt: "Check stock", outcome: "survives", reason: "Reservation consumes stock",
        evidence: [{ path: "checkout.ts", line: 8, quote: "  stock.reserved += units;" }] } };
    for (const [file, data] of Object.entries({ plan: JSON.parse(run(sample, "audit.mjs", "plan")),
      investigation: { ...base, findings: [claim] }, verification: { ...base, verdicts: [verdict] } })) {
      writeFileSync(join(sample, `${file}.json`), JSON.stringify(data));
    }
    const sealed = execFileSync("node", [join(kit, "audit.mjs"), "bundle"], { cwd: sample, encoding: "utf8",
      env: { ...process.env, CALIBRATION: "true", CALIBRATION_ANSWER: JSON.stringify(answer) } });
    expect(JSON.parse(sealed)).toEqual({ investigation: { ...base, findings: [] }, verification: { ...base, verdicts: [] },
      restricted: { P1: 1 }, alerts: { P1: 1 }, calibration: { hit: "P1", ruleMatches: true, falsePositives: 0, unmatched: 0, flagged: 0 } });
    writeFileSync(first, sealed);
    const report = run(cwd, "calibration.mjs", cwd);
    expect(report).toContain("| Reservation arithmetic | P1 | P1 | Incomplete | Incomplete | 1/1 (100%) |");
    expect(report).toContain("Extra verified hits from private scoring: **1**");
    expect(report).toContain("Restricted by policy alone: **1**");
    expect(() => run(sample, "audit.mjs", "report", first)).toThrow(/private triage/);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});
it("keeps shadow runs read-only for issues and never treats disagreement as a defect", () => {
  const shadow = advance(plan, [finding], empty, {}, []);
  expect(shadow.eligible).toEqual([]);
  expect(JSON.stringify(shadow.state)).not.toContain(finding.title);
  expect(shadow.state.coverage).toEqual({ "a.ts": { date: plan.date, blob: "abc" } });
  expect(dashboard({ ...plan, blobs: { ...plan.blobs, "a.ts": "changed" } }, shadow, {})).toContain("0/2 files");
  for (const change of [{ verdict: "refuted" }, { confidence: "C2" }, { severity: "P4" }, { rule: "DUP-001" }]) {
    expect(advance(plan, [{ ...finding, streak: 3, ...change }], empty, {}, approved).eligible).toEqual([]);
  }
  expect(advance(plan, [finding], shadow.state, {}, approved).eligible).toEqual([]);
  const uncertain = advance(plan, [{ ...finding, confidence: "C2", verdict: "uncertain" }], shadow.state, {}, approved);
  expect(uncertain.state.records[0].status).toBe("verified");
  expect(uncertain.eligible).toEqual([]);
});

it("keeps restricted claims out of both artifacts and subsequent issue drafts", () => {
  const candidates = [{ ...finding, severity: "P0" }, finding, { ...finding, sensitive: true }];
  const bundle = redact(candidates, { findings: candidates }, { verdicts: [2, 0, 1].map(finding => ({ finding })) });
  expect(bundle.investigation.findings).toEqual([finding]);
  expect(bundle.verification.verdicts).toEqual([{ finding: 0 }]);
  expect(bundle.restricted).toMatchObject({ P0: 1, P1: 1 });
  expect(bundle.alerts).toMatchObject({ P0: 1, P1: 1 });
  const uncertain = redact([{ ...finding, severity: "P0", verdict: "refuted" }, { ...finding, sensitive: true, confidence: "C2" }],
    { findings: [] }, { verdicts: [] });
  expect(uncertain.restricted).toEqual({ P0: 1, P1: 1 });
  expect(uncertain.alerts).toEqual({});
  expect(advance(plan, candidates, empty, {}, approved).state.records).toHaveLength(1);
});

it("retains the prior decision and issue when a duplicate gets its first source fingerprint", () => {
  const original = { ...finding, rule: "DUP-003" };
  const prior = advance(plan, [original], empty, {}, []).state;
  const previous = { ...prior, records: [{ ...prior.records[0], issue: 17 }] };
  const next = { ...original, conceptId: original.id, id: "source" };
  const result = advance(plan, [next], previous, { [original.id]: "intentional" }, [original.rule]);
  expect(result.eligible).toEqual([]);
  expect(result.added.size).toBe(0);
  expect(result.state.records).toMatchObject([{ id: "source", status: "intentional", issue: 17 }]);
});

it("collapses historical pair copies without losing linked decisions or the first observation", () => {
  const prior = advance(plan, [finding], empty, {}, []).state.records[0];
  const records = [prior, { ...prior, id: "ab", issue: 17 }, { ...prior, id: "bc", firstSeen: "2026-01-02" }];
  const next = { ...finding, pairIds: ["ab", "bc"], streak: 3 };
  const result = advance(plan, [next], { records, coverage: {} }, { ab: "intentional" }, approved);
  expect(result.eligible).toEqual([]);
  expect(result.state.records).toMatchObject([{ id: finding.id, status: "intentional", issue: 17, firstSeen: "2026-01-02" }]);
  const expanded = advance(plan, [{ ...finding, id: "ab", streak: 3 }], result.state, {}, approved);
  expect(expanded.eligible).toEqual([]);
  expect(expanded.state.records).toMatchObject([{ id: "ab", issue: 17, status: "intentional" }]);
});

it("preserves decisions and existing issues, suspends noisy rules and never closes by omission", () => {
  const record = { ...advance(plan, [finding], empty, {}, approved).state.records[0], issue: 7 };
  const previous = { records: [record], coverage: {} };
  const denied = advance(plan, [finding], previous, { [record.id]: "intentional" }, approved);
  expect(denied.eligible).toEqual([]);
  expect(advance(plan, [], denied.state, {}, approved).state.records[0]).toMatchObject({ status: "intentional", issue: 7 });
  const history = { records: [record, { ...record, id: "second", issue: 8 }], coverage: {} };
  const result = advance(plan, [{ ...finding, id: "new", streak: 3 }], history, { [record.id]: "false-positive", second: "false-positive" }, approved);
  expect(result.eligible).toEqual([]);
  expect(dashboard(plan, result, {})).toContain("0/2");
});

it("does not count targeted single-rule checks as a full audit", () => {
  const result = advance({ ...plan, rule: "CON-002" }, [], empty, {}, []);
  expect(result.state.coverage).toEqual({});
  expect(dashboard(plan, result, {})).toContain("0/1");
});

it("retains reviewed aliases without counting a fix or suppressing fresh evidence", () => {
  const records = [finding, { ...finding, id: "second", concept: "price-display" },
    { ...finding, id: "other", issue: 12 }].map(row => ({ ...row, status: "verified", lastSeen: plan.date }));
  const result = advance(plan, [], { ...empty, records }, {}, []);
  const review = (duplicates: Record<string, string>) =>
    reconcile(".", result, plan, { head: plan.head, fixes: {}, duplicates }, "owner/repo", () => { throw Error("not a fix"); });
  expect(() => review({ second: finding.id, other: finding.id })).toThrow(/duplicate/);
  expect(() => review({ second: finding.id, [finding.id]: "second" })).toThrow(/duplicate/);
  expect(outstanding(result.state)).toHaveLength(3);
  review({ second: finding.id });
  expect(outstanding(result.state).map((row: { id: string }) => row.id)).toEqual([finding.id, "other"]);
  expect(result.resolved).toEqual([]);
  expect(result.state.records[1]).toMatchObject({ status: "duplicate", duplicateOf: finding.id });
  const fresh = advance(plan, [{ ...finding, id: "second" }], result.state, {}, []);
  expect(outstanding(fresh.state)).toHaveLength(3);
  expect(fresh.current[0]).not.toHaveProperty("duplicateOf");
});

it("keeps reviewed links valid if a new audit assigns a source-based ID", () => {
  const records = [finding, { ...finding, id: "second" }].map(row => ({ ...row, status: "verified", lastSeen: plan.date }));
  const current = { ...finding, id: "source", conceptId: finding.id };
  const result = advance(plan, [current], { ...empty, records }, {}, []);
  const review = { head: plan.head, duplicates: { second: finding.id }, fixes: { [finding.id]: [1] } };
  reconcile(".", result, plan, review, "owner/repo", () => { throw Error("current finding"); });
  expect(outstanding(result.state)).toMatchObject([{ id: "source", status: "verified" }]);
  expect(result.state.records).toContainEqual(expect.objectContaining({ id: "second", duplicateOf: "source" }));
  expect(result.resolved).toEqual([]);
});
it("credits reviewed fixes only on the checked tree and keeps fresh evidence actionable", () => {
  const cwd = mkdtempSync(join(tmpdir(), "dreaming-fix-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  try {
    git("init", "-q", "-b", "trunk");
    function revision(file: string) {
      writeFileSync(join(cwd, file), "fixed");
      git("add", file);
      git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "core.hooksPath=/dev/null", "commit", "-qm", file);
      return git("rev-parse", "HEAD");
    }
    const base = revision("base.ts");
    const fix = revision("a.ts");
    const head = revision("other.ts");
    const row = { ...finding, status: "verified", firstSeen: plan.date };
    const records = [row, { ...row, id: "linked", issue: 7, status: "confirmed" }];
    const closed = new Set([7]);
    const result = advance(plan, [], { ...empty, records }, {}, []);
    const review = { head, fixes: { [row.id]: [42], linked: [42] } };
    const repo = "example/demo";
    const pull = (oid: string, name = "demo") => () => ({
      mergedAt: plan.date, mergeCommit: { oid },
      closingIssuesReferences: [{ number: 7, repository: { owner: { login: "example" }, name } }],
    });
    const checked = { ...plan, head };
    expect(() => reconcile(cwd, result, plan, review, repo, pull(fix))).toThrow(/checkout/);
    expect(() => reconcile(cwd, result, checked, review, repo, () => ({ mergedAt: null }))).toThrow(/not merged/);
    expect(() => reconcile(cwd, result, checked, review, repo, pull(head))).toThrow(/finding path/);
    expect(() => reconcile(cwd, result, { ...plan, head: base }, { ...review, head: base }, repo, pull(fix))).toThrow();
    expect(() => reconcile(cwd, result, checked, review, repo, pull(fix, "other"), closed)).toThrow(/closing PR/);
    expect(result.resolved).toHaveLength(0);
    reconcile(cwd, result, checked, review, repo, pull(fix), closed);
    expect(result.resolved).toHaveLength(2);
    expect(result.state.records[0]).toMatchObject({ status: "resolved", resolution: { head, prs: [42] } });
    const next = advance(checked, [], result.state, {}, []);
    reconcile(cwd, next, checked, review, repo, pull(fix));
    expect(next.resolved).toHaveLength(0);
    const again = advance(checked, [finding, { ...finding, id: "linked" }], next.state, {}, []);
    reconcile(cwd, again, checked, review, repo, pull(fix));
    expect(again.current.map(row => row.status)).toEqual(["verified", "regressed"]);
    expect(again.resolved).toHaveLength(0);
    const quiet = advance(checked, [], again.state, {}, []);
    expect(() => reconcile(cwd, quiet, checked, review, repo, pull(fix), closed)).toThrow(/predates/);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

it("round trips metrics in an isolated Git ref without touching working files or history", () => {
  const cwd = mkdtempSync(join(tmpdir(), "portable-dream-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  try {
    git("init", "-q", "-b", "trunk");
    git("remote", "add", "origin", cwd);
    expect(loadMetrics(cwd)).toEqual(empty);
    saveMetrics(cwd, empty, "first", { run: "123-1" });
    saveMetrics(cwd, { ...empty, coverage: { "a.ts": plan.date } }, "second", { run: "123-2" });
    expect(loadMetrics(cwd).coverage).toEqual({ "a.ts": plan.date });
    expect(git("show", "dreaming/metrics~1:README.md")).toBe("first");
    expect(JSON.parse(git("show", "dreaming/metrics:vercel.json")).git.deploymentEnabled).toBe(false);
    expect(git("status", "--porcelain")).toBe("");
    expect(git("branch", "--show-current")).toBe("trunk");
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

it("audits a foreign repository without MGR, scores a blinded case and rejects partial review", () => {
  const cwd = mkdtempSync(join(tmpdir(), "portable-audit-"));
  const script = join(process.cwd(), "scripts/dreaming/audit.mjs");
  const run = (bin: string, ...args: string[]) => execFileSync(bin, args, { cwd, encoding: "utf8",
    env: { ...process.env, AUDIT_DATE: "2026-04-02", AUDIT_SCOPE: "", AUDIT_RULE: "" }, stdio: "pipe" });
  const save = (path: string, data: unknown) => writeFileSync(join(cwd, path), JSON.stringify(data));
  try {
    run("git", "init", "-q", "-b", "trunk");
    writeFileSync(join(cwd, "total.py"), "# round only at checkout\nreturn round(price) * count\n");
    run("git", "add", "total.py");
    run("git", "-c", "user.email=a@example.invalid", "-c", "user.name=Fixture", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "baseline");
    const assignment = JSON.parse(run("node", script, "plan"));
    save("plan.json", assignment);
    const { head, targets } = assignment;
    expect(targets).toEqual(["total.py"]);
    const envelope = { version: 1, head, inspected: targets };
    const evidence = [{ path: "total.py", line: 2, quote: "return round(price) * count" }];
    const action = parse(readFileSync("scripts/dreaming/review/action.yml", "utf8"));
    const extract = (stage: string, result: object) => {
      const step = action.runs.steps.find((s: { name: string }) => s.name === `Save ${stage} result`);
      save("execution.json", [{ type: "assistant", content: "private intermediate content" }, { type: "result", ...result }]);
      run("bash", "-ec", `EXECUTION_FILE=execution.json\n${step.run}`);
    };
    for (const stage of ["investigation", "verification"]) {
      expect(() => extract(stage, { subtype: "success", is_error: false, result: "No file written" })).toThrow();
      expect(() => extract(stage, { subtype: "error", is_error: true, structured_output: { findings: [], verdicts: [] } })).toThrow();
    }
    const investigation = { ...envelope, findings: [{ rule: "CON-002", concept: "price", paths: targets,
      title: "Rounding before multiplication", impact: "Two half units total zero", expected: "Round the checkout total",
      evidence, fix: "Multiply before rounding", risk: "Check credit rounding", acceptance: "Two half units total one", sensitive: false }] };
    extract("investigation", { subtype: "success", is_error: false, structured_output: investigation });
    const verdict = { finding: 0, verdict: "confirmed", severity: "P2", confidence: "C3", sensitive: false, evidence,
      refutation: { attempt: "Check whether rounding each unit is required", outcome: "survives", reason: "The contract requires checkout rounding",
        evidence: [{ path: "total.py", line: 1, quote: "# round only at checkout" }] } };
    extract("verification", { subtype: "success", is_error: false, structured_output: { ...envelope, verdicts: [verdict] } });
    writeFileSync(join(cwd, "bundle.json"), run("node", script, "bundle"));
    const report = run("node", script, "report", "bundle.json");
    expect(report).toContain("P2 C3 CON-002");
    save("answers.json", [{ rule: "CON-002", concept: "price", path: "total.py", severity: "P2" }]);
    expect(JSON.parse(run("node", script, "evaluate", "answers.json")).detected).toBe(1);
    save("verification.json", { ...envelope, inspected: [], verdicts: [verdict] });
    expect(() => run("node", script, "bundle")).toThrow(/did not inspect/);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});
it("runs every reviewer on the recorded model and effort, never a moving alias", () => {
  const source = readFileSync("scripts/dreaming/review/action.yml", "utf8");
  const calls = parse(source).runs.steps.filter((step: { uses?: string }) => step.uses?.includes("claude-code-action"));
  expect(calls).toHaveLength(2);
  for (const call of calls) expect(call.with.claude_args).toMatch(/^\$\{\{ steps\.schema\.outputs\.reviewer \}\} /);
  const output = execFileSync(process.execPath, ["scripts/dreaming/model-output.mjs"], { encoding: "utf8" });
  expect(output).toContain(`reviewer=--model ${model} --effort ${effort}\n`);
  expect(model).toMatch(/^claude-[a-z]+-\d/);
});
it("keeps model steps out of write-authorized jobs", () => {
  const workflow = parse(readFileSync(".github/workflows/dreaming-maintenance.yml", "utf8"));
  for (const job of Object.values<{ permissions: Record<string, string>; steps: { uses?: string }[] }>(workflow.jobs)) {
    if (job.steps.some(step => step.uses?.includes("claude-code-action") || step.uses === "./scripts/dreaming/review")) {
      expect(Object.values(job.permissions)).not.toContain("write");
    }
  }
});
