// Replay confirmed misses and correct controls without a writer or publisher.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { prepareGuide, replayGuide, reviewGuide } from "./guide-accuracy";
import { selectReplay } from "./guide-replay";
import type { ReviewMeter } from "./guide-reviewer";

// Freeze real evidence, not the current checkout's evolving behavior or guides.
const snapshot = "ab547bf05f79dcd2c4caf628173fd2e99276f1a0";
const sources = [
  "components/mgr/e.tsx", "components/ui/item.tsx", "lib/mgr/labels.ts", "lib/mgr/enums.ts",
  "app/(app)/settings/page.tsx", "components/mgr/views/settings.tsx", "lib/mgr/settings-view.ts", "tests/settings-view.test.ts",
  "app/(app)/kegs/customers/[customerId]/page.tsx", "components/mgr/views/keg-balance.tsx", "lib/mgr/keg-balance-view.ts",
  "lib/mgr/supply-workflow.ts", "tests/kegs-view.test.ts", "tests/supply-workflow.test.ts",
  "lib/commands/taproom.ts", "lib/keg-deposits.ts", "tests/supply-read-completeness.test.ts",
  "app/(app)/kegs/event-form.tsx", "components/mgr/views/keg-event-form.tsx", "components/mgr/command-form.tsx",
  "lib/mgr/keg-fleet-view.ts", "tests/fixtures/kegs.ts", "tests/capped-db.ts",
  "app/(app)/menu/page.tsx", "components/mgr/views/pos-controls.tsx", "lib/mgr/pos-view.ts",
  "lib/mgr/integration-availability.ts", "tests/pos-ui.test.ts",
  "app/(portal)/portal/account/page.tsx", "components/mgr/views/portal-account.tsx", "lib/mgr/portal-account-view.ts",
  "lib/commands/portal.ts", "lib/mgr/ship-to-view.ts", "tests/portal-account-view.test.ts",
  "tests/fixtures/portal-account.ts", "tests/fixtures/demo.ts",
];

// The revision pins the file contents; identify the selection separately.
const manifest = createHash("sha256").update(JSON.stringify(sources.toSorted())).digest("hex").slice(0, 12);

// Adapted from the corrections in #2155 and #2178. Split opposite claims
// between two fresh reviews so the reviewer never sees both alternatives.
const topics = [
  { anchor: "settings", wrong: "Open **Settings → People and places → Sale channels**.",
    right: "Open **Settings → Sales and fulfillment → Sale channels**." },
  { anchor: "kegs", wrong: "Each row with kegs out has **Record return**.",
    right: "**Record return** appears only when the customer has kegs out and the pool is in service." },
  { anchor: "menu", wrong: "If Square isn't available on this deployment, nobody gets a setup button in Menu, even when Square is connected and no location is mapped.",
    right: "If Square is disconnected and unavailable, Menu shows no setup button even for an Admin." },
  { anchor: "account", wrong: "On Account, each ship-to shows its city and state below the label.",
    right: "On Account, each ship-to shows the city and state when available, plus the country for addresses outside the US." },
];

type Verdict = "accurate" | "incorrect" | "unresolved";
type Case = { name: string; expected: Exclude<Verdict, "unresolved"> };
type Result = Case & { actual: Verdict };

export function scoreGuideCases(results: Result[]) {
  let caught = 0, accepted = 0, unsafe = 0, falseCorrections = 0, unresolved = 0;
  for (const { expected, actual } of results) {
    if (actual === "unresolved") unresolved++;
    else if (expected === "incorrect") {
      if (actual === "incorrect") caught++;
      else unsafe++;
    } else if (actual === "accurate") accepted++;
    else falseCorrections++;
  }
  return { correct: caught + accepted, total: results.length, caught, accepted, unsafe, falseCorrections, unresolved };
}

function withSnapshot<T>(revision: string, paths: string[], run: () => T) {
  const root = mkdtempSync(join(tmpdir(), "guide-benchmark-"));
  const repo = join(root, "repo");
  const original = process.cwd();
  try {
    mkdirSync(join(repo, ".github"), { recursive: true });
    copyFileSync(".github/claude-ci-settings.json", join(repo, ".github/claude-ci-settings.json"));
    const archive = execFileSync("git", ["--literal-pathspecs", "archive", revision, "--", ...paths], { maxBuffer: 128 * 1024 * 1024 });
    execFileSync("tar", ["-xf", "-", "-C", repo], { input: archive });
    process.chdir(repo);
    process.env.RUNNER_TEMP = root;
    process.env.GITHUB_STEP_SUMMARY = join(root, "summary");
    git("init", "-q");
    mkdirSync("content/docs", { recursive: true });
    return run();
  } finally {
    process.chdir(original);
    rmSync(root, { recursive: true, force: true });
  }
}

function git(...args: string[]) {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

function replay(id: number) {
  const { revision, claim } = selectReplay(readFileSync(0, "utf8"), id);
  // Only trusted, locally available dev history can supply source files.
  git("merge-base", "--is-ancestor", revision, "origin/dev");
  return withSnapshot(revision, ["app", "components", "lib", "tests", "supabase/migrations"], () => {
    const lines = claim.diff.filter(line => line.startsWith("+")).map(line => line.slice(1));
    writeFileSync(claim.path, [`## Guide [#${claim.anchor ?? "replay"}]`, "", ...lines, ""].join("\n"));
    git("add", ".");
    return replayGuide(claim);
  });
}

type Run = { results: Result[]; elapsedMs: number; costUsd: number | null; calls: number };
type Model = ReviewMeter["model"];

function runSet(round: number, live: boolean, models: Model[]) {
  return withSnapshot(snapshot, sources, () => {
    const start = performance.now();
    const cases = new Map<string, Case & { claim: string }>();
    const pages = new Map<string, string[]>();
    for (const [index, topic] of topics.entries()) {
      const guide = topic.anchor === "account" ? "portal" : "staff";
      const path = `content/docs/${guide}-guide.mdx`;
      const lines = pages.get(path) ?? [];
      const heading = topic.anchor === "kegs" ? "Customer keg balance" : topic.anchor;
      lines.push(`## ${heading} [#${topic.anchor}]`, "");
      const wrong = index % 2 === round;
      const claim = wrong ? topic.wrong : topic.right;
      cases.set(`${path}:${lines.length + 1}`, { name: topic.anchor, expected: wrong ? "incorrect" : "accurate", claim });
      lines.push(claim, "");
      pages.set(path, lines);
    }
    for (const [path, lines] of pages) writeFileSync(path, lines.filter(line => !line || line.startsWith("##")).join("\n"));
    git("add", ".");
    const baseline = git("write-tree");
    for (const [path, lines] of pages) writeFileSync(path, lines.join("\n"));
    git("add", "content/docs");
    const plan = prepareGuide(baseline, "0", baseline);
    if (!plan || plan.changes.length !== cases.size) throw new Error("Benchmark claim count changed");
    const assigned = plan.changes.map(({ id, path, line, diff, readFirst }) => {
      const key = `${path}:${line}`;
      const item = cases.get(key);
      if (!item || !diff.includes(`+${item.claim}`) || !readFirst?.length) throw new Error(`Benchmark evidence missing at ${key}`);
      cases.delete(key);
      return { id, name: item.name, expected: item.expected };
    });
    const runs = new Map<Model, Run>();
    if (!live) return runs;
    const initial: ReviewMeter = { model: "sonnet", costUsd: 0, calls: 0 };
    const pending = reviewGuide(plan, "0", false, initial);
    const sharedMs = performance.now() - start;
    for (const model of models) {
      // Fork the exact same pending work. Neither arm sees the other's answer.
      const branch = structuredClone({ ...plan, changes: pending });
      const meter = { ...initial, model };
      const retryStart = performance.now();
      const remaining = pending.length ? reviewGuide(branch, "0", true, meter) : [];
      const elapsedMs = Math.round(sharedMs + performance.now() - retryStart);
      const results = assigned.map(({ id, ...item }): Result => {
        if (remaining.some(change => change.id === id)) return { ...item, actual: "unresolved" };
        const corrected = branch.findings.some(finding => finding.id === id);
        return { ...item, actual: corrected ? "incorrect" : "accurate" };
      });
      runs.set(model, { results, elapsedMs, costUsd: meter.costUsd, calls: meter.calls });
    }
    return runs;
  });
}

function measure(models: Model[]) {
  const totals = new Map<Model, Run>();
  for (const round of [0, 1]) {
    for (const [model, run] of runSet(round, true, models)) {
      const total = totals.get(model) ?? { results: [], elapsedMs: 0, costUsd: 0, calls: 0 };
      total.results.push(...run.results);
      total.elapsedMs += run.elapsedMs;
      total.calls += run.calls;
      total.costUsd = total.costUsd === null || run.costUsd === null ? null : total.costUsd + run.costUsd;
      totals.set(model, total);
    }
  }
  return totals;
}

export function promotionGate(pairs: { sonnet: Run; opus: Run }[]) {
  const summarize = (model: Model) => {
    const runs = pairs.map(pair => pair[model]);
    const costUsd = runs.some(run => run.costUsd === null) ? null : runs.reduce((sum, run) => sum + run.costUsd!, 0);
    return { ...scoreGuideCases(runs.flatMap(run => run.results)), costUsd,
      elapsedMs: runs.reduce((sum, run) => sum + run.elapsedMs, 0), calls: runs.reduce((sum, run) => sum + run.calls, 0) };
  };
  const sonnet = summarize("sonnet"), opus = summarize("opus");
  const complete = pairs.length >= 3 && pairs.every(pair => [pair.sonnet, pair.opus].every(run =>
    run.results.length === topics.length * 2 && topics.every(({ anchor }) =>
      ["accurate", "incorrect"].every(label => run.results.some(r => r.name === anchor && r.expected === label)))));
  const promote = complete && opus.correct === opus.total && opus.correct > sonnet.correct
    && opus.costUsd !== null && sonnet.costUsd !== null && opus.costUsd <= sonnet.costUsd
    && opus.elapsedMs <= sonnet.elapsedMs;
  return { promote, sonnet, opus };
}

function compare() {
  const pairs = [];
  for (let i = 0; i < 3; i++) {
    const runs = measure(i % 2 ? ["opus", "sonnet"] : ["sonnet", "opus"]);
    const pair = { sonnet: runs.get("sonnet")!, opus: runs.get("opus")! };
    pairs.push(pair);
    console.log(JSON.stringify({ repetition: i + 1, ...pair }));
  }
  const gate = promotionGate(pairs);
  console.log(JSON.stringify({ snapshot, manifest, ...gate }));
  if (!gate.promote) process.exitCode = 1;
}

if (import.meta.main) {
  const mode = process.argv[2];
  if (mode === "--replay" ? process.argv.length !== 4 || !/^[1-9]\d*$/.test(process.argv[3])
    : process.argv.length !== 3 || !["--dry-run", "--baseline", "--live", "--compare"].includes(mode)) {
    throw new Error("Usage: bun scripts/guide-benchmark.ts --dry-run|--baseline|--live|--compare|--replay ID");
  }
  if (process.env.GIT_DIR || process.env.GIT_WORK_TREE || process.env.GIT_INDEX_FILE) throw new Error("Run outside Git hooks");
  const path = ".github/workflows/documentation-agent.yml";
  // Compare prompts, not historical executable code. Both use today's verifier.
  const workflow = parse(mode === "--baseline"
    ? execFileSync("git", ["show", `${snapshot}:${path}`], { encoding: "utf8" })
    : readFileSync(path, "utf8"));
  const step = workflow.jobs.maintain.steps.find((step: { id?: string }) => step.id === "accuracy_check_0");
  if (!step?.env?.REVIEW_PROMPT) throw new Error("Missing guide reviewer prompt");
  process.env.REVIEW_PROMPT = step.env.REVIEW_PROMPT;
  if (mode === "--replay") {
    try {
      const verdict = replay(Number(process.argv[3]));
      console.log(`Replayed guide claim: ${verdict}. No patch published.`);
      if (verdict === "unresolved") process.exitCode = 1;
    } catch {
      console.error("Cannot replay claim. Check the decrypted record, claim ID, dev history and reviewer access.");
      process.exitCode = 1;
    }
  } else if (mode === "--compare") compare();
  else if (mode === "--dry-run") {
    for (const round of [0, 1]) runSet(round, false, []);
    console.log(`Validated ${topics.length * 2} claims at ${snapshot}, manifest ${manifest} (${sources.length} files). No model calls.`);
  } else {
    const run = measure(["sonnet"]).get("sonnet")!;
    const score = scoreGuideCases(run.results);
    console.log(JSON.stringify({ mode, snapshot, manifest, ...score, ...run }));
    if (score.correct !== score.total) process.exitCode = 1;
  }
}
