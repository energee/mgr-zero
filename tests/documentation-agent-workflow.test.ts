// Exercises the documentation workflow's real publication shell across an intervening dev update.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";
// yaml is installed through fumadocs, as in dreaming-workflow.test.ts; no new dependency.
import { parse } from "yaml";
import { backlog } from "../scripts/documentation-backlog";
import { selectReplay } from "../scripts/guide-replay";
import { installMdxValidation } from "./doc-validation-fixture";

const load = (source: string) => parse(source) as Workflow;
type Step = { id?: string; name?: string; uses?: string; run?: string; if?: string; env?: Record<string, string>; with?: { path?: string; ref?: string; "fetch-depth"?: number } };
type Workflow = {
  on: { pull_request: { branches: string[] } };
  jobs: {
    backlog: { if: string };
    maintain: { if: string; steps: Step[]; outputs: Record<string, string> };
    report: { steps: Step[] };
    publish: { if: string; steps: Step[] };
  };
};
const source = readFileSync(".github/workflows/documentation-agent.yml", "utf8");
const workflow = load(source);
const collectFindings = workflow.jobs.maintain.steps.find(step => step.name === "Collect guide findings")!.run!;
const guides = ["index", "staff-guide", "portal-guide"].map((name) => `content/docs/${name}.mdx`);
// Hooks export GIT_DIR and friends; never let fixture commands reach the real repository.
const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (key.startsWith("GIT_")) delete env[key];
}

function command(cwd: string, executable: string, args: string[]) {
  return spawnSync(executable, args, { cwd, env, encoding: "utf8" });
}
function git(cwd: string, ...args: string[]) {
  const result = command(cwd, "git", args);
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

function pendingClaims(root: string) {
  return JSON.parse(readFileSync(join(root, "guide-review.json"), "utf8")).changes;
}

function settingsReviewRepo(root: string) {
  const repo = join(root, "repo");
  mkdirSync(join(repo, "content/docs"), { recursive: true });
  installMdxValidation(repo, "guides");
  git(repo, "init", "-b", "dev");
  mkdirSync(join(repo, "app/(app)/settings"), { recursive: true });
  mkdirSync(join(repo, "lib"));
  writeFileSync(join(repo, "app/(app)/settings/page.tsx"), 'import { Settings } from "@/components/mgr/views/settings";');
  writeFileSync(join(repo, "components/mgr/views/settings.tsx"), 'import { canRetrySync } from "@/lib/settings";\n{canRetrySync && E.btn("Retry sync")}');
  writeFileSync(join(repo, "lib/settings.ts"), 'export const canRetrySync = role === "admin";');
  writeFileSync(join(repo, guides[1]), "## Settings [#settings]\n\n");
  return repo;
}

// Feed the real publication gate an SDK transcript from a separate read-only review.
function reviewGuide(repo: string, attempt: number, correction = "", {
  retry = false, badId, refs, incompleteId, correctionId, failure, recoverCitation, testReview = [], testReads = [], finalTests, challenge, citationRetry, event = env.GITHUB_EVENT_NAME, recipient,
}: {
  retry?: boolean; badId?: number; refs?: string[]; incompleteId?: number;
  correctionId?: number; recoverCitation?: number; recipient?: string;
  testReview?: { path: string; relevance: string; reason: string }[];
  testReads?: (string | { path: string; offset: number; limit: number; denied?: boolean })[];
  finalTests?: "complete" | "skip range" | "omit assessment" | "skip covering read" | "inconclusive" | "missing assertion" | "blank reason"
    | "late" | "wrong file" | "correction" | "unread late" | "late inconclusive" | "changed tree"
    | "second covers" | "second unread" | "second unrelated" | "contradictory test" | "mixed second"
    | "cited conflict" | "unread conflict" | "wrong assertion conflict" | "second conflict" | "mixed conflict";
  challenge?: "consistent" | "inconclusive" | "contradiction" | "substitute" | "sensitive" | "oversized";
  citationRetry?: "recover" | "repeat" | "substitute" | "reverse" | "changed outcome" | "no fresh read" | "correction" | "unread test";
  event?: string;
  failure?: "fails" | "recovers" | "malformed" | "auth" | "unavailable" | "executed";
} = {}) {
  const root = resolve(repo, "..");
  const file = ".docs-guide-review.json";
  const source = "components/mgr/views/settings.tsx";
  const evidence = refs ? refs.filter(ref => !ref.includes("-ui")).map(ref => ({ ref })) : [{ path: source, quote: "<h2>Sales and fulfillment</h2>" }];
  const reviews = pendingClaims(root).map(({ id }: { id: number }) => ({
    id, verdict: id === incompleteId ? "incomplete" : correction && (!correctionId || correctionId === id) ? "incorrect" : "accurate", correction, checks: [],
    testReview, rendering: finalTests ? [{ ref: `C${id}-ui1` }] : refs?.filter(ref => ref.includes("-ui")).map(ref => ({ ref })) ?? [],
    counterexamples: testReview.length || finalTests || challenge ? [{
      kind: "permissions", scenario: challenge === "substitute" ? "Admin" : "Operator is not an admin",
      observed: "No retry control", outcome: challenge === "substitute" ? "consistent" : challenge ?? "consistent",
    }] : [],
    evidence: finalTests ? [{ ref: `C${id}-rule1` }] : id === badId ? [
      { path: source, quote: "private invented heading" },
      { path: source, quote: 'E.nav("Sale channels")' },
      { path: "lib/channels.ts", quote: "channelName" },
      { path: "../private.ts", quote: "private data" },
    ] : evidence,
  }));
  if (challenge === "sensitive" || challenge === "oversized") {
    for (const row of reviews) {
      row.rendering = [{ ref: `C${row.id}-ui1` }];
      row.evidence = [{ ref: `C${row.id}-rule1` }];
      row.counterexamples[0].outcome = row.id === 1 ? "inconclusive" : "consistent";
    }
    reviews[0].counterexamples[0].scenario = challenge === "sensitive" ? "Wrong password" : "Long scenario ".repeat(20);
  }
  const files = refs ? [file, ...testReads] : [file, source, ...testReads];
  // The subprocess sees only its batch. Record exactly which claims the gate
  // asked it to check, including calls made after a writer repair.
  mkdirSync(join(root, ".local/bin"), { recursive: true });
  writeFileSync(join(root, ".local/bin/claude"), `#!${process.execPath}
const { appendFileSync, readFileSync } = require("node:fs");
const batch = JSON.parse(readFileSync("${file}", "utf8"));
const ids = batch.map(change => change.id);
appendFileSync("../calls", JSON.stringify(ids) + "\\n");
const emit = message => console.log(JSON.stringify(message));
const failure = ${JSON.stringify(failure)};
const failing = failure && ids.includes(14) && (failure === "fails" || !require("node:fs").existsSync("../failed-call"));
if (failing) {
  appendFileSync("../failed-call", "failed");
  console.error("private-secret stderr");
  if (failure === "auth") emit({ type: "assistant", error: "authentication_failed", message: { content: "private-secret" } });
  if (failure === "unavailable" || failure === "executed") {
    emit({ type: "system", subtype: "init", tools: ["Glob", "Read"] });
    emit({ type: "assistant", message: { content: [{ type: "tool_use", name: "Grep", id: "search", input: { pattern: "private-secret" } }] } });
    emit({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "search", is_error: failure === "unavailable",
      content: failure === "unavailable" ? "<tool_use_error>Error: No such tool available: Grep</tool_use_error>" : "private-secret" }] } });
  } else if (failure !== "malformed") process.exit(1);
}
const reviews = ${JSON.stringify(reviews)}.filter(review => ids.includes(review.id));
const files = ${JSON.stringify(files)};
const citationRetry = ${JSON.stringify(citationRetry)};
if (citationRetry && (batch[0].challenges || batch[0].missing?.includes("independent universal review"))) {
  const row = reviews[0];
  if (batch[0].missing?.includes("independent universal review") || batch[0].challenges?.length === 2) {
    row.counterexamples.push({ kind: "permissions", scenario: "Admin without sync access", observed: "No retry control", outcome: "consistent" });
  }
  const repeat = require("node:fs").existsSync("../bad-quote");
  if (!repeat || citationRetry === "repeat") {
    appendFileSync("../bad-quote", "retry");
    row.evidence = [{ path: "lib/settings.ts", quote: "private unmatched quote" }];
  } else if (citationRetry === "substitute") row.counterexamples.at(-1).scenario = "Admin";
  else if (citationRetry === "reverse") {
    row.verdict = "accurate";
    row.correction = "";
    row.counterexamples[0].outcome = "consistent";
  } else if (citationRetry === "changed outcome") row.counterexamples[0].outcome = "consistent";
  else if (citationRetry === "no fresh read") files.splice(1);
  if (repeat) appendFileSync("../recitation", JSON.stringify(batch));
}
const finalTests = ${JSON.stringify(finalTests)};
const prompt = finalTests && readFileSync(0, "utf8").trim();
const final = prompt && prompt.endsWith("]");
const schema = JSON.parse(process.argv[process.argv.indexOf("--json-schema") + 1]);
const testsOnly = !schema.properties.reviews;
const second = prompt && prompt.includes("Independent second opinion");
const opinion = ["second covers", "second unread", "second unrelated", "mixed second", "second conflict"].includes(finalTests);
const conflict = finalTests?.endsWith(" conflict");
const late = opinion || conflict || ["late", "wrong file", "correction", "unread late", "late inconclusive", "contradictory test"].includes(finalTests);
if (late && !testsOnly) {
  // Supply the newly found rule but no TSX: the rendering was already verified.
  for (const row of reviews) row.rendering = [];
} else if (finalTests && !final) {
  // A still-incomplete factual verdict must take the normal citation retries.
  for (const row of reviews) row.verdict = "incomplete";
}
if (testsOnly) {
  files.splice(1);
  appendFileSync("../test-tasks", JSON.stringify(batch) + "\\n");
}
if (final) {
  const plan = JSON.parse(prompt.split("\\n").at(-1));
  for (const { path, offsets, claims } of plan) {
    const covers = path === "tests/retry.test.ts";
    for (const offset of offsets) {
      if (finalTests === "skip range" && offset === 301) continue;
      if ((finalTests === "skip covering read" || finalTests === "unread late" || finalTests === "unread conflict" || (second && finalTests === "second unread")) && covers) continue;
      if ((finalTests === "mixed second" || finalTests === "mixed conflict") && !covers) continue;
      files.push({ path, offset, limit: 300 });
    }
    for (const id of claims) {
      const row = reviews.find(review => review.id === id);
      row.testReview.push({ path, relevance: covers ? "covers" : "different", reason: covers ? "Admin can retry sync" : "Only checks the label" });
      if (covers) row.evidence.push({ ref: "C" + id + "-test1" });
    }
  }
}
// Follow the required schema slots, not the order of the returned rows.
const output = testsOnly ? {} : { reviews };
if (schema.required.includes("assessments")) {
  output.assessments = {};
  for (const key of schema.properties.assessments.required) {
    const claim = batch.find(change => change.relatedTests.some(test => test.key === key));
    const { path } = claim.relatedTests.find(test => test.key === key);
    const row = reviews.find(review => review.id === claim.id);
    const index = row.testReview.findIndex(entry => entry.path === path);
    const decision = index >= 0 ? row.testReview.splice(index, 1)[0] : { relevance: "different", reason: "Only checks the label" };
    if (final && finalTests === "omit assessment" && claim.id === 2 && path === "tests/display.test.ts") continue;
    if (final && finalTests === "inconclusive" && claim.id === 2) decision.relevance = "inconclusive";
    if (final && finalTests === "blank reason" && claim.id === 2) {
      // Simulate StructuredOutput correcting a rejected whitespace-only reason
      // before this call returns; an unconstrained schema would let it through.
      const reason = schema.properties.assessments.properties[key].properties.reason;
      if (new RegExp(reason.pattern).test("   ")) decision.reason = "   ";
    }
    if (!final && finalTests === "missing assertion" && path === "tests/retry.test.ts") decision.relevance = "covers";
    output.assessments[key] = { relevance: decision.relevance, reason: decision.reason };
    if (testsOnly) {
      const slot = output.assessments[key];
      if (finalTests === "late inconclusive" || (!second && opinion && path === "tests/retry.test.ts")) slot.relevance = "inconclusive";
      if (finalTests === "contradictory test") slot.relevance = "contradiction";
      if (second && finalTests === "second unrelated") slot.relevance = "different";
      slot.assertion = slot.relevance !== "covers" ? "" : finalTests === "wrong file" ? 'expect(label).toBe("Settings");' : "expect(canRetrySync).toBe(true);";
      if (conflict && (!opinion || second)) {
        slot.relevance = "contradiction";
        slot.reason = "private test explanation";
        slot.assertion = finalTests === "wrong assertion conflict" ? 'expect(label).toBe("Settings");' : "expect(canRetrySync).toBe(true);";
      }
    }
  }
}
for (const [index, file] of files.entries()) {
  const { path, offset, limit, denied } = typeof file === "string" ? { path: file } : file;
  const id = "read-" + index;
  const start = (offset || 1) - 1;
  const lines = readFileSync(path, "utf8").split("\\n").map((line, i) => (i + 1) + "→" + line);
  const content = lines.slice(start, start + (limit ?? lines.length)).join("\\n");
  emit({ type: "assistant", message: { content: [{ type: "tool_use", name: "Read", id, input: { file_path: path, offset, limit } }] } });
  emit({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error: denied }] } });
}
const recoverCitation = ${JSON.stringify(recoverCitation)};
if (recoverCitation && ids.includes(recoverCitation) && !require("node:fs").existsSync("../citation-gap")) {
  appendFileSync("../citation-gap", "retry");
  reviews.find(review => review.id === recoverCitation).evidence = [{ ref: "C999-ui1" }];
}
if (failing && failure === "malformed") {
  reviews[0].verdict = "incorrect";
  reviews[0].correction = "private-secret correction from malformed response";
  reviews.pop();
}
emit({ type: "result", subtype: "success", is_error: false, structured_output: output });
`, { mode: 0o700 });
  const step = workflow.jobs.maintain.steps.find(step => step.id === `accuracy_check_${attempt}${retry ? "_retry" : ""}`)!;
  return spawnSync("bash", ["-e", "-c", step.run!], {
    cwd: repo, encoding: "utf8", env: { ...env, GITHUB_EVENT_NAME: event, HOME: root, RUNNER_TEMP: root, REVIEW_PROMPT: step.env!.REVIEW_PROMPT, CLAUDE_CODE_OAUTH_TOKEN: "",
      DREAMING_TRIAGE_PUBLIC_KEY: recipient,
      GITHUB_OUTPUT: join(root, "output"), GITHUB_STEP_SUMMARY: join(root, "summary") },
  });
}

function publication(root: string, edit: (repo: string) => void, intervene?: (repo: string) => void, pending?: string) {
  const repo = join(root, "repo");
  mkdirSync(join(repo, "content/docs"), { recursive: true });
  git(repo, "init", "-b", "dev");
  git(repo, "config", "user.name", "Fixture");
  git(repo, "config", "user.email", "fixture@example.invalid");
  git(repo, "config", "core.hooksPath", "/dev/null");
  for (const guide of guides) writeFileSync(join(repo, guide), "original\n");
  installMdxValidation(repo, "guides");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "A audited revision");
  const output = join(root, "output");
  let baseline = "HEAD";
  if (pending) {
    git(repo, "switch", "-c", "proposal");
    writeFileSync(join(repo, pending), "pending instructions\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "Unreviewed guide changes");
    const tip = git(repo, "rev-parse", "HEAD");
    git(repo, "update-ref", "refs/remotes/origin/documentation/user-guide", tip);
    git(repo, "switch", "dev");
    writeFileSync(join(root, "gh"), `#!/bin/sh\necho 33:${tip}:dev\n`, { mode: 0o755 });
    const prepared = spawnSync("bash", [resolve("scripts/rolling-docs.sh"), "prepare", "documentation/user-guide"], {
      cwd: repo, env: { ...env, PATH: `${root}:${env.PATH}`, RUNNER_TEMP: root, GITHUB_OUTPUT: output }, encoding: "utf8",
    });
    if (prepared.status !== 0) throw new Error(prepared.stderr);
    baseline = readFileSync(output, "utf8").match(/^tree=(\w+)$/m)![1];
  }
  edit(repo);
  const validation = workflow.jobs.maintain.steps.find((step) => step.name === "Validate the generated guide")!.run!;
  const validated = spawnSync("bash", ["-e", "-o", "pipefail", "-c", `${collectFindings}\n${validation}`], {
    cwd: repo,
    env: { ...env, GITHUB_OUTPUT: output, RUNNER_TEMP: root, BASELINE: baseline },
    encoding: "utf8",
  });
  if (validated.status !== 0 || /changed=false|repair=true/.test(readFileSync(output, "utf8"))) {
    return { root, repo, validated, published: undefined, before: git(repo, "rev-parse", "HEAD") };
  }
  expect(existsSync(join(repo, "customer-guide.patch"))).toBe(false);
  const approved = reviewGuide(repo, 0);
  expect(approved.status, approved.stderr).toBe(0);
  const artifactPath = workflow.jobs.maintain.steps.find((step) => step.uses?.startsWith("actions/upload-artifact"))!.with!.path!.split("\n")[0];
  const artifact = join(root, "artifact");
  cpSync(join(repo, artifactPath), artifact, { recursive: true });
  rmSync(join(repo, artifactPath), { recursive: true, force: true });
  git(repo, "reset", "--hard", "HEAD");
  if (intervene) {
    intervene(repo);
    git(repo, "add", ".");
    git(repo, "commit", "-m", "B intervening update");
  }
  const before = git(repo, "rev-parse", "HEAD");
  expect(existsSync(join(repo, artifactPath))).toBe(false);
  expect(git(repo, "ls-tree", "--name-only", "HEAD", artifactPath)).toBe("");
  const downloadPath = workflow.jobs.publish.steps.find((step) => step.uses?.startsWith("actions/download-artifact"))!.with!.path;
  cpSync(artifact, join(repo, downloadPath ?? artifactPath), { recursive: true });
  const publish = workflow.jobs.publish.steps.find((step) => step.name === "Publish documentation pull request")!.run!;
  // Stop before all remote operations, but retain the actual apply and no-op guard.
  const shell = publish.slice(publish.indexOf("git checkout -B"), publish.indexOf('if [ "$EVENT_NAME"'));
  const published = command(repo, "bash", ["-e", "-o", "pipefail", "-c", `${shell}\ngit commit -m 'publication'`]);
  return { root, repo, validated, published, before };
}

function checkPublication(edit: (repo: string) => void, check: (result: ReturnType<typeof publication>) => void, intervene?: (repo: string) => void) {
  const root = mkdtempSync(join(tmpdir(), "docs-publication-"));
  try {
    check(publication(root, edit, intervene));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it("rotates older changes without missing a docs-only removal or exposing sensitive patch text", () => {
  const repo = mkdtempSync(join(tmpdir(), "guide-history-"));
  try {
    git(repo, "init", "-b", "dev");
    git(repo, "config", "user.name", "Fixture");
    git(repo, "config", "user.email", "fixture@example.invalid");
    git(repo, "config", "core.hooksPath", "/dev/null");
    mkdirSync(join(repo, "lib"));
    mkdirSync(join(repo, "content/docs"), { recursive: true });
    function commitChange(subject: string, date = "2026-01-01") {
      git(repo, "add", ".");
      const at = `${date}T12:00:00Z`;
      const commit = spawnSync("git", ["-c", "commit.gpgSign=false", "commit", "-qm", subject], {
        cwd: repo, env: { ...env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at }, encoding: "utf8",
      });
      expect(commit.status, commit.stderr).toBe(0);
    }
    function sample(date: string) {
      const run = command(repo, "bun", ["-e", `import { historySample } from ${JSON.stringify(resolve("scripts/guide-history.ts"))};
        console.log(JSON.stringify(historySample(Date.parse("${date}"))))`]);
      expect(run.status, run.stderr).toBe(0);
      return JSON.parse(run.stdout) as { subject: string }[];
    }
    writeFileSync(join(repo, guides[1]), "Old instructions\nRefuse part of a delivery\n");
    writeFileSync(join(repo, "lib/orders.ts"), "export const delivery = true;");
    commitChange("mixed");
    writeFileSync(join(repo, guides[1]), "Old instructions\n");
    commitChange("remove refusal instructions");
    writeFileSync(join(repo, "lib/orders.ts"), "export const password = 'private-value';");
    commitChange("orders");
    writeFileSync(join(repo, "lib/orders.ts"), "export const refusal = true;");
    commitChange("refusals");
    writeFileSync(join(repo, "lib/orders.ts"), "export const changed = true;");
    commitChange("too recent", "2026-03-01");

    expect(sample("2026-01-05")).toEqual([]);
    const first = sample("2026-03-02");
    expect(first).toEqual(sample("2026-03-08"));
    expect(first.map(item => item.subject)).toEqual([expect.stringMatching(/^(orders|refusals)$/), "remove refusal instructions", "mixed"]);
    expect(JSON.stringify(first)).toContain("-Refuse part of a delivery");
    expect(JSON.stringify(first)).not.toContain("private-value");
    expect(sample("2026-03-09")[0].subject).not.toBe(first[0].subject);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

it("gives the historical reader current counterparts without treating suggested files as changed anchors", () => {
  const root = mkdtempSync(join(tmpdir(), "guide-history-reads-"));
  try {
    const repo = join(root, "repo");
    mkdirSync(join(repo, "lib/commands"), { recursive: true });
    mkdirSync(join(repo, "content/docs/api"), { recursive: true });
    git(repo, "init", "-b", "dev");
    git(repo, "config", "user.name", "Fixture");
    git(repo, "config", "user.email", "fixture@example.invalid");
    git(repo, "config", "core.hooksPath", "/dev/null");
    function save(path: string, text: string) {
      writeFileSync(join(repo, path), text);
      git(repo, "add", path);
      const commit = spawnSync("git", ["commit", "-m", path], {
        cwd: repo, encoding: "utf8", env: { ...env, GIT_COMMITTER_DATE: "2001-01-01T12:00:00Z" },
      });
      expect(commit.status, commit.stderr).toBe(0);
    }
    const api = "content/docs/api/portal.mdx";
    const command = "lib/commands/portal.ts";
    save(api, "The buyer sees their account and sale channel.\n");
    save(command, "export const fields = ['name', 'ship_to'];\n");
    save(api, "The buyer sees their account and ship-to addresses.\n");
    save(guides[2], "## Account [#account]\nReview your address.\n");
    const start = spawnSync("bun", [resolve("scripts/guide-history.ts"), "start"], {
      cwd: repo, encoding: "utf8", env: { ...env, RUNNER_TEMP: root, GITHUB_OUTPUT: join(root, "output"),
        GITHUB_STEP_SUMMARY: join(root, "summary") },
    });
    expect(start.status, start.stderr).toBe(0);
    const checklist = JSON.parse(readFileSync(join(repo, ".docs-agent-history.json"), "utf8"));
    expect(checklist).toEqual(expect.arrayContaining([
      expect.objectContaining({ anchors: [api], readFirst: { source: command, document: api } }),
      expect.objectContaining({ anchors: [command], readFirst: { source: command, document: guides[2] } }),
    ]));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("daily documentation triage", () => {
  const repo = "example/brewery";
  const link = (id: number) => `[Artifact](https://github.com/${repo}/actions/runs/123/artifacts/${id})`;
  const issue = (number: number, area: string, severity = "P2") => ({
    number, title: `Docs gap: missing / ${area} [${severity}]`, user: { login: "github-actions[bot]" },
    body: `Private notes ${link(1)} ${link(2)} [Other](https://github.com/another/repo/actions/runs/9/artifacts/77)`,
  });

  it("routes work by ownership and urgency and exposes only the matching private observations", () => {
    const issues = [issue(2, "staff"), issue(3, "portal", "P0"), issue(4, "api"), issue(5, "operations", "P3")];
    const ids: string[] = [];
    const guides = backlog(repo, "guides", issues, id => {
      ids.push(id);
      return { created: "2026-12-20T10:00:00Z", items: [
        { category: "missing", area: "staff", detail: `Describe order recovery ${id}` },
        { category: "outdated", area: "staff", detail: "Unrelated" },
        { category: "missing", area: "api", detail: "Wrong audience" },
      ] };
    });
    expect(ids).toEqual(["1", "2"]);
    expect(guides.map(g => [g.number, g.details])).toEqual([[3, []], [2, ["Describe order recovery 1", "Describe order recovery 2"]], [5, []]]);
    expect(JSON.stringify(guides)).not.toContain("Private notes");
    expect(backlog(repo, "api", issues, () => undefined)).toEqual([
      { number: 4, category: "missing", area: "api", severity: "P2", details: [] },
    ]);
  });

  it("keeps every audit's findings since the ticket was last closed, reading each artifact once", () => {
    const created: Record<string, string> = { 1: "2026-12-20T10:00:00Z", 2: "2026-12-21T18:35:29Z", 3: "2026-12-22T01:11:04Z" };
    const body = [1, 2, 3, 3].map(link).join(" ");
    const reads: string[] = [];
    const guides = backlog(repo, "guides", [
      { ...issue(2, "staff"), body, closed: "2026-12-21T16:40:30Z" },
      { ...issue(3, "staff"), body },
    ], id => {
      reads.push(id);
      return { created: created[id], items: [{ category: "missing", area: "staff", detail: `Finding ${id}` }] };
    });
    expect(guides.map(g => g.details)).toEqual([["Finding 2", "Finding 3"], ["Finding 1", "Finding 2", "Finding 3"]]);
    expect(reads).toEqual(["1", "2", "3"]);
  });

  it("skips informational, malformed, foreign and pull request matches without fetching evidence", () => {
    const matches = [issue(1, "staff", "P4"), issue(2, "guess"), { ...issue(3, "staff"), user: { login: "outsider" } },
      { ...issue(4, "staff"), pull_request: {} }, { ...issue(5, "portal"), title: "Docs gap: missing / portal [P0] extra" }];
    expect(backlog(repo, "guides", matches, () => { throw new Error("Unexpected evidence request"); })).toEqual([]);
  });
});

describe("bounded guide proposals", () => {
  it.each(["daily", "full"])("rotates equally urgent tasks without removing other %s observations", mode => {
    const root = mkdtempSync(join(tmpdir(), "guide-proposal-"));
    try {
      const input = join(root, "docs-backlog.json");
      const file = join(root, "doc-findings.jsonl");
      const summary = join(root, "summary");
      const base = { area: "staff", severity: "P1", category: "missing" };
      const tasks = [
        { ...base, area: "api", severity: "P0", detail: "API only" },
        { ...base, severity: "P2", detail: "Later" },
        { ...base, detail: "Private order recovery" },
        { ...base, detail: "Private pickup steps" },
      ];
      const jsonl = tasks.map(task => JSON.stringify(task)).join("\n");
      for (const run of [1, 2, 3]) {
        if (mode === "daily") {
          writeFileSync(input, JSON.stringify([
            { ...base, details: tasks.slice(2).map(task => task.detail) },
            { ...base, severity: "P2", details: [] },
          ]));
        } else {
          rmSync(input, { force: true });
          writeFileSync(file, jsonl);
        }
        const result = spawnSync("bun", [resolve("scripts/guide-audit.ts"), "propose"], {
          cwd: root, encoding: "utf8", env: { ...env, RUNNER_TEMP: root, GITHUB_RUN_NUMBER: String(run), GITHUB_STEP_SUMMARY: summary },
        });
        expect(result.status, result.stderr).toBe(0);
        const expected = mode === "daily" && run === 3 ? { ...base, severity: "P2", detail: "" } : tasks[2 + (run - 1) % 2];
        expect(JSON.parse(readFileSync(input, "utf8"))).toEqual([expected]);
        expect(result.stdout + readFileSync(summary, "utf8")).not.toContain("Private");
        if (mode === "full") expect(readFileSync(file, "utf8")).toBe(jsonl);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([[0, 21], [0, 30], [0, 31], [0, 61], [1, 28], [2, 21], [2, 20]])("enforces the unsplit budget at attempt %i with %i claims", (attempt, count) => {
    const root = mkdtempSync(join(tmpdir(), "guide-task-cap-"));
    try {
      const repo = join(root, "repo");
      mkdirSync(join(repo, "content/docs"), { recursive: true });
      installMdxValidation(repo, "guides");
      git(repo, "init", "-b", "dev");
      git(repo, "add", ".");
      const baseline = git(repo, "write-tree");
      const output = join(root, "output");
      const steps = Array.from({ length: count }, (_, i) => `Step ${i + 1}.`);
      // One indivisible paragraph, or more than three tasks of independent steps.
      writeFileSync(join(repo, guides[1]), steps.join(count === 61 ? "\n\n" : " "));
      git(repo, "add", guides[1]);
      writeFileSync(output, "");
      const result = spawnSync("bun", ["scripts/guide-accuracy.ts", "prepare", baseline, String(attempt)], {
        cwd: repo, encoding: "utf8", env: { ...env, RUNNER_TEMP: root, GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: join(root, "summary") },
      });
      expect(existsSync(join(repo, "customer-guide.patch"))).toBe(false);
      if (count === 20) {
        expect(result.status, result.stderr).toBe(0);
        expect(readFileSync(output, "utf8").trim()).toBe("review=true");
        expect(pendingClaims(root)).toHaveLength(20);
        return;
      }
      expect(existsSync(join(root, "guide-review.json"))).toBe(false);
      if (attempt === 2) {
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain(`exceeds the 20-claim limit (${count})`);
        expect(readFileSync(output, "utf8")).toBe("");
      } else {
        expect(result.status, result.stderr).toBe(0);
        expect(readFileSync(output, "utf8").trim()).toBe("repair=true");
        expect(readFileSync(join(repo, ".docs-validation.txt"), "utf8")).toContain(`Reduce the changed-claim count by at least ${count - 20}.`);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("targeted accuracy evidence retry", () => {
  it.each(["passes", "fails", "recovers", "malformed", "auth", "retry", "executed", "unavailable"] as const)("keeps every batch behind the publication gate when a later batch %s", outcome => {
    const root = mkdtempSync(join(tmpdir(), "guide-batches-"));
    try {
      const repo = join(root, "repo");
      mkdirSync(join(repo, "content/docs"), { recursive: true });
      installMdxValidation(repo, "guides");
      git(repo, "init", "-b", "dev");
      git(repo, "add", ".");
      const baseline = git(repo, "write-tree");
      const lines = Array.from({ length: 25 }, (_, i) => `- Display label ${i + 1}.`);
      writeFileSync(join(repo, guides[1]), lines.join("\n") + "\n");
      git(repo, "add", guides[1]);
      const prepare = spawnSync("bun", ["scripts/guide-accuracy.ts", "prepare", baseline], {
        cwd: repo, encoding: "utf8", env: { ...env, RUNNER_TEMP: root, GITHUB_OUTPUT: join(root, "output") },
      });
      expect(prepare.status, prepare.stderr).toBe(0);
      const patch = join(repo, "customer-guide.patch");
      const first = reviewGuide(repo, 0, "", {
        failure: outcome === "passes" || outcome === "retry" ? undefined : outcome,
        incompleteId: outcome === "retry" ? 14 : undefined,
      });
      const calls = () => readFileSync(join(root, "calls"), "utf8").trim().split("\n").map(line => JSON.parse(line));
      const summary = () => readFileSync(join(root, "summary"), "utf8");
      const ids = lines.map((_, i) => i + 1);
      const expected = [ids.slice(0, 12), ids.slice(12, 24)];
      if (["fails", "recovers", "malformed"].includes(outcome)) expected.push(ids.slice(12, 24));
      expect(first.stdout + first.stderr + summary()).not.toContain("private-secret");
      expect(existsSync(join(repo, ".docs-guide-review.json"))).toBe(false);
      if (outcome === "fails" || outcome === "auth" || outcome === "executed") {
        expect(first.status).not.toBe(0);
        expect(calls()).toEqual(expected);
        expect(summary()).toContain({
          fails: "call 2: reviewer exited with status 1",
          auth: "call 1: reviewer authentication failed",
          executed: "call 1: unexpected reviewer tool (Grep): rejection not established",
        }[outcome]);
        expect(summary()).toContain("Publication blocked");
        expect(existsSync(patch)).toBe(false);
        return;
      }
      expect(first.status, first.stderr).toBe(0);
      expect(calls()).toEqual([...expected, [25]]);
      if (outcome === "retry") {
        expect(existsSync(patch)).toBe(false);
        expect(first.stdout).toContain("24/25 changes verified");
        const last = reviewGuide(repo, 0, "", { retry: true, failure: "recovers" });
        expect(last.status, last.stderr).toBe(0);
        expect(calls()).toEqual([...expected, [25], [14], [14]]);
        expect(summary()).toContain("citation retry, batch 1 (1 claim), call 1");
        expect(summary()).toContain("call 2: review received. 0 evidence gaps.");
        expect(last.stdout).toContain("1/1 changes verified");
      } else {
        expect(first.stdout).toContain("25/25 changes verified, 0 corrections");
        if (outcome === "unavailable") {
          expect(summary()).toContain("ignored rejected requests (Grep unavailable)");
        } else if (outcome !== "passes") {
          expect(summary()).toContain("batch 2 (12 claims), call 1");
          expect(summary()).toContain(outcome === "malformed" ? "missing review" : "reviewer exited with status 1");
          expect(summary()).toContain("Retrying this batch only");
        }
      }
      expect(readFileSync(patch, "utf8")).toContain("+- Display label 25.");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([false, true])("uses the last citation retry only for remaining claims and keeps corrections: %s", correction => {
    const root = mkdtempSync(join(tmpdir(), "guide-evidence-budget-"));
    try {
      const repo = join(root, "repo");
      mkdirSync(join(repo, "content/docs"), { recursive: true });
      installMdxValidation(repo, "guides");
      git(repo, "init", "-b", "dev");
      git(repo, "add", ".");
      const baseline = git(repo, "write-tree");
      writeFileSync(join(repo, guides[1]), "- Title\n- Section\n- Control\n");
      git(repo, "add", guides[1]);
      const output = join(root, "output");
      const prepare = spawnSync("bun", ["scripts/guide-accuracy.ts", "prepare", baseline], {
        cwd: repo, encoding: "utf8", env: { ...env, RUNNER_TEMP: root, GITHUB_OUTPUT: output },
      });
      expect(prepare.status, prepare.stderr).toBe(0);
      const attempt = correction ? 0 : 2;
      const first = reviewGuide(repo, attempt, "", { badId: 2, incompleteId: 3 });
      expect(first.status, first.stderr).toBe(0);
      writeFileSync(output, "");
      const last = reviewGuide(repo, attempt, correction ? "Fix section" : "", { retry: true, correctionId: 2, recoverCitation: 3 });
      expect(last.status, last.stderr).toBe(0);
      expect(readFileSync(join(root, "calls"), "utf8").trim().split("\n").map(line => JSON.parse(line)))
        .toEqual([[1, 2, 3], [2, 3], [3]]);
      expect(last.stdout).toContain("Second citation retry: 1/1 additional changes verified");
      expect(last.stdout).toContain(`Guide accuracy retry: 2/2 changes verified, ${Number(correction)} corrections`);
      expect(readFileSync(output, "utf8").trim()).toBe(correction ? "repair=true" : "");
      expect(existsSync(join(repo, "customer-guide.patch"))).toBe(!correction);
      if (correction) expect(readFileSync(join(repo, ".docs-validation.txt"), "utf8")).toContain("Fix section");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each(["renumbered", "heading", "condition", "source", "test"] as const)("reuses only still-valid approvals across a repair: %s", change => {
    const root = mkdtempSync(join(tmpdir(), "guide-reuse-"));
    try {
      const repo = join(root, "repo");
      mkdirSync(join(repo, "content/docs"), { recursive: true });
      installMdxValidation(repo, "guides");
      git(repo, "init", "-b", "dev");
      git(repo, "add", ".");
      const baseline = git(repo, "write-tree");
      const prepare = (text: string) => {
        writeFileSync(join(repo, guides[1]), text);
        git(repo, "add", guides[1]);
        const result = spawnSync("bun", ["scripts/guide-accuracy.ts", "prepare", baseline], {
          cwd: repo, encoding: "utf8", env: { ...env, RUNNER_TEMP: root, GITHUB_OUTPUT: join(root, "output") },
        });
        expect(result.status, result.stderr).toBe(0);
      };
      const stable = "## Settings [#settings]\n\nOn desktop. Open the panel.\n";
      prepare(`Wrong title.\n\n${stable}`);
      const initial = reviewGuide(repo, 0, "Fix title", { correctionId: 1, incompleteId: 4 });
      expect(initial.status, initial.stderr).toBe(0);
      const retry = reviewGuide(repo, 0, "", { retry: true });
      expect(retry.status, retry.stderr).toBe(0);
      expect(readFileSync(join(repo, ".docs-validation.txt"), "utf8")).toContain("Fix title");
      rmSync(join(repo, ".docs-validation.txt"));
      if (change === "source" || change === "test") {
        const file = change === "test" ? "tests/settings.test.ts" : "components/mgr/views/settings.tsx";
        writeFileSync(join(repo, file), "changed implementation or assertion\n");
        git(repo, "add", file);
      }
      const revised = change === "condition" ? stable.replace("desktop", "mobile")
        : change === "heading" ? stable.replace("Settings", "Orders") : stable;
      prepare(`Correct title. Added instruction.\n\n${revised}`);
      const pending = pendingClaims(root).filter((row: { path: string }) => row.path === guides[1]);
      expect(pending[0].diff).toContain("+Correct title.");
      expect(pending[1].diff).toContain("+Added instruction.");
      // The last sentence was approved on the targeted retry. Its numeric ID
      // moved, and must be ignored as an approval key.
      expect(pending.some((row: { diff: string[] }) => row.diff.includes("+Open the panel."))).toBe(change !== "renumbered");
      expect(existsSync(join(repo, "customer-guide.patch"))).toBe(false);
      if (change === "renumbered") {
        expect(pending).toHaveLength(2);
        const last = reviewGuide(repo, 1);
        expect(last.status, last.stderr).toBe(0);
        expect(last.stdout).toContain("5/5 changes verified");
        expect(last.stdout).toContain("Unchanged approvals retained: 3");
        expect(readFileSync(join(repo, "customer-guide.patch"), "utf8")).toContain("+On desktop. Open the panel.");
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("isolates the Square configuration and international address claims from adjacent correct sentences", () => {
    const root = mkdtempSync(join(tmpdir(), "guide-counterexamples-"));
    try {
      const repo = join(root, "repo");
      mkdirSync(join(repo, "content/docs"), { recursive: true });
      installMdxValidation(repo, "guides");
      git(repo, "init", "-b", "dev");
      git(repo, "add", ".");
      const baseline = git(repo, "write-tree");
      writeFileSync(join(repo, guides[1]), [
        "Open Menu. If Square isn't available on this deployment, nobody gets a button.",
        "| **Sales** | Catalog; customers and pricing. |",
        "| **Submit** | Draft, Admin | Saves the order. Opens review. |",
      ].join("\n"));
      writeFileSync(join(repo, guides[2]), "Open Account. Each address shows its city and state; your login reads **You · buyer**.\n");
      git(repo, "add", "content/docs");
      const prepare = spawnSync("bun", ["scripts/guide-accuracy.ts", "prepare", baseline], {
        cwd: repo, encoding: "utf8", env: { ...env, RUNNER_TEMP: root, GITHUB_OUTPUT: join(root, "output") },
      });
      expect(prepare.status, prepare.stderr).toBe(0);
      const first = reviewGuide(repo, 0);
      expect(first.status, first.stderr).toBe(0);
      const remaining = pendingClaims(root);
      expect(remaining).toMatchObject([
        { id: 2, path: guides[2], missing: expect.arrayContaining(["counterexample required: missing_data"]), diff: expect.arrayContaining(["+Each address shows its city and state;"]) },
        { id: 5, path: guides[1], missing: expect.arrayContaining(["counterexample required: configuration"]), diff: expect.arrayContaining(["+If Square isn't available on this deployment, nobody gets a button."]) },
        { id: 6, risks: ["permissions"], diff: expect.arrayContaining(["+| **Sales** | Catalog; |"]) },
        { id: 7, risks: ["permissions"], diff: expect.arrayContaining(["+| **Sales** | customers and pricing. |"]) },
        { id: 8, risks: ["permissions"], diff: expect.arrayContaining(["+| **Submit** | Draft, Admin | Saves the order. |"]) },
        { id: 9, risks: ["permissions"], diff: expect.arrayContaining(["+| **Submit** | Draft, Admin | Opens review. |"]) },
      ]);
      expect(existsSync(join(repo, "customer-guide.patch"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    ["uncovered", null], ["chunked", null], ["gap", "partial read"], ["denied range", "partial read"],
    ["missing citation", "missing assertion"], ["unread", "unread"], ["stale", "mismatched read"],
    ["no reason", "blank reason"], ["duplicate", "duplicate assessment"], ["incomplete inventory", "missing assessment"],
    ["unavailable", "unavailable staged file"],
  ] as const)("distinguishes imported but unrelated tests from missing evidence: %s", (scenario, gap) => {
      const root = mkdtempSync(join(tmpdir(), "guide-test-relevance-"));
      try {
        const repo = settingsReviewRepo(root);
        const files = ["tests/display.test.ts", "tests/label.test.ts"];
        for (const file of files) writeFileSync(join(repo, file), 'import { label } from "@/lib/settings";\nconst name = label;\nexpect(name).toBe("Settings");\n');
        git(repo, "add", ".");
        if (scenario === "unavailable") git(repo, "update-index", "--chmod=+x", files[0]);
        const baseline = git(repo, "write-tree");
        writeFileSync(join(repo, guides[1]), "## Settings [#settings]\n\nOnly admins can retry sync.\n");
        git(repo, "add", guides[1]);
        const prepare = spawnSync("bun", ["scripts/guide-accuracy.ts", "prepare", baseline], {
          cwd: repo, encoding: "utf8", env: { ...env, RUNNER_TEMP: root, GITHUB_OUTPUT: join(root, "output") },
        });
        expect(prepare.status, prepare.stderr).toBe(0);
        const testReview = files.map(path => ({
          path, relevance: scenario === "missing citation" ? "covers" : "different",
          reason: scenario === "no reason" ? "" : "Private: checks the label, not who can retry.",
        }));
        if (scenario === "incomplete inventory") testReview.pop();
        if (scenario === "duplicate") testReview.push(testReview[0]);
        if (scenario === "stale") writeFileSync(join(repo, files[0]), 'expect(label).toBe("Settings");');
        const ranges = [
          files[1],
          { path: files[0], offset: scenario === "gap" ? 3 : 2, limit: 2, denied: scenario === "denied range" },
          { path: files[0], offset: 0, limit: scenario === "gap" ? 1 : 2 },
        ];
        const testReads = ["chunked", "gap", "denied range"].includes(scenario) ? ranges : files;
        const first = reviewGuide(repo, 0, "", {
          refs: ["C1-ui1", "C1-rule1"], testReview, testReads: scenario === "unread" ? files.slice(1) : testReads,
        });
        expect(first.status, first.stderr).toBe(0);
        const summary = readFileSync(join(root, "summary"), "utf8");
        expect(first.stdout + summary).not.toMatch(/Private:|tests\/(?:display|label)\.test\.ts/);
        expect(existsSync(join(repo, "customer-guide.patch"))).toBe(!gap);
        if (!gap) {
          expect(summary).not.toContain("Guide test gaps");
          expect(first.stdout).toContain("0 with test assertions, 1 not exercised by reviewed direct tests");
        } else {
          const [claim] = pendingClaims(root);
          expect(claim.missing).toContain(scenario === "missing citation"
            ? "missing related test assertion" : "test relevance not established");
          const diagnostic = `Guide test gaps (overlapping claims): ${gap}: 1.`;
          expect(summary).toContain(diagnostic);
          expect(first.stdout).toContain(diagnostic);
          const path = files[scenario === "incomplete inventory" ? 1 : 0];
          expect(claim.relatedTests).toContainEqual(expect.objectContaining(scenario === "unavailable" ? { path, gap } : { path, lines: 3, gap }));
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

  it.each(["complete", "skip range", "omit assessment", "skip covering read", "inconclusive", "missing assertion", "blank reason"] as const)(
    "requires complete reads and separate assessments for shared tests on the final retry: %s", finalTests => {
      const root = mkdtempSync(join(tmpdir(), "guide-final-tests-"));
      try {
        const repo = settingsReviewRepo(root);
        writeFileSync(join(repo, "tests/retry.test.ts"), 'import { canRetrySync } from "@/lib/settings";\nexpect(canRetrySync).toBe(true);');
        writeFileSync(join(repo, "tests/display.test.ts"), 'import { label } from "@/lib/settings";' + "\n".repeat(300) + 'expect(label).toBe("Settings");');
        git(repo, "add", ".");
        const baseline = git(repo, "write-tree");
        writeFileSync(join(repo, guides[1]), "## Settings [#settings]\n\n- Only admins can retry sync.\n- Admins can retry sync here.\n");
        git(repo, "add", guides[1]);
        const prepare = spawnSync("bun", ["scripts/guide-accuracy.ts", "prepare", baseline], {
          cwd: repo, encoding: "utf8", env: { ...env, RUNNER_TEMP: root, GITHUB_OUTPUT: join(root, "output") },
        });
        expect(prepare.status, prepare.stderr).toBe(0);
        const first = reviewGuide(repo, 0, "", { finalTests });
        expect(first.status, first.stderr).toBe(0);
        const last = reviewGuide(repo, 0, "", { retry: true, finalTests });
        const complete = ["complete", "missing assertion", "blank reason"].includes(finalTests);
        expect(last.status, last.stdout + last.stderr).toBe(complete ? 0 : 1);
        expect(existsSync(join(repo, "customer-guide.patch"))).toBe(complete);
        const expected = {
          complete: "Second citation retry: 2/2 additional changes verified",
          "omit assessment": "call 2: invalid structured review",
          inconclusive: "inconclusive assessment: 1",
          "blank reason": "Second citation retry: 2/2 additional changes verified",
          "missing assertion": "Second citation retry: 2/2 additional changes verified",
          "skip range": "partial read: 2",
          "skip covering read": "unread: 2",
        };
        expect(last.stdout).toContain(expected[finalTests]);
        if (finalTests === "missing assertion") {
          expect(readFileSync(join(root, "calls"), "utf8").trim().split("\n").map(line => JSON.parse(line)))
            .toEqual([[1, 2], [1, 2], [1], [2]]);
        }
        expect(last.stdout + last.stderr + readFileSync(join(root, "summary"), "utf8")).not.toMatch(/tests\/(?:retry|display)\.test|Only checks the label/);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

  it.each([
    "late", "wrong file", "correction", "unread late", "late inconclusive", "changed tree",
    "second covers", "second unread", "second unrelated", "contradictory test", "mixed second",
    "unread conflict", "wrong assertion conflict",
  ] as const)(
    "freezes the rendering and assessed test while checking a newly cited rule's test: %s", finalTests => {
      const root = mkdtempSync(join(tmpdir(), "guide-test-pass-"));
      try {
        const repo = settingsReviewRepo(root);
        const display = "tests/display.test.ts";
        const direct = "tests/retry.test.ts";
        writeFileSync(join(repo, display), 'import { Settings } from "@/components/mgr/views/settings";\nexpect(label).toBe("Settings");');
        writeFileSync(join(repo, direct), 'import { canRetrySync } from "@/lib/settings";\nexpect(canRetrySync).toBe(true);');
        if (finalTests === "mixed second") writeFileSync(join(repo, "tests/other.test.ts"), 'import { label } from "@/lib/settings";\nexpect(label).toBe("Other");');
        git(repo, "add", ".");
        const baseline = git(repo, "write-tree");
        writeFileSync(join(repo, guides[1]), "## Settings [#settings]\n\nOnly admins can retry sync.\n");
        git(repo, "add", guides[1]);
        const prepare = spawnSync("bun", ["scripts/guide-accuracy.ts", "prepare", baseline], {
          cwd: repo, encoding: "utf8", env: { ...env, RUNNER_TEMP: root, GITHUB_OUTPUT: join(root, "output") },
        });
        expect(prepare.status, prepare.stderr).toBe(0);
        const first = reviewGuide(repo, 0, "", {
          refs: ["C1-ui1"], testReads: [display],
          testReview: [{ path: display, relevance: "different", reason: "Only checks the label." }],
        });
        expect(first.status, first.stderr).toBe(0);
        expect(first.stdout).toContain("missing behavior implementation");
        if (finalTests === "changed tree") {
          writeFileSync(join(repo, direct), "changed between reviews");
          git(repo, "add", direct);
        }
        const correction = finalTests === "correction" ? "Private correction" : "";
        const last = reviewGuide(repo, 0, correction, { retry: true, finalTests });
        const publish = ["late", "second covers", "second unrelated"].includes(finalTests);
        const passed = publish || finalTests === "correction";
        expect(last.status, last.stdout + last.stderr).toBe(passed ? 0 : 1);
        expect(existsSync(join(repo, "customer-guide.patch"))).toBe(publish);
        if (finalTests === "changed tree") {
          expect(last.stderr).toContain("Guide proposal changed before review");
          expect(existsSync(join(root, "test-tasks"))).toBe(false);
          return;
        }
        const tasks = readFileSync(join(root, "test-tasks"), "utf8");
        const passes = tasks.trim().split("\n").map(line => JSON.parse(line));
        const second = ["late inconclusive", "second covers", "second unread", "second unrelated", "mixed second"].includes(finalTests);
        expect(passes).toHaveLength(second ? 2 : 1);
        if (second) {
          const resolved = ["second covers", "second unrelated", "mixed second"].includes(finalTests);
          expect(last.stdout).toContain(`Guide test second opinion: ${Number(resolved)}/1 assessments resolved`);
        }
        expect(passes.at(-1)).toMatchObject([{ id: 1, relatedTests: [{ path: direct }] }]);
        if (finalTests === "mixed second" || finalTests === "second unread") expect(last.stdout).toContain("unread: 1");
        if (finalTests === "unread conflict") expect(last.stdout).toContain("unread: 1");
        if (finalTests === "contradictory test" || finalTests === "wrong assertion conflict") {
          expect(last.stdout).toContain("missing assertion: 1");
          expect(existsSync(join(repo, ".docs-validation.txt"))).toBe(false);
        }
        if (finalTests === "second covers") expect(last.stdout).toContain("1 with test assertions");
        if (finalTests === "second unrelated") expect(last.stdout).toContain("1 not exercised by reviewed direct tests");
        expect(tasks).not.toMatch(/display\.test|Private correction|readFirst|pendingDecision|verifiedSources/);
        expect(last.stdout).toContain(`Guide test-only review: ${Number(passed)}/1 changes verified`);
        expect(last.stdout).not.toContain("final citation retry");
        if (correction) expect(readFileSync(join(repo, ".docs-validation.txt"), "utf8")).toContain(correction);
        if (finalTests === "wrong file") expect(last.stdout).toContain("missing assertion: 1");
        if (finalTests === "unread late") expect(last.stdout).toContain("unread: 1");
        if (finalTests === "late inconclusive") expect(last.stdout).toContain("inconclusive assessment: 1");
        expect(last.stdout + last.stderr + readFileSync(join(root, "summary"), "utf8")).not.toMatch(/Private correction|retry\.test|canRetrySync/);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

  it.each(["cited conflict", "second conflict", "unread conflict", "wrong assertion conflict", "late inconclusive", "mixed conflict"] as const)(
    "requires independent evidence before a test can corroborate a rejected draft: %s", finalTests => {
      const root = mkdtempSync(join(tmpdir(), "guide-rejected-"));
      try {
        const repo = settingsReviewRepo(root);
        const direct = "tests/retry.test.ts";
        if (finalTests === "mixed conflict") {
          writeFileSync(join(repo, "tests/other.test.ts"), 'import { canRetrySync } from "@/lib/settings";\nexpect(canRetrySync).toBe(true);');
        }
        writeFileSync(join(repo, direct), 'import { canRetrySync } from "@/lib/settings";\nit("allows admins to retry", () => {\n  expect(canRetrySync).toBe(true);\n});');
        git(repo, "add", ".");
        const baseline = git(repo, "write-tree");
        writeFileSync(join(repo, guides[1]), "## Settings [#settings]\n\nOnly operators can retry sync.\n");
        git(repo, "add", guides[1]);
        const prepare = spawnSync("bun", ["scripts/guide-accuracy.ts", "prepare", baseline], {
          cwd: repo, encoding: "utf8", env: { ...env, RUNNER_TEMP: root, GITHUB_OUTPUT: join(root, "output") },
        });
        expect(prepare.status, prepare.stderr).toBe(0);
        const correction = "Admins can retry sync.";
        const first = reviewGuide(repo, 0, correction, { refs: ["C1-ui1", "C1-rule1"], challenge: "contradiction" });
        expect(first.status, first.stderr).toBe(0);
        const retry = reviewGuide(repo, 0, "", { retry: true, finalTests });
        const corroborated = finalTests === "cited conflict" || finalTests === "second conflict";
        const sentToWriter = corroborated || finalTests === "mixed conflict";
        expect(retry.status, retry.stdout + retry.stderr).toBe(sentToWriter ? 0 : 1);
        expect(existsSync(join(repo, "customer-guide.patch"))).toBe(false);
        const tasks = readFileSync(join(root, "test-tasks"), "utf8");
        expect(tasks).not.toMatch(/Admins can retry|pendingDecision|correction|contradiction/);
        const feedback = join(repo, ".docs-validation.txt");
        expect(existsSync(feedback)).toBe(sentToWriter);
        if (finalTests === "mixed conflict") {
          expect(retry.stdout).toContain("0/1 changes verified, 0 corrections");
          expect(retry.stdout).toContain("unread: 1");
          expect(readFileSync(feedback, "utf8")).not.toContain(correction);
        }
        if (!corroborated) return;
        if (finalTests === "second conflict") expect(retry.stdout).toContain("Guide test second opinion: 1/1 assessments resolved");
        expect(retry.stdout).toContain("1/1 changes verified, 1 corrections");
        expect(retry.stdout).toContain("1 with test assertions");
        const message = readFileSync(feedback, "utf8");
        expect(JSON.parse(message.split("\n").slice(1).join("\n"))).toMatchObject([{
          id: 1, correction, conflictingTests: [{ path: direct, lines: [3] }],
        }]);
        expect(message).not.toMatch(/private test explanation|expect\(canRetrySync/);
        expect(retry.stdout + retry.stderr + readFileSync(join(root, "summary"), "utf8")).not.toMatch(/Admins can retry|retry\.test|private test explanation/);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it.each(["cited conflict", "second conflict"] as const)("routes a %s to the remaining repair and rechecks before publication", finalTests => {
    const root = mkdtempSync(join(tmpdir(), "guide-test-conflict-"));
    try {
      const repo = settingsReviewRepo(root);
      const page = join(repo, guides[1]);
      const direct = "tests/retry.test.ts";
      writeFileSync(join(repo, direct), 'import { canRetrySync } from "@/lib/settings";\nit("allows admins to retry", () => {\n  expect(canRetrySync).toBe(true);\n});');
      git(repo, "add", ".");
      git(repo, "-c", "core.hooksPath=/dev/null", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "baseline");
      const output = join(root, "output");
      const event = "workflow_dispatch";
      const patch = join(repo, "customer-guide.patch");
      const validate = (attempt: number) => {
        writeFileSync(output, "");
        const result = spawnSync("bash", ["scripts/validate-docs.sh", "guides", String(attempt)], {
          cwd: repo, encoding: "utf8", env: { ...env, GITHUB_EVENT_NAME: event, RUNNER_TEMP: root, BASELINE: "HEAD",
            GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: join(root, "summary") },
        });
        expect(result.status, result.stderr).toBe(0);
        expect(readFileSync(output, "utf8"), result.stderr).toContain("review=true");
      };
      writeFileSync(page, "## Settings [#settings]\n\nOnly operators can retry sync.\n");
      git(repo, "add", guides[1]);
      validate(0);
      for (const attempt of [0, 1]) {
        const initial = reviewGuide(repo, attempt, "", { event, refs: ["C1-ui1"], challenge: "consistent" });
        expect(initial.status, initial.stderr).toBe(0);
        const retry = reviewGuide(repo, attempt, "", { event, retry: true, finalTests });
        expect(retry.status, retry.stderr).toBe(0);
        expect(retry.stdout).toContain("0/1 changes verified, 0 corrections");
        expect(retry.stdout).toContain("contradictory test: 1");
        expect(retry.stdout + retry.stderr + readFileSync(join(root, "summary"), "utf8")).not.toMatch(/private test explanation|retry\.test|canRetrySync/);
        expect(readFileSync(output, "utf8")).toContain("repair=true");
        expect(existsSync(patch)).toBe(false);
        const feedback = readFileSync(join(repo, ".docs-validation.txt"), "utf8");
        expect(feedback).toContain("1/20 changed claims");
        expect(feedback).not.toMatch(/private test explanation|expect\(canRetrySync/);
        expect(JSON.parse(feedback.split("\n").slice(1).join("\n"))).toMatchObject([{
          id: 1, path: guides[1], line: 3, sources: expect.arrayContaining(["lib/settings.ts"]),
          conflictingTests: [{ path: direct, lines: [3] }],
        }]);
        writeFileSync(page, `## Settings [#settings]\n\nOnly ${attempt ? "admins" : "staff"} can retry sync.\n`);
        validate(attempt + 1);
        expect(existsSync(patch)).toBe(false);
      }
      const initial = reviewGuide(repo, 2, "", { event, refs: ["C1-ui1"], challenge: "consistent" });
      expect(initial.status, initial.stderr).toBe(0);
      const fixed = finalTests === "cited conflict";
      const last = reviewGuide(repo, 2, "", { event, retry: true, finalTests: fixed ? "late" : finalTests });
      expect(last.status, last.stdout + last.stderr).toBe(fixed ? 0 : 1);
      expect(existsSync(patch)).toBe(fixed);
      expect(readFileSync(output, "utf8")).not.toContain("repair=true");
      if (fixed) expect(readFileSync(patch, "utf8")).toContain("+Only admins can retry sync.");
      else expect(last.stderr).toContain("incomplete after retry");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);

  it.each(["sensitive", "oversized"] as const)("isolates a %s scenario without replaying or replacing it", challenge => {
    const root = mkdtempSync(join(tmpdir(), "guide-withheld-"));
    try {
      const repo = settingsReviewRepo(root);
      git(repo, "add", ".");
      const baseline = git(repo, "write-tree");
      writeFileSync(join(repo, guides[1]), "## Settings [#settings]\n\nOnly admins can retry sync.\n\nOther staff cannot retry sync.\n");
      git(repo, "add", guides[1]);
      const prepare = spawnSync("bun", ["scripts/guide-accuracy.ts", "prepare", baseline], {
        cwd: repo, encoding: "utf8", env: { ...env, RUNNER_TEMP: root, GITHUB_OUTPUT: join(root, "output") },
      });
      expect(prepare.status, prepare.stderr).toBe(0);
      const first = reviewGuide(repo, 0, "", { challenge, incompleteId: 1 });
      expect(first.status, first.stdout + first.stderr).toBe(0);
      expect(first.stdout).toContain("Guide accuracy: 1/2 changes verified");
      expect(pendingClaims(root)).toMatchObject([{ id: 1, missing: expect.arrayContaining(["inconclusive counterexample"]) }]);
      expect(JSON.stringify(pendingClaims(root))).not.toMatch(/Wrong password|Long scenario/);
      const last = reviewGuide(repo, 0, "", { retry: true, challenge: "consistent" });
      expect(last.status).toBe(1);
      expect(last.stdout).toContain("Guide accuracy retry: 0/1 changes verified");
      expect(readFileSync(join(root, "calls"), "utf8").trim()).toBe("[1,2]");
      expect(first.stdout + last.stdout + readFileSync(join(root, "summary"), "utf8")).not.toMatch(/Wrong password|Long scenario/);
      expect(existsSync(join(repo, "customer-guide.patch"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each(["consistent", "contradiction", "inconclusive", "no fresh read", "late approval", "stale test", "missing test"] as const)(
    "independently challenges a universal claim before publication: %s", outcome => {
      const root = mkdtempSync(join(tmpdir(), "guide-universal-"));
      try {
        const repo = settingsReviewRepo(root);
        const display = "tests/display.test.ts";
        const hasTest = outcome === "stale test" || outcome === "missing test";
        if (hasTest) writeFileSync(join(repo, display), 'import { Settings } from "@/components/mgr/views/settings";\nexpect(label).toBe("Settings");');
        git(repo, "add", ".");
        const baseline = git(repo, "write-tree");
        writeFileSync(join(repo, guides[1]), "## Settings [#settings]\n\nEvery admin can retry sync.\n");
        git(repo, "add", guides[1]);
        const prepare = spawnSync("bun", ["scripts/guide-accuracy.ts", "prepare", baseline], {
          cwd: repo, encoding: "utf8", env: { ...env, RUNNER_TEMP: root, GITHUB_OUTPUT: join(root, "output") },
        });
        expect(prepare.status, prepare.stderr).toBe(0);
        const late = outcome === "late approval";
        const first = reviewGuide(repo, 0, "", {
          refs: late ? ["C1-ui1"] : ["C1-ui1", "C1-rule1"], challenge: "consistent",
          testReads: outcome === "stale test" ? [display] : [],
          testReview: outcome === "stale test" ? [{ path: display, relevance: "different", reason: "Only checks title." }] : [],
        });
        expect(first.status, first.stderr).toBe(0);
        expect(existsSync(join(repo, "customer-guide.patch"))).toBe(false);
        const [pending] = pendingClaims(root);
        expect(pending.missing).toContain(late ? "missing behavior implementation" : "independent universal review");
        expect(JSON.stringify(pending)).not.toMatch(/Operator is not an admin|No retry control|pendingDecision|Only checks title/);
        if (hasTest) {
          expect(pending.relatedTests[0]).toMatchObject({ path: display, key: "C1T1" });
          expect(pending.relatedTests[0]).not.toHaveProperty("verified");
        }
        const correction = outcome === "contradiction" ? "Limit retry instructions to eligible users." : "";
        const last = reviewGuide(repo, 0, correction, {
          retry: true, refs: ["C1-rule1"], testReads: outcome === "no fresh read" ? [] : ["lib/settings.ts"],
          challenge: outcome === "inconclusive" || outcome === "contradiction" ? outcome : "consistent",
        });
        const verified = outcome === "consistent" || outcome === "contradiction" || late;
        expect(last.status, last.stdout + last.stderr).toBe(verified ? 0 : 1);
        expect(last.stdout).toContain(`Guide universal review: ${Number(verified)}/1 changes verified`);
        expect(existsSync(join(repo, "customer-guide.patch"))).toBe(outcome === "consistent" || late);
        expect(existsSync(join(repo, ".docs-validation.txt"))).toBe(outcome === "contradiction");
        expect(readFileSync(join(root, "calls"), "utf8").trim().split("\n")).toHaveLength(late || hasTest || outcome === "no fresh read" ? 3 : 2);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it.each(["consistent", "inconclusive", "contradiction", "substitute", "no fresh read"] as const)(
    "requires fresh evidence for the original counterexample: %s", outcome => {
      const root = mkdtempSync(join(tmpdir(), "guide-challenge-"));
      try {
        const repo = settingsReviewRepo(root);
        git(repo, "add", ".");
        const baseline = git(repo, "write-tree");
        writeFileSync(join(repo, guides[1]), "## Settings [#settings]\n\nOnly admins can retry sync.\n");
        git(repo, "add", guides[1]);
        const prepare = spawnSync("bun", ["scripts/guide-accuracy.ts", "prepare", baseline], {
          cwd: repo, encoding: "utf8", env: { ...env, RUNNER_TEMP: root, GITHUB_OUTPUT: join(root, "output") },
        });
        expect(prepare.status, prepare.stderr).toBe(0);
        const first = reviewGuide(repo, 0, "", { refs: ["C1-ui1"], incompleteId: 1, challenge: "inconclusive" });
        expect(first.status, first.stderr).toBe(0);
        const correction = outcome === "contradiction" ? "Private: correct retry permissions" : "";
        const last = reviewGuide(repo, 0, correction, {
          retry: true, refs: ["C1-rule1"], challenge: outcome === "no fresh read" ? "consistent" : outcome,
          testReads: outcome === "no fresh read" ? [] : ["lib/settings.ts"],
        });
        const resolved = outcome === "consistent" || outcome === "contradiction";
        expect(last.status, last.stdout + last.stderr).toBe(resolved ? 0 : 1);
        expect(last.stdout).toContain(`Guide counterexample review: ${Number(resolved)}/1 changes verified`);
        expect(existsSync(join(repo, "customer-guide.patch"))).toBe(outcome === "consistent");
        const calls = readFileSync(join(root, "calls"), "utf8").trim().split("\n");
        expect(calls).toEqual(outcome === "no fresh read" ? ["[1]", "[1]", "[1]"] : ["[1]", "[1]"]);
        if (correction) expect(readFileSync(join(repo, ".docs-validation.txt"), "utf8")).toContain(correction);
        expect(last.stdout + last.stderr + readFileSync(join(root, "summary"), "utf8")).not.toMatch(/Private:|Operator is not an admin|canRetrySync/);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

  for (const kind of ["counterexample", "universal"]) {
    const cases = ["recover", "repeat", "substitute", "reverse", "changed outcome", "no fresh read", "correction", "unread test"] as const;
    it.each(cases)(`allows one blind citation repair for the same ${kind} check: %s`, citationRetry => {
      const root = mkdtempSync(join(tmpdir(), "guide-recite-"));
      try {
        const repo = settingsReviewRepo(root);
        if (citationRetry === "unread test") {
          writeFileSync(join(repo, "tests/display.test.ts"), 'import { Settings } from "@/components/mgr/views/settings";\nexpect(label).toBe("Settings");');
        }
        git(repo, "add", ".");
        const baseline = git(repo, "write-tree");
        const universal = kind === "universal";
        const claim = universal ? "Every admin can retry sync." : "Only admins can retry sync.";
        writeFileSync(join(repo, guides[1]), `## Settings [#settings]\n\n${claim}\n`);
        git(repo, "add", guides[1]);
        const prepare = spawnSync("bun", ["scripts/guide-accuracy.ts", "prepare", baseline], {
          cwd: repo, encoding: "utf8", env: { ...env, RUNNER_TEMP: root, GITHUB_OUTPUT: join(root, "output") },
        });
        expect(prepare.status, prepare.stderr).toBe(0);
        const first = reviewGuide(repo, 0, "", universal
          ? { refs: ["C1-ui1", "C1-rule1"], challenge: "consistent" }
          : { refs: ["C1-ui1"], incompleteId: 1, challenge: "inconclusive" });
        expect(first.status, first.stderr).toBe(0);
        const incorrect = ["reverse", "changed outcome", "correction"].includes(citationRetry);
        const last = reviewGuide(repo, 0, incorrect ? "Private correction" : "", {
          retry: true, refs: ["C1-rule1"], challenge: incorrect ? "contradiction" : "consistent", citationRetry,
          testReads: ["lib/settings.ts"],
        });
        const resolved = citationRetry === "recover" || citationRetry === "correction";
        expect(last.status, last.stdout + last.stderr).toBe(resolved ? 0 : 1);
        expect(existsSync(join(repo, "customer-guide.patch"))).toBe(citationRetry === "recover");
        expect(existsSync(join(repo, ".docs-validation.txt"))).toBe(citationRetry === "correction");
        const calls = readFileSync(join(root, "calls"), "utf8").trim().split("\n");
        expect(calls).toHaveLength(citationRetry === "unread test" ? 4 : 3);
        if (citationRetry === "unread test") expect(last.stdout).toContain("Guide test-only review: 0/1 changes verified");
        const input = readFileSync(join(root, "recitation"), "utf8");
        const scenarios = [{ kind: "permissions", scenario: "Operator is not an admin" }];
        if (universal) scenarios.push({ kind: "permissions", scenario: "Admin without sync access" });
        expect(JSON.parse(input)[0].challenges).toEqual(scenarios);
        expect(input).not.toMatch(/unmatched quote|Private correction|contradiction|consistent|verdict/);
        const report = readFileSync(join(root, "summary"), "utf8");
        const label = universal ? "Universal" : "Counterexample";
        expect(report).toContain(`${label} citation retry: ${Number(resolved)}/1 changes verified`);
        expect(report).toContain(`Guide ${kind} review: ${Number(resolved)}/1 changes verified`);
        expect(report + last.stdout + last.stderr).not.toMatch(/unmatched quote|Private correction|Operator is not an admin/);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }

  it("follows a literal command to its staged handler, latest public RPC and named test case without approving hints", () => {
    const root = mkdtempSync(join(tmpdir(), "guide-dispatch-"));
    try {
      const repo = settingsReviewRepo(root);
      mkdirSync(join(repo, "lib/commands"));
      mkdirSync(join(repo, "supabase/migrations"), { recursive: true });
      const handler = "lib/commands/settings.ts";
      const test = "tests/retry.test.ts";
      const sql = "supabase/migrations/002_retry.sql";
      writeFileSync(join(repo, "components/mgr/views/settings.tsx"), 'const form = useCommandForm("retry_sync", {});\n{E.btn("Retry sync")}');
      writeFileSync(join(repo, handler), [
        "defineCommand({", '  name: "retry_sync",', '  handler: ctx => ctx.db.rpc("admin_retry_sync", {}),', "});",
        "defineQuery({", '  name: "unrelated",', '  handler: ctx => ctx.db.rpc("unrelated_retry_sync", {}),', "});",
      ].join("\n"));
      writeFileSync(join(repo, "supabase/migrations/001_retry.sql"), "create function admin_retry_sync() returns boolean");
      const implementation = "supabase/migrations/003_permissions.sql";
      writeFileSync(join(repo, sql), [
        "create function private.retry_permission() returns boolean as $$ select false $$ language sql;",
        'CREATE OR REPLACE FUNCTION public.admin_retry_sync () returns boolean',
        'language sql as $body$',
        '  -- private.not_called()',
        '  select private.retry_permission()',
        '$body$;',
        'create function other() returns boolean as $$ select private.not_called() $$ language sql;',
      ].join("\n"));
      writeFileSync(join(repo, implementation), [
        'create function private.not_called() returns boolean as $$ select true $$ language sql;',
        'CREATE OR REPLACE FUNCTION private.retry_permission () returns boolean',
        "language sql as $$ select current_role = 'private_fixture_role' $$;",
      ].join("\n"));
      writeFileSync(join(repo, test), ['it("only admins retry sync", async () => {', '  const result = await runCommand("retry_sync", {}, ctx);', "  expect(result).toBe(false);", "});"].join("\n"));
      git(repo, "add", ".");
      const baseline = git(repo, "write-tree");
      writeFileSync(join(repo, handler), "unstaged handler");
      writeFileSync(join(repo, test), "unstaged test");
      writeFileSync(join(repo, implementation), "unstaged function");
      writeFileSync(join(repo, sql), "unstaged wrapper");
      writeFileSync(join(repo, guides[1]), "## Settings [#settings]\n\nOnly admins can retry sync.\n");
      git(repo, "add", guides[1]);
      const prepared = spawnSync("bun", ["scripts/guide-accuracy.ts", "prepare", baseline], {
        cwd: repo, encoding: "utf8", env: { ...env, RUNNER_TEMP: root, GITHUB_OUTPUT: join(root, "output") },
      });
      expect(prepared.status, prepared.stderr).toBe(0);
      const [claim] = pendingClaims(root);
      expect(claim.commandHints).toEqual([{ name: "retry_sync", path: handler, line: 1, end: 4,
        rpc: { path: sql, line: 2, delegates: [{ name: "private.retry_permission", path: implementation, line: 2 }] },
        cases: [{ path: test, line: 2 }] }]);
      expect(claim.readFirst).toContainEqual({ path: test, lines: [expect.objectContaining({ line: 3, caseLine: 1 })] });
      expect(JSON.stringify(claim)).not.toMatch(/unrelated|unstaged|not_called|private_fixture_role/);
      const first = reviewGuide(repo, 0, "", { refs: ["C1-ui1"], challenge: "consistent" });
      expect(first.status, first.stderr).toBe(0);
      expect(first.stdout).toContain("missing behavior implementation");
      expect(existsSync(join(repo, "customer-guide.patch"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("follows a command handler to a staged helper guard, without treating the hint as approval", () => {
    const root = mkdtempSync(join(tmpdir(), "guide-handler-guard-"));
    try {
      const repo = settingsReviewRepo(root);
      const owner = "lib/eligibility.ts";
      const guard = 'if (role !== "admin") throw new Error("Not allowed");';
      mkdirSync(join(repo, "lib/commands"));
      writeFileSync(join(repo, "components/mgr/views/settings.tsx"), 'const form = useCommandForm("retry_sync", {});\n{E.btn("Retry sync")}');
      writeFileSync(join(repo, "lib/commands/settings.ts"), [
        'import { enforceAccess, unrelatedAccess } from "../eligibility";',
        'defineCommand({', '  name: "retry_sync",', '  handler: ctx => enforceAccess(ctx.role),', '});',
        'defineCommand({', '  name: "other",', '  handler: ctx => unrelatedAccess(ctx.role),', '});',
      ].join("\n"));
      writeFileSync(join(repo, owner), [
        "export function enforceAccess(role: string) {", `  ${guard}`, "}",
        "export function unrelatedAccess(role: string) {", '  return role === "other";', "}",
      ].join("\n"));
      git(repo, "add", ".");
      const baseline = git(repo, "write-tree");
      writeFileSync(join(repo, owner), "unstaged rule");
      writeFileSync(join(repo, guides[1]), "## Settings [#settings]\n\nOnly admins can retry sync.\n");
      git(repo, "add", guides[1]);
      const prepare = spawnSync("bun", ["scripts/guide-accuracy.ts", "prepare", baseline], {
        cwd: repo, encoding: "utf8", env: { ...env, RUNNER_TEMP: root, GITHUB_OUTPUT: join(root, "output") },
      });
      expect(prepare.status, prepare.stderr).toBe(0);
      const first = reviewGuide(repo, 0, "", { refs: ["C1-ui1"], challenge: "consistent" });
      expect(first.status, first.stderr).toBe(0);
      expect(first.stdout).toContain("missing behavior implementation");
      expect(existsSync(join(repo, "customer-guide.patch"))).toBe(false);
      const [claim] = pendingClaims(root);
      const helper = claim.readFirst.find((file: { path: string }) => file.path === owner);
      expect(helper?.lines).toEqual([{ ref: "C1-rule1", line: 2, text: guard }]);
      expect(JSON.stringify(claim)).not.toMatch(/unstaged rule|unrelatedAccess|role ===/);
      const last = reviewGuide(repo, 0, "", { retry: true, refs: [helper.lines[0].ref], challenge: "consistent" });
      expect(last.status, last.stderr).toBe(0);
      expect(readFileSync(join(repo, "customer-guide.patch"), "utf8")).toContain("+Only admins can retry sync.");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("traces a forwarded control through staged imports and a cycle without using untracked or sensitive helpers", () => {
    const root = mkdtempSync(join(tmpdir(), "guide-traced-rule-"));
    try {
      const repo = settingsReviewRepo(root);
      const rule = 'export const mayRetry = role === "admin";';
      mkdirSync(join(repo, "lib/permissions"));
      writeFileSync(join(repo, "lib/settings.ts"), 'import { mayRetry } from "./permissions";\nexport const canRetrySync = mayRetry;');
      writeFileSync(join(repo, "lib/permissions/index.ts"), [
        'export { canRetrySync } from "../settings";',
        'export { mayRetry } from "../tokens";',
        'export { mayRetry } from "../untracked";',
        'export { mayRetry } from "../access";',
      ].join("\n"));
      writeFileSync(join(repo, "lib/tokens.ts"), "export const mayRetry = forbiddenValue;");
      writeFileSync(join(repo, "lib/access.ts"), rule);
      git(repo, "add", ".");
      const baseline = git(repo, "write-tree");
      writeFileSync(join(repo, "lib/access.ts"), "export const mayRetry = unstagedValue;");
      writeFileSync(join(repo, "lib/untracked.ts"), "export const mayRetry = untrackedValue;");
      writeFileSync(join(repo, guides[1]), "## Settings [#settings]\n\nOnly admins can retry sync.\n");
      git(repo, "add", guides[1]);
      const prepare = spawnSync("bun", ["scripts/guide-accuracy.ts", "prepare", baseline], {
        cwd: repo, encoding: "utf8", env: { ...env, RUNNER_TEMP: root, GITHUB_OUTPUT: join(root, "output") },
      });
      expect(prepare.status, prepare.stderr).toBe(0);
      expect(JSON.stringify(pendingClaims(root))).not.toContain("lib/access.ts");
      const first = reviewGuide(repo, 0, "", { refs: ["C1-ui1"], challenge: "consistent" });
      expect(first.status, first.stderr).toBe(0);
      const [retry] = pendingClaims(root);
      const owner = retry.readFirst.find((file: { path: string }) => file.path === "lib/access.ts");
      expect(owner?.lines[0].text).toBe(rule);
      expect(JSON.stringify(retry)).not.toMatch(/forbiddenValue|unstagedValue|untrackedValue|tokens\.ts/);
      expect(existsSync(join(repo, "customer-guide.patch"))).toBe(false);
      const last = reviewGuide(repo, 0, "", { retry: true, refs: [owner.lines[0].ref], challenge: "consistent" });
      expect(last.status, last.stderr).toBe(0);
      expect(existsSync(join(repo, "customer-guide.patch"))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("points both test readers to the exact control rather than help text that mentions it", () => {
    const root = mkdtempSync(join(tmpdir(), "guide-control-"));
    try {
      const repo = settingsReviewRepo(root);
      writeFileSync(join(repo, "components/mgr/views/settings.tsx"), 'import { canRetrySync } from "@/lib/settings";\n{canRetrySync && E.btn("Try now")}');
      writeFileSync(join(repo, "tests/retry.test.ts"), [
        'import { canRetrySync } from "@/lib/settings";',
        'it("explains retry sync for admins", () => {',
        '  expect(html).toContain("Try now to retry sync.");',
        '});',
        'it("hides the action", () => {',
        '  expect(html).not.toMatch(/>Try now</);',
        '});',
      ].join("\n"));
      git(repo, "add", ".");
      const baseline = git(repo, "write-tree");
      writeFileSync(join(repo, guides[1]), "## Settings [#settings]\n\nOnly admins can retry sync with **Try now**.\n");
      git(repo, "add", guides[1]);
      const prepare = spawnSync("bun", ["scripts/guide-accuracy.ts", "prepare", baseline], {
        cwd: repo, encoding: "utf8", env: { ...env, RUNNER_TEMP: root, GITHUB_OUTPUT: join(root, "output") },
      });
      expect(prepare.status, prepare.stderr).toBe(0);
      const first = reviewGuide(repo, 0, "", { refs: ["C1-ui1", "C1-rule1"], challenge: "consistent" });
      expect(first.status, first.stderr).toBe(0);
      const last = reviewGuide(repo, 0, "", { retry: true, finalTests: "late inconclusive" });
      const tasks = readFileSync(join(root, "test-tasks"), "utf8").trim().split("\n");
      expect(tasks).toHaveLength(2);
      for (const task of tasks) {
        const [claim] = JSON.parse(task);
        expect(claim.anchor).toBe("settings");
        expect(claim.relatedTests[0].focus.slice(0, 2)).toEqual([5, 6]);
        expect(task).not.toContain("expect(html)");
      }
      expect(last.status, last.stdout + last.stderr).toBe(1);
      expect(existsSync(join(repo, "customer-guide.patch"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("links a rule to an indirectly labelled control and locates an opaque assertion by its case", () => {
    const root = mkdtempSync(join(tmpdir(), "guide-case-"));
    try {
      const repo = join(root, "repo");
      mkdirSync(join(repo, "content/docs"), { recursive: true });
      installMdxValidation(repo, "guides");
      git(repo, "init", "-b", "dev");
      mkdirSync(join(repo, "app/(app)/settings"), { recursive: true });
      mkdirSync(join(repo, "lib"));
      const view = "components/mgr/views/settings.tsx";
      const rule = "lib/access.ts";
      const test = "tests/access.test.ts";
      const control = "{state.showAction && E.btn(state.caption)}";
      writeFileSync(join(repo, "app/(app)/settings/page.tsx"), 'import { Settings } from "@/components/mgr/views/settings";');
      writeFileSync(join(repo, view), `import { settings } from "@/lib/access";\n${control}`);
      writeFileSync(join(repo, rule), 'export const settings = { showAction: admin && deliveryEnabled };');
      writeFileSync(join(repo, test), [
        'import { settings } from "@/lib/access";',
        'it("checks a different setting", () => {',
        '  expect(state).toBe(true);',
        '});',
        'it("admin delivery access", () => {',
        '  const result = settings.showAction;',
        '  expect(result).toBe(false);',
        '});',
        'it("admin delivery defaults", () => {',
        '  checkDefaults();',
        '});',
        'function checkDefaults() {',
        '  expect(other).toBe(true);',
        '  expect(adminDelivery).toBe(false);',
        '}',
      ].join("\n"));
      const heading = "## Settings [#settings]\n\n";
      writeFileSync(join(repo, guides[1]), heading);
      git(repo, "add", ".");
      const baseline = git(repo, "write-tree");
      writeFileSync(join(repo, guides[1]), `${heading}Only an admin can enable delivery.\n`);
      git(repo, "add", guides[1]);
      const prepare = spawnSync("bun", ["scripts/guide-accuracy.ts", "prepare", baseline], {
        cwd: repo, encoding: "utf8", env: { ...env, RUNNER_TEMP: root, GITHUB_OUTPUT: join(root, "output") },
      });
      expect(prepare.status, prepare.stderr).toBe(0);
      const [claim] = pendingClaims(root);
      expect(claim.rendererHints).toContain(view);
      expect(claim.readFirst).toContainEqual({ path: view, lines: [{ ref: "C1-ui1", line: 2, text: control }] });
      expect(claim.readFirst).toContainEqual({ path: test, lines: [
        { ref: "C1-test1", caseLine: 5, line: 7, text: "expect(result).toBe(false);" },
        { ref: "C1-test2", line: 14, text: "expect(adminDelivery).toBe(false);" },
      ] });
      expect(JSON.stringify(claim)).not.toMatch(/admin delivery access|expect\(state\)|const result/);
      const testReview = [{ path: test, relevance: "covers", reason: "Checks action visibility for the configured role." }];
      const first = reviewGuide(repo, 0, "", { refs: ["C1-rule1", "C1-test1"], testReview });
      expect(first.status, first.stderr).toBe(0);
      const [retry] = pendingClaims(root);
      expect(retry.missing).toEqual(["missing rendering component"]);
      expect(existsSync(join(repo, "customer-guide.patch"))).toBe(false);
      expect(retry.readFirst).toContainEqual({ path: view, lines: [{ ref: "C1-ui1", line: 2, text: control }] });
      const last = reviewGuide(repo, 0, "", { retry: true, refs: ["C1-rule1", "C1-ui1", "C1-test1"], testReview });
      expect(last.status, last.stderr).toBe(0);
      expect(last.stdout).toContain("1/1 changes verified");
      expect(existsSync(join(repo, "customer-guide.patch"))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each(["initial", "retry"] as const)("supports a staged rule behind the control on the %s pass, not untracked or unrelated code", pass => {
    const root = mkdtempSync(join(tmpdir(), "guide-behavior-"));
    try {
      const repo = join(root, "repo");
      mkdirSync(join(repo, "content/docs"), { recursive: true });
      installMdxValidation(repo, "guides");
      git(repo, "init", "-b", "dev");
      mkdirSync(join(repo, "lib"));
      const owner = "lib/permissions.ts";
      const rule = 'const canRetrySync = role === "admin";';
      mkdirSync(join(repo, "app/(app)/settings"), { recursive: true });
      writeFileSync(join(repo, "app/(app)/settings/page.tsx"), 'import { Settings } from "@/components/mgr/views/settings";\n');
      writeFileSync(join(repo, guides[1]), "## Settings [#settings]\n\n### Sync\n\n");
      const assertion = { path: "tests/permissions.test.ts", quote: 'expect(canRetrySync("warehouse")).toBe(false)' };
      writeFileSync(join(repo, assertion.path), [
        'import { canRetrySync } from "@/lib/permissions";',
        'it("retry sync when allowed", () => {',
        `  ${assertion.quote};`,
        '  expect(canRetrySync("secret")).toBe(false);',
        '  expect(pendingOrder).toBe(false);',
        '});',
      ].join("\n"));
      writeFileSync(join(repo, "tests/settings.test.ts"), 'import { Settings } from "../components/mgr/views/settings";\n');
      writeFileSync(join(repo, "tests/unrelated.test.ts"), 'import { Settings } from "../components/unrelated/settings";\nexpect(canRetrySync("outside")).toBe(true);\n');
      writeFileSync(join(repo, owner), `export type Permissions = { canRetrySync: boolean };\n${rule}\nconst retrySyncPassword = "secret";\n`);
      writeFileSync(join(repo, "lib/limits.ts"), "if (retry_sync && throttled) return false;\nif (pendingOrder) return true;\n");
      writeFileSync(join(repo, "lib/unrelated.ts"), "const canRetrySync = true;");
      writeFileSync(join(repo, "lib/tokens.ts"), "const canRetrySync = true;");
      symlinkSync("unrelated.ts", join(repo, "lib/linked.ts"));
      writeFileSync(join(repo, "components/mgr/views/settings.tsx"), [
        'import type { Permissions } from "@/lib/permissions";',
        'import { throttled } from "@/lib/limits";',
        'import { other } from "@/lib/tokens";',
        'import { alternate } from "@/lib/linked";',
        "<h2>Sales and fulfillment</h2>",
        '{model.canRetrySync && E.btn("Retry sync")}',
        '{model.canRetrySync && E.btn("Retry sync password")}',
      ].join("\n"));
      git(repo, "add", ".");
      const baseline = git(repo, "write-tree");
      writeFileSync(join(repo, owner), "const canRetrySync = false;");
      writeFileSync(join(repo, assertion.path), 'expect(canRetrySync("unstaged")).toBe(true);');
      writeFileSync(join(repo, guides[1]), "## Settings [#settings]\n\n### Sync\n\nOnly admins can retry sync.\n");
      git(repo, "add", guides[1]);
      const prepare = spawnSync("bun", ["scripts/guide-accuracy.ts", "prepare", baseline], {
        cwd: repo, encoding: "utf8", env: { ...env, RUNNER_TEMP: root, GITHUB_OUTPUT: join(root, "output") },
      });
      expect(prepare.status, prepare.stderr).toBe(0);
      const [initial] = pendingClaims(root);
      expect(initial.testHints).toContainEqual({ source: owner, tests: [assertion.path] });
      expect(JSON.stringify(initial)).not.toMatch(/password|secret|unrelated\.ts|linked\.ts|tokens\.ts|canRetrySync = false|pendingOrder|export type/i);
      expect(initial.readFirst).toEqual([
        { path: owner, testHints: [assertion.path], lines: [{ ref: "C1-rule1", line: 2, text: rule }] },
        { path: "lib/limits.ts", lines: [{ ref: "C1-rule2", line: 1, text: "if (retry_sync && throttled) return false;" }] },
        { path: "components/mgr/views/settings.tsx", testHints: ["tests/settings.test.ts"], lines: [{ ref: "C1-ui1", line: 6, text: '{model.canRetrySync && E.btn("Retry sync")}' }] },
        { path: assertion.path, lines: [{ ref: "C1-test1", line: 3, caseLine: 2, text: `${assertion.quote};` }] },
      ]);
      const testReview = [{ path: assertion.path, relevance: "covers", reason: "A warehouse user cannot retry." }];
      if (pass === "initial") {
        const first = reviewGuide(repo, 0, "", { refs: ["C1-ui1", "C1-rule1", "C1-test1"], testReview });
        expect(first.status, first.stderr).toBe(0);
        expect(first.stdout).toContain("1/1 changes verified, 0 corrections");
        expect(first.stdout).toContain("1 with test assertions");
        expect(first.stdout + readFileSync(join(root, "summary"), "utf8")).not.toContain(rule);
        expect(readFileSync(join(repo, "customer-guide.patch"), "utf8")).toContain("+Only admins can retry sync.");
        return;
      }
      const first = reviewGuide(repo, 0);
      expect(first.status, first.stderr).toBe(0);
      const checklist = JSON.stringify(pendingClaims(root));
      expect(checklist).not.toMatch(/password|secret|unrelated\.ts|linked\.ts|tokens\.ts|canRetrySync = false/);
      const [change] = JSON.parse(checklist);
      expect(change.relatedTests).toMatchObject([{ path: "tests/settings.test.ts", lines: 1, gap: "missing assessment" }]);
      expect(change.readFirst).toContainEqual(expect.objectContaining({ path: owner, testHints: [assertion.path] }));
      expect(change.missing).toContain("test relevance not established");
      expect(change.missing).toContain("missing behavior implementation");
      expect(checklist).not.toMatch(/unstaged|pendingOrder|outside|retry sync when allowed/);
      const files: { path: string; lines: { text: string; ref: string }[] }[] = change.readFirst;
      const check = files.find(file => file.path === assertion.path)!.lines.find(line => line.text === `${assertion.quote};`)!;
      const control = files.find(file => file.path.endsWith(".tsx"))!.lines.find(line => line.text.includes("E.btn"));
      const conditions = files.filter(file => file.path === owner).flatMap(file => file.lines.filter(line => line.text === rule));
      expect(conditions).toHaveLength(1);
      const [condition] = conditions;
      // The screen only mentions canRetrySync, not this separate snake_case rule.
      expect(files.find(file => file.path === "lib/limits.ts")?.lines.map(line => line.text))
        .toEqual(["if (retry_sync && throttled) return false;"]);
      const refs = files.flatMap(file => file.lines.map(line => line.ref));
      expect(new Set(refs).size).toBe(refs.length);
      expect(refs.length).toBeLessThanOrEqual(10);
      const last = reviewGuide(repo, 0, "", { retry: true, refs: [control!.ref, condition.ref, check.ref], testReview });
      expect(last.status, last.stderr).toBe(0);
      expect(last.stdout).toContain("1 with test assertions");
      expect(readFileSync(join(repo, "customer-guide.patch"), "utf8")).toContain("+Only admins can retry sync.");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("blocks a blanket display approval of a new task and retries only unsupported claims", () => {
    const root = mkdtempSync(join(tmpdir(), "guide-claims-"));
    try {
      const repo = join(root, "repo");
      mkdirSync(join(repo, "content/docs"), { recursive: true });
      installMdxValidation(repo, "guides");
      git(repo, "init", "-b", "dev");
      const baseline = git(repo, "write-tree");
      writeFileSync(join(repo, guides[1]), [
        "The page shows your last sync.", "", "Open **Settings → Accounting**.",
        "1. Only the original operator can", "   resume this sync.", "2. Retry after reconnecting.",
        "3. Saved retries belong to their operator.", "4. A retried sync keeps its invoices.",
        "5. Retrying does not start another batch.",
      ].join("\n"));
      git(repo, "add", guides[1]);
      const prepare = spawnSync("bun", ["scripts/guide-accuracy.ts", "prepare", baseline], {
        cwd: repo, encoding: "utf8", env: { ...env, RUNNER_TEMP: root, GITHUB_OUTPUT: join(root, "output") },
      });
      expect(prepare.status, prepare.stderr).toBe(0);
      const first = reviewGuide(repo, 0);
      expect(first.status, first.stderr).toBe(0);
      expect(existsSync(join(repo, "customer-guide.patch"))).toBe(false);
      const remaining = pendingClaims(root);
      expect(remaining).toEqual([
        expect.objectContaining({ id: 2, missing: ["missing navigation origin or control"] }),
        expect.objectContaining({ id: 3, missing: expect.arrayContaining(["missing behavior implementation"]), diff: expect.arrayContaining(["+   resume this sync."]) }),
        ...[4, 5, 6, 7].map(id => expect.objectContaining({ id, missing: ["missing behavior implementation", "missing counterexample"] })),
      ]);
      const retry = reviewGuide(repo, 0, "", { retry: true });
      expect(retry.stderr).toContain("incomplete after retry");
      expect(readFileSync(join(root, "calls"), "utf8").trim().split("\n").map(line => JSON.parse(line)))
        .toEqual([[1, 2, 3, 4, 5, 6, 7], [2, 3, 4, 5, 6, 7], [2], [3], [4], [5], [6], [7]]);
      expect(existsSync(join(repo, ".docs-validation.txt"))).toBe(false);
      expect(existsSync(join(repo, "customer-guide.patch"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    ["unsupported", "accepted"],
    ["unsupported", "blocked"],
    ["unsupported", "previous correction"],
    ["unsupported", "new correction"],
    ["incomplete", "accepted"],
    ["incomplete", "blocked"],
    ["incomplete", "previous correction"],
    ["incomplete", "mixed final"],
    ["incomplete", "mixed repair"],
    ["unsupported", "mixed repair"],
  ] as const)(
    "rechecks only the %s passage and gates the full staged patch: %s", (gap, outcome) => {
      const root = mkdtempSync(join(tmpdir(), "guide-accuracy-"));
      try {
        const repo = join(root, "repo");
        mkdirSync(join(repo, "content/docs"), { recursive: true });
        installMdxValidation(repo, "guides");
        git(repo, "init", "-b", "dev");
        mkdirSync(join(repo, "lib"));
        writeFileSync(join(repo, "lib/channels.ts"), "export const channelName = 'Sale channels';\nconst password = 'not-for-review';\n");
        const page = join(repo, guides[1]);
        writeFileSync(page, "Old heading\nOld control\n");
        git(repo, "add", ".");
        const baseline = git(repo, "write-tree");
        writeFileSync(page, "- Corrected heading\n- Corrected control\n");
        git(repo, "add", ".");
        const output = join(root, "output");
        const prepare = spawnSync("bun", ["scripts/guide-accuracy.ts", "prepare", baseline], {
          cwd: repo, encoding: "utf8", env: { ...env, GITHUB_OUTPUT: output, RUNNER_TEMP: root },
        });
        expect(prepare.status, prepare.stderr).toBe(0);
        const mixed = outcome === "mixed repair" || outcome === "mixed final";
        const priorCorrection = mixed || outcome === "previous correction";
        const blocked = outcome === "blocked" || outcome === "mixed final";
        const attempt = blocked ? 2 : outcome === "new correction" ? 1 : 0;
        const correction = "private correction";
        const problem = gap === "incomplete" ? { incompleteId: 2 } : { badId: 2 };
        const first = reviewGuide(repo, attempt, priorCorrection ? correction : "", problem);
        expect(first.status, first.stderr).toBe(0);
        expect(readFileSync(output, "utf8")).toContain("retry=true");
        const patch = join(repo, "customer-guide.patch");
        expect(existsSync(patch)).toBe(false);
        const checklist = join(repo, ".docs-guide-review.json");
        const remaining = pendingClaims(root);
        const missing = gap === "incomplete" ? ["incomplete review"] : ["quote mismatch", "missing source read", "invalid source path"];
        expect(remaining).toEqual([expect.objectContaining({ id: 2, path: guides[1], missing })]);
        if (gap === "unsupported") {
          expect(remaining[0].readFirst).toEqual([
            { path: "components/mgr/views/settings.tsx", lines: [
              { ref: "C2-ui1", line: 1, text: "<h2>Sales and fulfillment</h2>" }, { ref: "C2-ui2", line: 2, text: '{E.nav("Sale channels")}' },
            ] },
            { path: "lib/channels.ts", lines: [{ ref: "C2-rule1", line: 1, text: "export const channelName = 'Sale channels';" }] },
          ]);
        }
        expect(JSON.stringify(remaining)).not.toMatch(/private|password|not-for-review/);
        writeFileSync(output, "");
        const last = reviewGuide(repo, attempt, outcome === "new correction" ? correction : "", {
          retry: true, ...((blocked || mixed) && problem),
          refs: gap === "unsupported" && (outcome === "accepted" || outcome === "new correction") ? ["C2-ui1", "C2-rule1"] : undefined,
        });
        expect(last.status, last.stderr).toBe(blocked ? 1 : 0);
        expect(existsSync(checklist)).toBe(false);
        expect(existsSync(patch)).toBe(outcome === "accepted");
        if (outcome === "accepted") {
          const diff = readFileSync(patch, "utf8");
          expect(diff).toContain("+- Corrected heading");
          expect(diff).toContain("+- Corrected control");
          expect(diff).not.toContain(".docs-guide-review.json");
        } else if (blocked) {
          expect(last.stderr).toContain("incomplete after retry");
          expect(readFileSync(output, "utf8")).toBe("");
        } else {
          expect(readFileSync(output, "utf8").trim()).toBe("repair=true");
          expect(JSON.parse(readFileSync(join(repo, ".docs-validation.txt"), "utf8").split("\n").slice(1).join("\n")))
            .toEqual([expect.objectContaining({ correction, id: priorCorrection ? 1 : 2 })]);
        }
        expect(first.stdout + last.stdout + last.stderr + readFileSync(join(root, "summary"), "utf8")).not.toMatch(/private|settings\.tsx/i);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
});

describe("documentation validation repairs", () => {
  const api = load(readFileSync(".github/workflows/http-api-agent.yml", "utf8"));
  const invalid = "Use `POST /api/command` with private-assertion-value.\n";
  const corrected = "Use the [request envelope](/docs/api#endpoint).\n";

  it.each([
    { writer: "api", proposal: invalid, repairs: [corrected], passes: true },
    { writer: "api", proposal: "missing markers\n", repairs: [corrected], passes: true },
    { writer: "guides", proposal: invalid, repairs: ["{unsafe}\n", corrected], passes: true },
    { writer: "api", proposal: invalid, repairs: [invalid, invalid], passes: false },
    { writer: "guides", proposal: "Open People and places.\n", repairs: [invalid, corrected], passes: true },
    { writer: "guides", proposal: "Open People and places.\n", repairs: ["Still wrong\n", "Wrong again\n"], passes: false },
  ] as const)("revalidates $writer until success or exhaustion: $proposal → $repairs", ({ writer, proposal, repairs, passes }) => {
    const root = mkdtempSync(join(tmpdir(), "docs-repairs-"));
    try {
      const repo = join(root, "repo");
      const isApi = writer === "api";
      const page = isApi ? "content/docs/api/orders.mdx" : guides[1];
      const patch = join(repo, isApi ? "api-reference.patch" : "customer-guide.patch");
      mkdirSync(join(repo, "content/docs/api"), { recursive: true });
      installMdxValidation(repo, writer);
      git(repo, "init", "-b", "dev");
      writeFileSync(join(repo, page), "original\n");
      writeFileSync(join(repo, "AGENTS.md"), "merged revision\n");
      git(repo, "add", ".");
      git(repo, "-c", "core.hooksPath=/dev/null", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "baseline");

      const steps = (isApi ? api : workflow).jobs.maintain.steps;
      const validation = steps.findIndex(step => step.name?.startsWith("Validate the "));
      const upload = steps.findIndex(step => step.uses?.startsWith("actions/upload-artifact"));
      const checks = steps.slice(validation, upload).filter(step => step.run && !step.id?.startsWith("accuracy_check_"));
      const output = join(root, "output");
      for (const [attempt, text] of [proposal, ...repairs].entries()) {
        // The PR action fetches dev on every pass and leaves its config unstaged.
        writeFileSync(join(repo, "AGENTS.md"), `Read docs/new-in-dev-${attempt}.md\n`);
        writeFileSync(join(repo, "CLAUDE.local.md"), "new configuration\n");
        git(repo, "add", "AGENTS.md", "CLAUDE.local.md");
        git(repo, "update-ref", "refs/remotes/origin/dev", git(repo, "write-tree"));
        git(repo, "reset", "-q", "HEAD", "--", "AGENTS.md", "CLAUDE.local.md");
        writeFileSync(join(repo, page), text);
        writeFileSync(output, "");
        let result = spawnSync("bash", ["-e", "-o", "pipefail", "-c", checks[attempt].run!], {
          cwd: repo, env: { ...env, GITHUB_EVENT_NAME: "pull_request", BASELINE: "HEAD", GITHUB_OUTPUT: output, RUNNER_TEMP: root }, encoding: "utf8",
        });
        expect(readFileSync(join(repo, "AGENTS.md"), "utf8")).toBe("merged revision\n");
        expect(existsSync(join(repo, "CLAUDE.local.md"))).toBe(false);
        const factual = !isApi && ![invalid, "{unsafe}\n", corrected].includes(text);
        if (!isApi && result.status === 0 && !readFileSync(output, "utf8").includes("repair=true")) {
          expect(existsSync(patch)).toBe(false);
          expect(JSON.stringify(pendingClaims(root))).toContain(text.trim());
          result = reviewGuide(repo, attempt, factual ? "Use Sales and fulfillment, not People and places." : "");
          expect(result.stdout + result.stderr + readFileSync(join(root, "summary"), "utf8")).not.toContain("People and places");
        }
        const again = readFileSync(output, "utf8").includes("repair=true");
        expect(again, result.stderr).toBe(attempt < repairs.length);
        expect(result.status === 0, result.stderr).toBe(again || passes);
        expect(existsSync(patch)).toBe(!again && passes);
        if (again) {
          const feedback = readFileSync(join(repo, ".docs-validation.txt"), "utf8");
          expect(feedback).toContain(page);
          if (factual) {
            expect(feedback).toContain("Use Sales and fulfillment");
            expect(feedback).toContain("components/mgr/views/settings.tsx");
          } else if (text === "missing markers\n") {
            expect(feedback).toContain("API generation");
            expect(readFileSync(join(repo, page), "utf8")).toBe(proposal);
            expect(readFileSync(join(repo, "content/docs/api/catalog.mdx"), "utf8")).toBe("Old catalog reference\n");
          } else {
            expect(feedback).toContain(text === invalid ? "keeps the endpoint in the overview" : "MDX safety");
          }
          expect(feedback).not.toContain("private-assertion-value");
        }
      }
      if (passes) {
        const diff = readFileSync(patch, "utf8");
        expect(diff).toContain(`+${corrected}`);
        expect(diff).not.toContain("AGENTS.md");
        expect(diff).not.toContain(".docs-validation.txt");
        expect(diff).not.toContain(".docs-guide-review.json");
        if (isApi) {
          expect(diff).toContain("+Generated reference");
          expect(diff).toContain("+Updated catalog reference");
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each(["passes", "gap", "correction"] as const)("keeps a split 39-claim proposal atomic when its second task has outcome %s", outcome => {
    const root = mkdtempSync(join(tmpdir(), "guide-split-"));
    try {
      const repo = join(root, "repo");
      mkdirSync(join(repo, "content/docs"), { recursive: true });
      installMdxValidation(repo, "guides");
      git(repo, "init", "-b", "dev");
      git(repo, "add", ".");
      const baseline = git(repo, "write-tree");
      const event = "workflow_dispatch";
      const output = join(root, "output");
      const summary = join(root, "summary");
      const patch = join(repo, "customer-guide.patch");
      const steps = Array.from({ length: 19 }, (_, i) => `- First step ${i + 1}.`);
      const rest = Array.from({ length: 18 }, (_, i) => `- Last step ${i + 1}.`);
      const lines = [...steps, "- Open the list. Choose a row.", ...rest];
      function prepare(attempt: number) {
        writeFileSync(join(repo, guides[1]), lines.join("\n") + "\n");
        git(repo, "add", guides[1]);
        return spawnSync("bun", ["scripts/guide-accuracy.ts", "prepare", baseline, String(attempt)], {
          cwd: repo, encoding: "utf8", env: { ...env, RUNNER_TEMP: root, GITHUB_EVENT_NAME: event, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary },
        });
      }
      const prepared = prepare(0);
      expect(prepared.status, prepared.stderr).toBe(0);
      const report = readFileSync(summary, "utf8");
      expect(report).toContain("Guide draft: 39 changed claims, draft limit 39, factual repair limit 49.");
      expect(report).toContain("Guide tasks: 2 (19 + 20 claims)");
      const first = reviewGuide(repo, 0, outcome === "correction" ? "Fix the last step" : "", {
        event, correctionId: 39, incompleteId: outcome === "gap" ? 39 : undefined,
      });
      expect(first.status, first.stderr).toBe(0);
      const calls: number[][] = readFileSync(join(root, "calls"), "utf8").trim().split("\n").map(line => JSON.parse(line));
      expect(calls.flat()).toEqual(Array.from({ length: 39 }, (_, i) => i + 1));
      expect(calls.every(ids => ids.every(id => id <= 19) || ids.every(id => id > 19))).toBe(true);
      if (outcome === "passes") {
        const diff = readFileSync(patch, "utf8");
        expect(diff).toContain("+- First step 1.");
        expect(diff).toContain("+- Last step 18.");
        return;
      }
      expect(existsSync(patch)).toBe(false);
      if (outcome === "gap") {
        expect(pendingClaims(root)).toMatchObject([{ id: 39 }]);
        const retry = reviewGuide(repo, 0, "", { event, retry: true, incompleteId: 39 });
        expect(retry.stderr).toContain("incomplete after retry");
        expect(existsSync(patch)).toBe(false);
      } else {
        const feedback = join(repo, ".docs-validation.txt");
        expect(readFileSync(feedback, "utf8")).toContain("39/49 changed claims");
        rmSync(feedback);
        lines.push(...Array.from({ length: 11 }, (_, i) => `- Extra step ${i}.`));
        expect(prepare(1).status).toBe(0);
        expect(readFileSync(feedback, "utf8")).toContain("Reduce the changed-claim count by at least 1.");
        expect(existsSync(patch)).toBe(false);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    ["missing evidence", 0, "Second correction"],
    ["a factual error left after two repairs", 2, "Second correction"],
    ["sensitive text", 0, "Email owner@example.com"],
  ] as const)("publishes confirmed passages and hands back one with %s", (problem, attempt, text) => {
    const root = mkdtempSync(join(tmpdir(), "guide-held-back-"));
    try {
      const repo = join(root, "repo");
      mkdirSync(join(repo, "content/docs"), { recursive: true });
      installMdxValidation(repo, "guides");
      git(repo, "init", "-b", "dev");
      const page = join(repo, guides[1]);
      writeFileSync(page, "First\n\nUnchanged\n\nSecond\n\nUnchanged too\n\nThird\n");
      git(repo, "add", ".");
      const baseline = git(repo, "write-tree");
      writeFileSync(page, `First correction\n\nUnchanged\n\n${text}. Same passage.\n\nUnchanged too\n\nThird correction\n`);
      git(repo, "add", guides[1]);
      const prepare = spawnSync("bun", ["scripts/guide-accuracy.ts", "prepare", baseline, String(attempt)], {
        cwd: repo, encoding: "utf8", env: { ...env, RUNNER_TEMP: root, GITHUB_OUTPUT: join(root, "output") },
      });
      expect(prepare.status, prepare.stderr).toBe(0);
      const wrong = attempt === 2;
      let last = reviewGuide(repo, attempt, wrong ? "private correction" : "", wrong ? { correctionId: 2 } : { badId: 2 });
      if (!wrong) last = reviewGuide(repo, attempt, "", { retry: true, badId: 2 });
      expect(last.status, last.stderr).toBe(0);
      const patch = readFileSync(join(repo, "customer-guide.patch"), "utf8");
      expect(patch).toContain("+First correction");
      expect(patch).toContain("+Third correction");
      expect(readFileSync(page, "utf8")).toBe("First correction\n\nUnchanged\n\nSecond\n\nUnchanged too\n\nThird correction\n");
      expect(git(repo, "show", `:${guides[1]}`)).not.toContain("Same passage");
      const held = readFileSync(join(repo, "guide-held-back.md"), "utf8");
      expect(held).toContain(guides[1]);
      expect(held).toContain(problem === "sensitive text" ? "Text withheld" : `    +${text}.`);
      expect(held).toContain(wrong ? "factual error" : "quote mismatch");
      expect(held + last.stdout + readFileSync(join(root, "summary"), "utf8")).not.toMatch(/private|owner@|First correction/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  const longStep = `Second ${"very ".repeat(200)}long step.`;
  it.each([
    ["restores a deletion below a confirmed insertion", "Top\n\nKeep one\n\nKeep two\n\nKeep three\n\nDeleted step.\n\nEnd\n",
      "Top\n\nNew one\nNew two\nNew three\n\nKeep one\n\nKeep two\n\nKeep three\n\nEnd\n", "Top\n\nNew one\nNew two\nNew three\n\nKeep one\n\nKeep two\n\nKeep three\n\nDeleted step.\n\nEnd\n", "    -Deleted step."],
    ["keeps text whose move was not confirmed", "Top\n\nIntro\n\nMoved step.\n\nMiddle one\n\nMiddle two\n\nMiddle three\n\nEnd\n\nLast\n",
      "Top confirmed\n\nIntro\n\nMiddle one\n\nMiddle two\n\nMiddle three\n\nEnd\n\nMoved step.\n\nLast\n", "Top confirmed\n\nIntro\n\nMoved step.\n\nMiddle one\n\nMiddle two\n\nMiddle three\n\nEnd\n\nLast\n", "    +Moved step."],
    ["shows a single-sentence change", "First\n\nKeep\n\nSecond\n",
      "First confirmed\n\nKeep\n\nSecond correction.\n", "First confirmed\n\nKeep\n\nSecond\n", "    +Second correction."],
    ["withholds text too long for the pull request", "First\n\nKeep\n\nSecond\n",
      `First confirmed\n\nKeep\n\n${longStep}\n`, "First confirmed\n\nKeep\n\nSecond\n", "Text withheld"],
    ["ignores markup shared with a confirmed edit", "<Note>\nOld note.\n</Note>\n\nKeep one\n\nKeep two\n\nKeep three\n\nEnd\n",
      "Keep one\n\nKeep two\n\nKeep three\n\n<Note>\nNew note.\n</Note>\n\nEnd\n", "Keep one\n\nKeep two\n\nKeep three\n\nEnd\n", "    +</Note>"],
    ["removes a new page", "First\n", "First confirmed\n", "First confirmed\n", "    +New page.", "docs/zz-new.md"],
  ])("%s when a passage is held back", (_name, before, after, expected, shown, created = "") => {
    const root = mkdtempSync(join(tmpdir(), "guide-held-text-"));
    try {
      const repo = join(root, "repo");
      mkdirSync(join(repo, "content/docs"), { recursive: true });
      installMdxValidation(repo, "guides");
      git(repo, "init", "-b", "dev");
      const page = join(repo, guides[1]);
      writeFileSync(page, before);
      git(repo, "add", ".");
      const baseline = git(repo, "write-tree");
      writeFileSync(page, after);
      if (created) {
        mkdirSync(join(repo, "docs"));
        writeFileSync(join(repo, created), "New page.\n");
      }
      git(repo, "add", "content", ...(created ? [created] : []));
      const prepare = spawnSync("bun", ["scripts/guide-accuracy.ts", "prepare", baseline], {
        cwd: repo, encoding: "utf8", env: { ...env, RUNNER_TEMP: root, GITHUB_OUTPUT: join(root, "output") },
      });
      expect(prepare.status, prepare.stderr).toBe(0);
      const last = pendingClaims(root).at(-1).id;
      reviewGuide(repo, 0, "", { incompleteId: last });
      const retry = reviewGuide(repo, 0, "", { retry: true, incompleteId: last });
      expect(retry.status, retry.stderr).toBe(0);
      expect(readFileSync(page, "utf8")).toBe(expected);
      expect(git(repo, "diff", "--cached", "--name-only", baseline)).toBe(guides[1]);
      expect(readFileSync(join(repo, "guide-held-back.md"), "utf8")).toContain(shown);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("respects a removed paragraph across replacements and isolates retries in all three tasks", () => {
    const root = mkdtempSync(join(tmpdir(), "guide-split-retry-"));
    try {
      const repo = join(root, "repo");
      mkdirSync(join(repo, "content/docs"), { recursive: true });
      installMdxValidation(repo, "guides");
      git(repo, "init", "-b", "dev");
      const page = join(repo, guides[1]);
      const steps = Array.from({ length: 40 }, (_, i) => `- Old ${i + 1}.`);
      steps[19] += " Second sentence.";
      writeFileSync(page, steps.join("\n") + "\n");
      git(repo, "add", ".");
      const baseline = git(repo, "write-tree");
      writeFileSync(page, Array.from({ length: 41 }, (_, i) => `- New ${i + 1}.`).join("\n") + "\n");
      git(repo, "add", guides[1]);
      const event = "schedule";
      const summary = join(root, "summary");
      const result = spawnSync("bun", ["scripts/guide-accuracy.ts", "prepare", baseline], {
        cwd: repo, encoding: "utf8", env: { ...env, RUNNER_TEMP: root, GITHUB_EVENT_NAME: event, GITHUB_OUTPUT: join(root, "output"), GITHUB_STEP_SUMMARY: summary },
      });
      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(summary, "utf8")).toContain("Guide tasks: 3 (19 + 20 + 2 claims)");
      const first = reviewGuide(repo, 0, "", { event, badId: 19, incompleteId: 20 });
      expect(first.status, first.stderr).toBe(0);
      expect(existsSync(join(repo, "customer-guide.patch"))).toBe(false);
      expect(pendingClaims(root).map((item: { id: number }) => item.id)).toEqual([19, 20]);
      const retry = reviewGuide(repo, 0, "", { event, retry: true });
      expect(retry.status, retry.stderr).toBe(0);
      expect(readFileSync(join(root, "calls"), "utf8").trim().split("\n").slice(-2)).toEqual(["[19]", "[20]"]);
      expect(readFileSync(join(repo, "customer-guide.patch"), "utf8")).toContain("+- New 41.");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([[false, 20], [true, 21], [false, 39]] as const)(
    "gives a 40-claim passage one repair before review (whitespace failure: %s, repaired size: %i)", (whitespace, size) => {
      const root = mkdtempSync(join(tmpdir(), "guide-consolidation-"));
      try {
        const repo = join(root, "repo");
        mkdirSync(join(repo, "content/docs"), { recursive: true });
        installMdxValidation(repo, "guides");
        git(repo, "init", "-b", "dev");
        git(repo, "add", ".");
        git(repo, "-c", "core.hooksPath=/dev/null", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "baseline");
        const output = join(root, "output");
        const summary = join(root, "summary");
        const patch = join(repo, "customer-guide.patch");
        const event = "workflow_dispatch";
        function validate(attempt: number, count: number) {
          const steps = Array.from({ length: count }, (_, i) => `Step ${i + 1}.`);
          const suffix = !attempt && whitespace ? "  \n" : "\n";
          writeFileSync(join(repo, guides[1]), steps.join(" ") + suffix);
          if (!attempt) git(repo, "add", guides[1]);
          writeFileSync(output, "");
          return spawnSync("bash", ["scripts/validate-docs.sh", "guides", String(attempt)], {
            cwd: repo, encoding: "utf8", env: { ...env, BASELINE: "HEAD", GITHUB_EVENT_NAME: event, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, RUNNER_TEMP: root },
          });
        }
        const draft = validate(0, 40);
        expect(draft.status, draft.stderr).toBe(0);
        if (whitespace) expect(draft.stderr).toContain("Documentation validation failed: Whitespace");
        else expect(draft.stdout).toContain("Guide draft: 40 changed claims, draft limit 20");
        expect(readFileSync(output, "utf8").trim()).toBe("repair=true");
        const feedback = readFileSync(join(repo, ".docs-validation.txt"), "utf8");
        expect(feedback).toContain("Reduce the changed-claim count by at least 20.");
        expect(feedback).toContain(`${guides[1]}:1-1`);
        expect(draft.stdout + draft.stderr).not.toContain("Step 40.");
        expect(existsSync(join(root, "guide-review.json"))).toBe(false);
        expect(existsSync(patch)).toBe(false);
        const repaired = validate(1, size);
        expect(existsSync(patch)).toBe(false);
        if (size > 20) {
          expect(repaired.status).not.toBe(0);
          expect(repaired.stderr).toContain(`exceeds the 20-claim limit (${size})`);
          expect(readFileSync(output, "utf8")).toBe("");
          expect(existsSync(join(root, "guide-review.json"))).toBe(false);
          return;
        }
        expect(repaired.status, repaired.stderr).toBe(0);
        expect(readFileSync(output, "utf8").trim(), repaired.stderr).toBe("review=true");
        expect(pendingClaims(root)).toHaveLength(20);
        const verified = reviewGuide(repo, 1, "", { event });
        expect(verified.status, verified.stderr).toBe(0);
        expect(verified.stdout).toContain("20/20 changes verified");
        expect(readFileSync(patch, "utf8")).toContain("Step 20.");
        expect(readFileSync(patch, "utf8")).not.toContain("Step 21.");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }, 30_000,
  );

  it("preserves the split draft budget when whitespace validation fails first", () => {
    const root = mkdtempSync(join(tmpdir(), "guide-size-before-repair-"));
    try {
      const repo = join(root, "repo");
      mkdirSync(join(repo, "content/docs"), { recursive: true });
      installMdxValidation(repo, "guides");
      git(repo, "init", "-b", "dev");
      git(repo, "add", ".");
      git(repo, "-c", "core.hooksPath=/dev/null", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "baseline");
      writeFileSync(join(repo, guides[1]), "- Step with trailing whitespace  \n".repeat(40));
      git(repo, "add", guides[1]);
      const output = join(root, "output");
      writeFileSync(output, "");
      const result = spawnSync("bash", ["scripts/validate-docs.sh", "guides", "0"], {
        cwd: repo, encoding: "utf8", env: { ...env, BASELINE: "HEAD", GITHUB_EVENT_NAME: "schedule", GITHUB_OUTPUT: output, RUNNER_TEMP: root },
      });
      expect(result.stderr).toContain("Documentation validation failed: Whitespace");
      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(output, "utf8").trim()).toBe("repair=true");
      expect(readFileSync(join(repo, ".docs-validation.txt"), "utf8")).toContain("40/40 changed claims");
      expect(existsSync(join(root, "guide-review.json"))).toBe(false);
      expect(existsSync(join(repo, "customer-guide.patch"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([[30, 20], [32, 19]])("gates a final repair of %i claims after a draft of %i", (finalCount, initialCount) => {
    const root = mkdtempSync(join(tmpdir(), "guide-repair-cap-"));
    try {
      const repo = join(root, "repo");
      mkdirSync(join(repo, "content/docs"), { recursive: true });
      installMdxValidation(repo, "guides");
      git(repo, "init", "-b", "dev");
      git(repo, "add", ".");
      git(repo, "-c", "core.hooksPath=/dev/null", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "baseline");
      const output = join(root, "output");
      const feedback = join(repo, ".docs-validation.txt");
      const patch = join(repo, "customer-guide.patch");
      const event = "schedule";
      const summary = join(root, "summary");
      function validate(attempt: number, count: number) {
        const steps = Array.from({ length: count }, (_, i) => `- Step ${i + 1}`);
        if (attempt) {
          steps[0] = "- Corrected step 1";
          steps[count - 1] = `- Corrected step ${count}`;
        }
        writeFileSync(join(repo, guides[1]), steps.join("\n") + "\n");
        if (!attempt) git(repo, "add", guides[1]);
        writeFileSync(output, "");
        return spawnSync("bash", ["scripts/validate-docs.sh", "guides", String(attempt)], {
          cwd: repo, encoding: "utf8", env: { ...env, BASELINE: "HEAD", GITHUB_EVENT_NAME: event, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, RUNNER_TEMP: root },
        });
      }
      const initial = validate(0, initialCount);
      expect(initial.status, initial.stderr).toBe(0);
      expect(readFileSync(output, "utf8"), initial.stderr).toContain("review=true");
      expect(readFileSync(summary, "utf8")).toContain(`Guide draft: ${initialCount} changed claims, draft limit 20, factual repair limit 30.`);
      const review = reviewGuide(repo, 0, "Fix the step", { event, correctionId: 1 });
      expect(review.status, review.stderr).toBe(0);
      expect(readFileSync(feedback, "utf8")).toContain(`${initialCount}/30 changed claims. Replace in place; at most ${30 - initialCount} additional claims`);
      expect(JSON.parse(readFileSync(feedback, "utf8").split("\n").slice(1).join("\n"))[0]).toMatchObject({ path: guides[1], line: 1 });
      const over = validate(1, 31);
      expect(over.status, over.stderr).toBe(0);
      expect(readFileSync(output, "utf8").trim()).toBe("repair=true");
      const note = readFileSync(feedback, "utf8");
      expect(note).toContain("Reduce the changed-claim count by at least 1.");
      const added = `${guides[1]}:${initialCount + 1}-31`;
      expect(note).toContain(`${added} (passage change: +${31 - initialCount})\n${guides[1]}:1-1 (passage change: 0)`);
      expect(over.stdout + over.stderr + readFileSync(summary, "utf8")).not.toContain(added);
      expect(existsSync(join(root, "guide-review.json"))).toBe(false);
      expect(existsSync(patch)).toBe(false);
      const final = validate(2, finalCount);
      if (finalCount > 30) {
        expect(final.status).not.toBe(0);
        expect(final.stderr).toContain("exceeds the 30-claim limit (32)");
        expect(readFileSync(output, "utf8")).toBe("");
        expect(existsSync(patch)).toBe(false);
      } else {
        expect(final.status, final.stderr).toBe(0);
        expect(pendingClaims(root)).toHaveLength(30);
        expect(existsSync(patch)).toBe(false);
        const verified = reviewGuide(repo, 2, "", { event });
        expect(verified.status, verified.stderr).toBe(0);
        expect(verified.stdout).toContain("30/30 changes verified, 0 corrections");
        expect(readFileSync(patch, "utf8")).toContain("Corrected step 30");
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);

  it.each(["correction only", "mixed evidence"])("keeps a private replay when the final passage fails: %s", mode => {
    const root = mkdtempSync(join(tmpdir(), "guide-replay-"));
    try {
      const gpg = (...args: string[]) => execFileSync("gpg", ["--no-options", "--batch", "--homedir", root, ...args],
        { encoding: "utf8", stdio: "pipe" });
      gpg("--pinentry-mode", "loopback", "--passphrase", "", "--quick-generate-key", "Test <test@example.invalid>", "rsa2048", "cert,encrypt", "0");
      const recipient = gpg("--armor", "--export", "test@example.invalid");
      const repo = join(root, "repo");
      mkdirSync(join(repo, "content/docs"), { recursive: true });
      installMdxValidation(repo, "guides");
      git(repo, "init", "-b", "dev");
      git(repo, "add", ".");
      git(repo, "-c", "core.hooksPath=/dev/null", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "baseline");
      writeFileSync(join(repo, guides[1]), "- Wrong heading\n- Second label\n- Confirmed label\n");
      git(repo, "add", guides[1]);
      const prepare = spawnSync("bun", ["scripts/guide-accuracy.ts", "prepare", "HEAD", "2"], {
        cwd: repo, encoding: "utf8", env: { ...env, RUNNER_TEMP: root, GITHUB_OUTPUT: join(root, "output") },
      });
      expect(prepare.status, prepare.stderr).toBe(0);
      const mixed = mode === "mixed evidence";
      const first = reviewGuide(repo, 2, mixed ? "Private correction" : "", { incompleteId: mixed ? 2 : 1, correctionId: 1 });
      expect(first.status, first.stderr).toBe(0);
      const last = reviewGuide(repo, 2, mixed ? "" : "Private correction", { retry: true, recipient, incompleteId: mixed ? 2 : undefined });
      expect(last.status).toBe(1);
      expect(existsSync(join(repo, "customer-guide.patch"))).toBe(false);
      const report = last.stdout + last.stderr + readFileSync(join(root, "summary"), "utf8");
      expect(report).toContain("Guide changes still needing correction: 1");
      expect(report).not.toMatch(/Private correction|Wrong heading|Second label|settings\.tsx/);
      const record = gpg("--decrypt", join(root, "guide-replay-3.gpg"));
      expect(selectReplay(record, 1).claim).toMatchObject({
        diff: ["+- Wrong heading"], sources: ["components/mgr/views/settings.tsx"],
      });
      if (mixed) expect(selectReplay(record, 2).claim.missing).toContain("incomplete review");
      expect(record).not.toMatch(/Private correction|Confirmed label/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("requires a real guide edit and fresh evidence for previously unresolved passages after a mixed review", () => {
    const root = mkdtempSync(join(tmpdir(), "mixed-review-"));
    try {
      const repo = join(root, "repo");
      mkdirSync(join(repo, "content/docs"), { recursive: true });
      installMdxValidation(repo, "guides");
      git(repo, "init", "-b", "dev");
      const page = join(repo, guides[1]);
      writeFileSync(page, "original\n");
      git(repo, "add", ".");
      git(repo, "-c", "core.hooksPath=/dev/null", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "baseline");
      const output = join(root, "output");
      const validate = (attempt: number) => spawnSync("bash", ["scripts/validate-docs.sh", "guides", String(attempt)], {
        cwd: repo, encoding: "utf8", env: { ...env, BASELINE: "HEAD", GITHUB_OUTPUT: output, RUNNER_TEMP: root },
      });
      writeFileSync(page, "- Wrong title\n- Check the fulfillment section.\n");
      git(repo, "add", guides[1]);
      const first = validate(0);
      expect(first.status, first.stderr).toBe(0);
      expect(readFileSync(output, "utf8"), first.stderr).toContain("review=true");
      expect(reviewGuide(repo, 0, "Fix title", { incompleteId: 2 }).status).toBe(0);
      const mixed = reviewGuide(repo, 0, "", { retry: true, incompleteId: 2, recipient: "malformed-test-key" });
      expect(mixed.status, mixed.stderr).toBe(0);
      expect(mixed.stderr).toContain("Guide replay unavailable");
      expect(mixed.stderr + mixed.stdout).not.toMatch(/malformed-test-key|Wrong title/);
      expect(existsSync(join(root, "guide-replay-1.gpg"))).toBe(false);
      expect(readFileSync(join(repo, ".docs-validation.txt"), "utf8")).toContain("Fix title");
      expect(validate(1).stderr).toContain("made no changes");
      writeFileSync(page, "- Sales and fulfillment\n- Check the fulfillment section.\n");
      const revised = validate(1);
      expect(revised.status, revised.stderr).toBe(0);
      expect(pendingClaims(root)).toMatchObject([
        { id: 1, diff: expect.arrayContaining(["+- Sales and fulfillment"]) },
        { id: 2, diff: expect.arrayContaining(["+- Check the fulfillment section."]) },
      ]);
      expect(reviewGuide(repo, 1, "", { incompleteId: 2 }).status).toBe(0);
      const retry = reviewGuide(repo, 1, "", { retry: true, incompleteId: 2 });
      expect(retry.stderr).toContain("incomplete after retry");
      expect(existsSync(join(repo, "customer-guide.patch"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each(["tests/docs.test.ts", "scripts/validate-docs.sh", "app/page.tsx", "AGENTS.md", guides[2]])("rejects a repair touching %s before running it", path => {
    checkPublication(repo => {
      writeFileSync(join(repo, guides[1]), "{unsafe}\n");
      writeFileSync(join(repo, ".docs-agent-findings.jsonl"), "original finding\n");
    }, ({ root, repo }) => {
      const output = join(root, "retry");
      writeFileSync(join(repo, guides[1]), corrected);
      mkdirSync(join(repo, "app"));
      git(repo, "update-ref", "refs/remotes/origin/dev", "HEAD");
      writeFileSync(join(repo, path), "not an authorized edit\n");
      const run = workflow.jobs.maintain.steps.find(step => step.name === "Recheck the guide after repair")!.run!;
      const result = spawnSync("bash", ["-e", "-o", "pipefail", "-c", run], {
        cwd: repo, env: { ...env, GITHUB_EVENT_NAME: "pull_request", BASELINE: "HEAD", GITHUB_OUTPUT: output, RUNNER_TEMP: root }, encoding: "utf8",
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(path === "AGENTS.md" ? "differs from the trusted dev" : "outside the original proposal");
      expect(existsSync(join(repo, "customer-guide.patch"))).toBe(false);
      expect(readFileSync(join(root, "doc-findings.jsonl"), "utf8")).toBe("original finding\n");
    });
  });
});

describe("documentation agent workflow", () => {
  it.each(["documentation-agent", "http-api-agent"])("%s accepts dev events only and publishes from fresh dev with pre-image history", file => {
    const agent = load(readFileSync(`.github/workflows/${file}.yml`, "utf8"));
    const accepts = new Function("github", "needs", "cancelled", "contains", `return (${agent.jobs.maintain.if});`);
    const backlogAccepts = new Function("github", `return (${agent.jobs.backlog.if});`);
    expect(agent.on.pull_request.branches).toEqual(["dev"]);
    // A dependency bump or another agent's PR changes nothing a customer or API caller sees.
    expect(agent.jobs.maintain.if).toContain("github.event.pull_request.user.type != 'Bot'");
    for (const branch of ["dev", "main"]) {
      for (const [event, schedule] of [
        ["workflow_dispatch", undefined],
        ["schedule", "0 10 * * 1"],
        ["schedule", "17 11 * * *"],
        ["pull_request", undefined],
      ]) {
        const github = {
          event_name: event,
          ref: `refs/heads/${branch}`,
          event: {
            schedule,
            pull_request: { merged: true, base: { ref: branch }, head: { ref: "feature" }, user: { type: "User" }, body: "" },
          },
        };
        expect(accepts(github, { backlog: { outputs: { work: "true" } } }, () => false, (body: string, text: string) => body.includes(text))).toBe(branch === "dev");
        expect(backlogAccepts(github)).toBe(branch === "dev" && schedule === "17 11 * * *");
      }
    }
    const checkout = (steps: Step[]) => steps.find(step => step.uses?.startsWith("actions/checkout"))!.with!;
    const ref = checkout(agent.jobs.maintain.steps).ref!;
    const revision = new Function("github", `return (${ref.slice(3, -2)});`);
    expect(revision({ sha: "audit-start", event: { pull_request: {} } })).toBe("audit-start");
    expect(revision({ sha: "event", event: { pull_request: { merge_commit_sha: "merged" } } })).toBe("merged");
    expect(checkout(agent.jobs.report.steps).ref).toBe("dev");
    expect(checkout(agent.jobs.publish.steps).ref).toBe("dev");
    expect(checkout(agent.jobs.publish.steps)["fetch-depth"]).toBe(0);
  });

  it.each(["documentation-agent", "http-api-agent"])("%s alerts the watchdog only after saving a blocked non-daily patch", file => {
    const { steps } = load(readFileSync(`.github/workflows/${file}.yml`, "utf8")).jobs.maintain;
    const upload = steps.findIndex(step => step.uses?.startsWith("actions/upload-artifact"));
    const patch = steps[upload];
    const alert = steps.slice(upload + 1).find(step => step.id === "blocked")!;
    const shouldUpload = new Function("steps", `return (${patch.if});`);
    const shouldFail = new Function("steps", "github", `return (${alert.if});`);
    for (const schedule of [undefined, "0 10 * * 1", "17 11 * * *"]) {
      const github = { event: { schedule } };
      function alerts(publishable: boolean, changed: boolean) {
        const pending = { outputs: { publishable: String(publishable) } };
        const validate = { outputs: { changed: String(changed) } };
        const outcome = shouldUpload({ validate }) ? "success" : "skipped";
        return shouldFail({ pending, [patch.id!]: { outcome } }, github);
      }
      expect(alerts(false, true)).toBe(schedule !== "17 11 * * *");
      expect(alerts(false, false)).toBe(false);
      expect(alerts(true, true)).toBe(false);
    }
    expect(command(process.cwd(), "bash", ["-ec", alert.run!]).status).toBe(1);
  });

  it("adds a new task without dropping another guide's pending correction or a later dev edit", () => {
    const root = mkdtempSync(join(tmpdir(), "docs-cumulative-"));
    try {
      const result = publication(root, repo => {
        expect(readFileSync(join(repo, guides[1]), "utf8")).toBe("pending instructions\n");
        writeFileSync(join(repo, guides[2]), "new portal walkthrough\n");
      }, repo => writeFileSync(join(repo, guides[0]), "revised chooser\n"), guides[1]);
      expect(result.published?.status, result.published?.stderr).toBe(0);
      expect(guides.map(path => readFileSync(join(result.repo, path), "utf8"))).toEqual([
        "revised chooser\n", "pending instructions\n", "new portal walkthrough\n",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("leaves the open PR alone on a no-op and refuses pending executable changes", () => {
    for (const path of [guides[2], "other.ts"]) {
      const root = mkdtempSync(join(tmpdir(), "docs-pending-"));
      try {
        const run = () => publication(root, () => {}, undefined, path);
        if (path === "other.ts") expect(run).toThrow("non-document");
        else {
          const result = run();
          expect(result.validated.status).toBe(0);
          expect(result.published).toBeUndefined();
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });

  it.each([
    ["documentation-agent", "edit", "documentation/user-guide", guides[1], guides[2]],
    ["documentation-agent", "rename", "documentation/user-guide", "docs/setup.md", guides[2]],
    ["http-api-agent", "edit", "docs/http-api", "content/docs/api/orders.mdx", "content/docs/api/team.mdx"],
  ])("%s reviews clean dev after a conflicting %s without publishing over the PR", (file, change, branch, path, other) => {
    const root = mkdtempSync(join(tmpdir(), "docs-conflict-"));
    try {
      const repo = join(root, "repo");
      mkdirSync(join(repo, "content/docs/api"), { recursive: true });
      mkdirSync(join(repo, "docs"));
      git(repo, "init", "-b", "dev");
      git(repo, "config", "core.hooksPath", "/dev/null");
      git(repo, "config", "user.email", "fixture@example.invalid");
      git(repo, "config", "user.name", "Fixture");
      writeFileSync(join(repo, path), "Original instructions\n");
      writeFileSync(join(repo, other), "Unchanged on dev\n");
      git(repo, "add", ".");
      git(repo, "commit", "-m", "Original");
      git(repo, "switch", "-c", branch);
      writeFileSync(join(repo, path), "Pending correction\n");
      writeFileSync(join(repo, other), "Independent pending correction\n");
      git(repo, "commit", "-am", "Pending");
      const tip = git(repo, "rev-parse", "HEAD");
      git(repo, "update-ref", `refs/remotes/origin/${branch}`, tip);
      git(repo, "switch", "dev");
      writeFileSync(join(root, "gh"), `#!/bin/sh\necho 33:${tip}:dev\n`, { mode: 0o755 });
      const { maintain, publish } = load(readFileSync(`.github/workflows/${file}.yml`, "utf8")).jobs;
      const output = join(root, "output");
      const summary = join(root, "summary");
      const prepare = () => spawnSync("bash", [resolve("scripts/rolling-docs.sh"), "prepare", branch], {
        cwd: repo, encoding: "utf8", env: { ...env, PATH: `${root}:${env.PATH}`, RUNNER_TEMP: root,
          GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary },
      });
      const canPublish = new Function("needs", "cancelled", `return (${publish.if});`);
      function publishAfterEdit() {
        const outputs = Object.fromEntries(readFileSync(output, "utf8").trim().split("\n").map(line => line.split("=")));
        const steps = { pending: { outputs }, validate: { outputs: { changed: "true" } } };
        const job = Object.fromEntries(["changed", "publishable"].map(key => [
          key, new Function("steps", `return (${maintain.outputs[key].slice(3, -2)});`)(steps),
        ]));
        return canPublish({ maintain: { result: "success", outputs: job } }, () => false);
      }

      const clean = prepare();
      expect(clean.status, clean.stderr).toBe(0);
      expect(readFileSync(join(repo, other), "utf8")).toBe("Independent pending correction\n");
      expect(publishAfterEdit()).toBe(true);

      git(repo, "reset", "--hard", "HEAD");
      if (change === "rename") git(repo, "mv", path, "docs/install.md");
      else writeFileSync(join(repo, path), "New instructions on dev\n");
      git(repo, "commit", "-am", "Overlapping change");
      rmSync(output);
      const conflict = prepare();
      expect(conflict.status, conflict.stderr).toBe(0);
      expect(git(repo, "status", "--porcelain")).toBe("");
      expect(readFileSync(output, "utf8")).toContain(`tree=${git(repo, "rev-parse", "HEAD^{tree}")}\n`);
      expect(readFileSync(summary, "utf8")).toContain("#33");
      expect(publishAfterEdit()).toBe(false);

      expect(git(repo, "rev-parse", `refs/remotes/origin/${branch}`)).toBe(tip);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([true, false])("can prepare an API checkout with a retained branch (open: %s)", open => {
    const root = mkdtempSync(join(tmpdir(), "api-checkout-"));
    try {
      const source = join(root, "source");
      const path = "content/docs/api/orders.mdx";
      mkdirSync(join(source, "content/docs/api"), { recursive: true });
      git(source, "init", "-b", "dev");
      git(source, "config", "core.hooksPath", "/dev/null");
      git(source, "config", "user.email", "fixture@example.invalid");
      git(source, "config", "user.name", "Fixture");
      writeFileSync(join(source, path), "published\n");
      git(source, "add", ".");
      git(source, "commit", "-m", "Published");
      git(source, "switch", "-c", "docs/http-api");
      writeFileSync(join(source, path), "pending\n");
      git(source, "commit", "-am", "Proposed");
      const sha = git(source, "rev-parse", "HEAD");
      git(source, "switch", "dev");
      const api = load(readFileSync(".github/workflows/http-api-agent.yml", "utf8"));
      const depth = api.jobs.maintain.steps.find(step => step.uses?.startsWith("actions/checkout"))!.with?.["fetch-depth"] ?? 1;
      git(root, "clone", ...(depth ? ["--depth", String(depth)] : []), `file://${source}`, "checkout");
      writeFileSync(join(root, "gh"), `#!/bin/sh\necho '${open ? `33:${sha}:dev` : ""}'\n`, { mode: 0o755 });
      const output = join(root, "output");
      const cwd = join(root, "checkout");
      const prepared = spawnSync("bash", [resolve("scripts/rolling-docs.sh"), "prepare", "docs/http-api"], {
        cwd, env: { ...env, PATH: `${root}:${env.PATH}`, RUNNER_TEMP: root, GITHUB_OUTPUT: output }, encoding: "utf8",
      });
      expect(prepared.status, prepared.stderr).toBe(0);
      expect(readFileSync(join(cwd, path), "utf8")).toBe(open ? "pending\n" : "published\n");
      expect(readFileSync(output, "utf8")).toContain(`sha=${sha}\n`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each(["documentation/user-guide", "docs/http-api"])("%s refuses a production or ambiguous pending PR before reading or pushing its branch", branch => {
    const root = mkdtempSync(join(tmpdir(), "docs-wrong-base-"));
    try {
      writeFileSync(join(root, "git"), `#!/bin/sh\ntouch "${root}/git-called"\n`, { mode: 0o755 });
      for (const pending of ["33:abc:main", "33:abc:dev\n34:def:main", "33:abc:dev\n34:def:dev"]) {
        // Filtering by dev would hide the production PR and must not bypass the guard.
        writeFileSync(join(root, "gh"), `#!/bin/sh\nfor arg; do [ "$arg" != --base ] || exit 0; done\nprintf '%s\\n' '${pending}'\n`, { mode: 0o755 });
        for (const operation of ["prepare", "push"]) {
          const result = spawnSync("bash", [resolve("scripts/rolling-docs.sh"), operation, branch], {
            cwd: root,
            env: { ...env, PATH: `${root}:${env.PATH}`, RUNNER_TEMP: root, GITHUB_OUTPUT: join(root, "output"), EXPECTED_PR: "33:abc", EXPECTED_SHA: "abc" },
            encoding: "utf8",
          });
          expect(result.status).toBe(1);
          expect(result.stderr).toContain("must target dev exclusively");
          expect(existsSync(join(root, "git-called"))).toBe(false);
          expect(existsSync(join(root, "output"))).toBe(false);
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("does not treat a failed PR lookup as an absent PR", () => {
    const root = mkdtempSync(join(tmpdir(), "docs-lookup-"));
    try {
      writeFileSync(join(root, "gh"), "#!/bin/sh\necho 'Lookup failed' >&2\nexit 1\n", { mode: 0o755 });
      writeFileSync(join(root, "git"), `#!/bin/sh\ntouch "${root}/git-called"\n`, { mode: 0o755 });
      for (const operation of ["prepare", "push"]) {
        const result = spawnSync("bash", [resolve("scripts/rolling-docs.sh"), operation, "documentation/user-guide"], {
          cwd: root,
          env: { ...env, PATH: `${root}:${env.PATH}`, RUNNER_TEMP: root, GITHUB_OUTPUT: join(root, "output"), EXPECTED_PR: "", EXPECTED_SHA: "" },
          encoding: "utf8",
        });
        expect(result.status).toBe(1);
        expect(result.stderr).toContain("Lookup failed");
        expect(existsSync(join(root, "git-called"))).toBe(false);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("stops a push retry if the pending PR is retargeted to production", () => {
    const root = mkdtempSync(join(tmpdir(), "docs-retarget-"));
    try {
      writeFileSync(join(root, "gh"), `#!/bin/sh\nif [ -f "${root}/pushed" ]; then echo 33:abc:main; else echo 33:abc:dev; fi\n`, { mode: 0o755 });
      writeFileSync(join(root, "git"), `#!/bin/sh\necho "$*" >> "${root}/pushed"\nexit 1\n`, { mode: 0o755 });
      writeFileSync(join(root, "sleep"), "#!/bin/sh\n", { mode: 0o755 });
      const result = spawnSync("bash", [resolve("scripts/rolling-docs.sh"), "push", "documentation/user-guide"], {
        cwd: root,
        env: { ...env, PATH: `${root}:${env.PATH}`, EXPECTED_PR: "33:abc", EXPECTED_SHA: "abc" },
        encoding: "utf8",
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("must target dev exclusively");
      expect(readFileSync(join(root, "pushed"), "utf8")).toBe("push --force-with-lease=refs/heads/documentation/user-guide:abc origin documentation/user-guide\n");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("does not push after the reviewed PR was merged or closed during the pass", () => {
    const root = mkdtempSync(join(tmpdir(), "docs-closed-"));
    try {
      writeFileSync(join(root, "gh"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      writeFileSync(join(root, "git"), `#!/bin/sh\ntouch "${root}/pushed"\n`, { mode: 0o755 });
      const result = spawnSync("bash", ["scripts/rolling-docs.sh", "push", "documentation/user-guide"], {
        env: { ...env, PATH: `${root}:${env.PATH}`, EXPECTED_PR: "33:abc", EXPECTED_SHA: "abc" }, encoding: "utf8",
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("PR changed");
      expect(existsSync(join(root, "pushed"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("preserves an untouched guide updated in B while publishing the A audit change", () => {
    checkPublication(
      (repo) => writeFileSync(join(repo, guides[1]), "agent correction\n"),
      ({ repo, published }) => {
        expect(published?.status, published?.stderr).toBe(0);
        expect(readFileSync(join(repo, guides[2]), "utf8")).toBe("new dev prose\n");
        expect(readFileSync(join(repo, guides[1]), "utf8")).toBe("agent correction\n");
        expect(git(repo, "diff", "HEAD^", "HEAD", "--name-only")).toBe(guides[1]);
        expect(git(repo, "ls-tree", "--name-only", "HEAD^", "customer-guide.patch")).toBe("");
      },
      (repo) => writeFileSync(join(repo, guides[2]), "new dev prose\n"),
    );
  });

  it("fails a conflicting B edit before committing", () => {
    checkPublication(
      (repo) => writeFileSync(join(repo, guides[1]), "agent correction\n"),
      ({ repo, published, before }) => {
        expect(published?.status).not.toBe(0);
        expect(git(repo, "rev-parse", "HEAD")).toBe(before);
        expect(git(repo, "diff", "--name-only", "--diff-filter=U")).toBe(guides[1]);
      },
      (repo) => writeFileSync(join(repo, guides[1]), "conflicting dev prose\n"),
    );
  });

  it("does not commit when B already contains the correction", () => {
    const correction = (repo: string) => writeFileSync(join(repo, guides[1]), "agent correction\n");
    checkPublication(correction, ({ repo, published, before }) => {
      expect(published?.status, published?.stderr).toBe(0);
      expect(git(repo, "rev-parse", "HEAD")).toBe(before);
    }, correction);
  });

  it("does not publish an empty audit", () => {
    checkPublication(() => {}, ({ validated, published }) => {
      expect(validated.status).toBe(0);
      expect(published).toBeUndefined();
    });
  });

  it("fails an unchanged audit with a broken baseline without asking for an empty repair", () => {
    checkPublication(repo => {
      writeFileSync(join(repo, guides[1]), "POST /api/command\n");
      git(repo, "commit", "-am", "Existing duplicate endpoint");
    }, ({ repo, validated, published }) => {
      expect(validated.status).toBe(1);
      expect(validated.stderr).toContain("Documentation tests");
      expect(existsSync(join(repo, "customer-guide.patch"))).toBe(false);
      expect(existsSync(join(repo, ".docs-validation.txt"))).toBe(false);
      expect(published).toBeUndefined();
    });
  });

  it("rejects edits outside the allowed guide suite before artifact transfer", () => {
    checkPublication((repo) => writeFileSync(join(repo, "content/docs/integrations.mdx"), "forbidden\n"), ({ validated, published }) => {
      expect(validated.status).toBe(1);
      expect(validated.stdout).toContain("outside the guides, README.md, and the docs this change added");
      expect(published).toBeUndefined();
    });
  });

  // Outside the guides, only README.md and the docs this change added are writable,
  // so injected PR text cannot steer the agent into rewriting an existing runbook.
  it("accepts edits to a doc the change added and rejects edits to any other docs page", () => {
    // The trusted copy in RUNNER_TEMP (the fixture root), written before the model ran.
    const added = (repo: string) => writeFileSync(join(repo, "..", "new-docs.txt"), "docs/operations/new.md\n");
    checkPublication((repo) => {
      added(repo);
      mkdirSync(join(repo, "docs/operations"), { recursive: true });
      writeFileSync(join(repo, "docs/operations/new.md"), "integrated\n");
      writeFileSync(join(repo, "README.md"), "linked\n");
    }, ({ validated }) => expect(validated.status, validated.stdout).toBe(0));
    checkPublication((repo) => {
      added(repo);
      mkdirSync(join(repo, "docs/operations"), { recursive: true });
      writeFileSync(join(repo, "docs/operations/release-checklist.md"), "rewritten\n");
    }, ({ validated, published }) => {
      expect(validated.status).toBe(1);
      expect(validated.stdout).toContain("docs/operations/release-checklist.md");
      expect(published).toBeUndefined();
    });
  });

  it("ignores a docs list the model wrote into the working tree", () => {
    checkPublication((repo) => {
      writeFileSync(join(repo, ".docs-agent-new-docs.txt"), "docs/operations/release-checklist.md\n");
      mkdirSync(join(repo, "docs/operations"), { recursive: true });
      writeFileSync(join(repo, "docs/operations/release-checklist.md"), "rewritten\n");
    }, ({ validated, published }) => {
      expect(validated.status).toBe(1);
      expect(published).toBeUndefined();
    });
  });

  it("keeps findings from both an earlier area and a failed area without running validation", () => {
    const root = mkdtempSync(join(tmpdir(), "partial-guide-audit-"));
    try {
      const output = join(root, "output");
      const file = join(root, "doc-findings.jsonl");
      const earlier = '{"category":"missing","area":"staff","severity":"P2"}';
      const latest = '{"category":"link","area":"portal","severity":"P1"}';
      writeFileSync(file, earlier + "\n");
      writeFileSync(join(root, ".docs-agent-findings.jsonl"), latest);
      const result = spawnSync("bash", ["-e", "-c", collectFindings], {
        cwd: root, env: { ...env, RUNNER_TEMP: root, GITHUB_OUTPUT: output }, encoding: "utf8",
      });
      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(file, "utf8")).toBe(`${earlier}\n${latest}\n`);
      expect(readFileSync(output, "utf8")).toContain("findings=true");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("moves findings out of the patch and flags them for the report job", () => {
    checkPublication((repo) => {
      writeFileSync(join(repo, ".docs-agent-findings.jsonl"), '{"category":"missing","area":"staff","severity":"P2"}\n');
      writeFileSync(join(repo, guides[1]), "agent correction\n");
    }, ({ root, repo, validated, published }) => {
      expect(validated.status, validated.stderr).toBe(0);
      expect(readFileSync(join(root, "output"), "utf8")).toContain("findings=true");
      expect(existsSync(join(root, "doc-findings.jsonl"))).toBe(true);
      expect(git(repo, "diff", "HEAD^", "HEAD", "--name-only")).toBe(guides[1]);
      expect(published?.status, published?.stderr).toBe(0);
    });
  });

  it.each([
    "{process.env.X}",
    '<Card title={x} />',
    "<include>../../synthetic-outside.txt</include>",
    "---\ntitle: x\ndescription: |\n  ~~~\n---\n\n{process.env.X}",
  ])("rejects generated active content before producing a patch: %s", (mdx) => {
    checkPublication(
      (repo) => writeFileSync(join(repo, guides[1]), mdx),
      ({ root, repo, validated, published }) => {
        expect(validated.status, validated.stderr).toBe(0);
        expect(readFileSync(join(root, "output"), "utf8")).toContain("repair=true");
        expect(readFileSync(join(repo, ".docs-validation.txt"), "utf8")).toContain("MDX safety");
        expect(published).toBeUndefined();
        expect(existsSync(join(repo, "customer-guide.patch"))).toBe(false);
      },
    );
  });

  it("rejects an allowlisted guide symlink to outside content before patch creation", () => {
    checkPublication(
      repo => {
        const sentinel = join(repo, "..", "outside.mdx");
        writeFileSync(sentinel, "MGR_MDX_SYNTHETIC_OUTSIDE_CONTENT");
        rmSync(join(repo, guides[1]));
        symlinkSync(sentinel, join(repo, guides[1]));
      },
      ({ repo, validated, published }) => {
        expect(validated.status).not.toBe(0);
        expect(validated.stderr).toContain("Docs symlinks are not allowed");
        expect(published).toBeUndefined();
        expect(existsSync(join(repo, "customer-guide.patch"))).toBe(false);
      },
    );
  });

  it.each([
    ["safe prose", '<Card title="Orders"><Callout type="info">Read on.</Callout></Card>\n\n![Order summary](/docs/images/order-summary.png)', true],
    ["retired embed", '<Screen name="Orders" />', false],
    ["expression", "{process.env.X}", false],
    ["prop expression", "<Card title={x} />", false],
    ["include", "<include>../../synthetic-outside.txt</include>", false],
    ["frontmatter fence", "---\ntitle: x\ndescription: |\n  ~~~\n---\n\n{process.env.X}", false],
  ])("gates API publication patch creation for %s", (_name, mdx, accepted) => {
    const root = mkdtempSync(join(tmpdir(), "api-mdx-publication-"));
    try {
      mkdirSync(join(root, "content/docs/api"), { recursive: true });
      installMdxValidation(root);
      git(root, "init", "-b", "dev");
      git(root, "config", "user.name", "Fixture");
      git(root, "config", "user.email", "fixture@example.invalid");
      writeFileSync(join(root, "content/docs/api/orders.mdx"), "original\n");
      git(root, "add", ".");
      git(root, "-c", "core.hooksPath=/dev/null", "commit", "-m", "baseline");
      writeFileSync(join(root, "content/docs/api/orders.mdx"), mdx + "\n");
      const api = load(readFileSync(".github/workflows/http-api-agent.yml", "utf8"));
      const gate = api.jobs.maintain.steps.find(step => step.name === "Validate the maintained reference")!.run!;
      const output = join(root, ".git", "output");
      const result = spawnSync("bash", ["-e", "-o", "pipefail", "-c", gate], {
        cwd: root, env: { ...env, BASELINE: "HEAD", GITHUB_OUTPUT: output, RUNNER_TEMP: join(root, ".git") }, encoding: "utf8",
      });
      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(output, "utf8").includes("repair=true")).toBe(!accepted);
      expect(existsSync(join(root, "api-reference.patch"))).toBe(accepted);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // #864: GitHub transiently rejected the force push ("cannot lock ref"); one failure must not fail the run.
  it.each(["documentation/user-guide", "docs/http-api"])("%s retries a transient rejection without relaxing the lease", (branch) => {
    const root = mkdtempSync(join(tmpdir(), "docs-push-"));
    try {
      // Stub git and sleep: the first push fails, later pushes succeed.
      writeFileSync(join(root, "git"), `#!/bin/sh\necho "$*" >> "${root}/calls"\n[ "$(wc -l < "${root}/calls")" -gt 1 ]\n`, { mode: 0o755 });
      writeFileSync(join(root, "gh"), "#!/bin/sh\necho 33:abc:dev\n", { mode: 0o755 });
      writeFileSync(join(root, "sleep"), "#!/bin/sh\n", { mode: 0o755 });
      const result = spawnSync("bash", ["scripts/rolling-docs.sh", "push", branch], {
        env: { ...env, PATH: `${root}:${env.PATH}`, EXPECTED_PR: "33:abc", EXPECTED_SHA: "abc" }, encoding: "utf8",
      });
      expect(result.status, result.stderr).toBe(0);
      const push = `push --force-with-lease=refs/heads/${branch}:abc origin ${branch}`;
      expect(readFileSync(join(root, "calls"), "utf8").trim().split("\n")).toEqual([push, push]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
