// Replay confirmed misses and correct controls without a writer or publisher.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { prepareGuide, reviewGuide } from "./guide-accuracy";

// Freeze real evidence, not the current checkout's evolving behavior or guides.
const snapshot = "ab547bf05f79dcd2c4caf628173fd2e99276f1a0";
const sources = [
  "app/(app)/settings/page.tsx", "components/mgr/views/settings.tsx", "lib/mgr/settings-view.ts", "tests/settings-view.test.ts",
  "app/(app)/kegs/customers/[customerId]/page.tsx", "components/mgr/views/keg-balance.tsx", "lib/mgr/keg-balance-view.ts",
  "lib/mgr/supply-workflow.ts", "tests/kegs-view.test.ts", "tests/supply-workflow.test.ts",
  "lib/commands/taproom.ts", "lib/keg-deposits.ts", "tests/supply-read-completeness.test.ts",
  "app/(app)/menu/page.tsx", "components/mgr/views/pos-controls.tsx", "lib/mgr/pos-view.ts",
  "lib/mgr/integration-availability.ts", "tests/pos-ui.test.ts",
  "app/(portal)/portal/account/page.tsx", "components/mgr/views/portal-account.tsx", "lib/mgr/portal-account-view.ts",
  "lib/mgr/ship-to-view.ts", "tests/portal-account-view.test.ts",
];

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

function runSet(round: number, live: boolean) {
  const root = mkdtempSync(join(tmpdir(), "guide-benchmark-"));
  const repo = join(root, "repo");
  const original = process.cwd();
  try {
    mkdirSync(join(repo, ".github"), { recursive: true });
    copyFileSync(".github/claude-ci-settings.json", join(repo, ".github/claude-ci-settings.json"));
    const archive = execFileSync("git", ["--literal-pathspecs", "archive", snapshot, "--", ...sources]);
    execFileSync("tar", ["-xf", "-", "-C", repo], { input: archive });
    process.chdir(repo);
    process.env.RUNNER_TEMP = root;
    process.env.GITHUB_STEP_SUMMARY = join(root, "summary");
    const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
    git("init", "-q");
    mkdirSync("content/docs", { recursive: true });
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
    if (!live) return [];
    const pending = reviewGuide(plan, "0", false);
    const remaining = pending.length ? reviewGuide({ ...plan, changes: pending }, "0", true) : [];
    return assigned.map(({ id, ...item }): Result => {
      if (remaining.some(change => change.id === id)) return { ...item, actual: "unresolved" };
      const corrected = plan.findings.some(finding => finding.id === id);
      return { ...item, actual: corrected ? "incorrect" : "accurate" };
    });
  } finally {
    process.chdir(original);
    rmSync(root, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const mode = process.argv[2];
  if (process.argv.length !== 3 || !["--dry-run", "--baseline", "--live"].includes(mode)) {
    throw new Error("Usage: bun scripts/guide-benchmark.ts --dry-run|--baseline|--live");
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
  const live = mode !== "--dry-run";
  const start = performance.now();
  const results = [0, 1].flatMap(round => runSet(round, live));
  if (live) {
    const elapsedMs = Math.round(performance.now() - start);
    const score = scoreGuideCases(results);
    console.log(JSON.stringify({ mode, snapshot, elapsedMs, ...score, results }));
    if (score.correct !== score.total) process.exitCode = 1;
  } else console.log(`Validated ${topics.length * 2} claims at ${snapshot}. No model calls.`);
}
