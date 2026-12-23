import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { auditEvidence, auditPlan, auditTranscript } from "../scripts/guide-audit";
import { accuracyFindings } from "../scripts/guide-accuracy";
import { historyFindings } from "../scripts/guide-history";
import { guideCoverage } from "../scripts/guide-coverage";

const guide = "content/docs/staff-guide.mdx";
const page = "app/(app)/orders/page.tsx";
const batch = {
  area: "sales" as const, last: false,
  routes: [{ route: "/orders", pages: [page], href: "/docs/staff-guide#orders" }],
};
const claim = { route: "/orders", task: "Private review: correct an order", verdict: "checked", findings: [] };
const result = (routes: unknown[] = [claim]) => ({
  type: "result", subtype: "success", is_error: false, structured_output: { routes },
  permission_denials: [{ tool_input: "private denied arguments" }],
});

function read(file: string, content: string, denied = false, limit?: number) {
  const input = { file_path: resolve(file), limit };
  return [
    { type: "assistant", message: { content: [{ type: "tool_use", name: "Read", id: file, input }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: file, is_error: denied, content }] } },
  ];
}
const source = read(page, "1→export default Orders");
const instructions = read(guide, " 550→## Staff orders [#orders]\n 551→\n 552→Select the order to correct.");

describe("guide accuracy review", () => {
  const renderer = "components/mgr/views/settings.tsx";
  const quote = '<h2 id="settings-sales">Sales and fulfillment</h2>';
  const checklist = read(".docs-guide-review.json", "private changes");
  const changes = [{ id: 1, path: guide }, { id: 2, path: "content/docs/portal-guide.mdx" }];
  const row = { id: 1, verdict: "accurate", checks: [], counterexamples: [], testReview: [], rendering: [], evidence: [{ path: renderer, quote }], correction: "" };
  const permission = { kind: "permissions", scenario: "Warehouse instead of admin", observed: "No settings link", outcome: "consistent" };
  const other = { ...row, id: 2 };
  const reads = [...checklist, ...read(renderer, `97→${quote}`)];
  function check(reviews: unknown[], messages: Parameters<typeof auditTranscript>[0] = reads, is_error = false) {
    return accuracyFindings(changes, auditTranscript([...messages, { ...result(), is_error, structured_output: { reviews } }]), new Map());
  }

  it("allows only independently evidenced changes, including deletions", () => {
    const verified = check([other, row]);
    expect(verified.findings).toEqual([]);
    expect(verified.outstanding.size).toBe(0);
    expect(() => check([row])).toThrow(/missing/i);
    expect(() => check([row, row])).toThrow(/duplicate/i);
    expect(() => check([row, { ...other, id: 3 }])).toThrow(/unexpected/i);
    expect(() => check([row, other], reads, true)).toThrow(/unsuccessful/i);
    expect(() => check([row, other], read(renderer, quote))).toThrow(/checklist/i);
  });

  it("keeps incomplete verdicts outstanding even with matching evidence, without accepting tentative corrections", () => {
    const incomplete = { ...other, verdict: "incomplete", correction: "unverified advice" };
    const result = check([row, incomplete]);
    expect(result.findings).toEqual([]);
    expect([...result.outstanding.keys()]).toEqual([2]);
    expect(result.outstanding.get(2)?.missing).toEqual(["incomplete review"]);
    const partial = check([row, { ...incomplete, checks: ["behavior"], evidence: [] }]);
    expect(partial.outstanding.get(2)).toMatchObject({
      checks: ["behavior"], missing: expect.arrayContaining(["incomplete review", "missing behavior implementation"]),
    });
  });

  it("rejects a stale guide, a route without the cited rendering code and denied or invented evidence", () => {
    for (const path of ["lib/mgr/nav.ts", "tests/settings-view.test.ts"]) {
      expect(check([{ ...row, evidence: [{ path, quote }] }, other], [...reads, ...read(path, quote)]).outstanding.get(1)?.missing)
        .toEqual(["missing rendering component"]);
    }
    const search = [
      { type: "assistant", message: { content: [{ type: "tool_use", name: "Grep", id: "search" }] } },
      { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "search", content: `${renderer}:97:${quote}` }] } },
    ];
    for (const messages of [source, read(renderer, quote, true), search]) {
      expect(check([row, other], [...checklist, ...messages]).outstanding.get(1)?.missing).toEqual(["missing source read"]);
    }
    expect(check([row, other], [...checklist, ...read(renderer, "<h2>People and places</h2>")]).outstanding.get(1)?.missing)
      .toEqual(["quote mismatch"]);
    expect(check([{ ...row, evidence: [] }, other]).outstanding.get(1)?.missing).toContain("missing evidence");
    expect(() => check([{ ...row, verdict: "incorrect" }, other])).toThrow(/correction/i);
  });

  it("requires separate forward navigation and implementation evidence for an action", () => {
    const action = { ...row, checks: ["navigation", "behavior"], counterexamples: [permission] };
    const control = { path: renderer, quote: 'E.nav("Sale channels")' };
    const owner = { path: "lib/commands/catalog.ts", quote: 'roles: ["admin"]' };
    const messages = [...reads, ...read(renderer, control.quote), ...read(owner.path, owner.quote)];
    const duplicate = { ...row.evidence[0], path: `./${renderer}:97` };
    const onlyHeading = check([{ ...action, evidence: [...row.evidence, duplicate] }, other], messages);
    expect(onlyHeading.outstanding.get(1)?.missing).toEqual(["missing navigation origin or control", "missing behavior implementation"]);
    const evidence = [...row.evidence, control];
    for (const path of ["tests/catalog.test.ts", "docs/guide.md", "components/mgr/views/another.tsx"]) {
      const review = { ...action, evidence: [...evidence, { ...owner, path }] };
      expect(check([review, other], [...messages, ...read(path, owner.quote)]).outstanding.get(1)?.missing)
        .toEqual(["missing behavior implementation"]);
    }
    for (const path of [owner.path, "supabase/migrations/20260910120847_deploy_current_schema.sql"]) {
      const review = { ...action, evidence: [...evidence, { ...owner, path }] };
      expect(check([review, other], [...messages, ...read(path, owner.quote)]).outstanding.size).toBe(0);
    }
  });

  it("does not allow a retry to drop an earlier behavior check", () => {
    const retry = [{ ...changes[0], checks: ["behavior" as const] }];
    const transcript = auditTranscript([...reads, { ...result(), structured_output: { reviews: [row] } }]);
    expect(accuracyFindings(retry, transcript, new Map()).outstanding.get(1)?.missing)
      .toEqual(["missing behavior implementation", "missing counterexample"]);
  });

  it("withholds universal approvals but not corrections, qualified replacements or non-guide changes", () => {
    const rule = { path: "lib/format.ts", quote: "return parts.filter(Boolean).join(', ');" };
    const account = { ...changes[1], id: 1, checks: ["behavior" as const], risks: ["missing_data" as const] };
    const example = { kind: "missing_data", scenario: "No postal code", observed: "City and state", outcome: "consistent" };
    function verify(line: string, path = account.path, verdict = "accurate") {
      const reviews = [{ ...row, verdict, evidence: [...row.evidence, rule], counterexamples: [example], correction: "Qualify missing fields." }];
      const transcript = auditTranscript([...reads, ...read(rule.path, rule.quote), { ...result(), structured_output: { reviews } }]);
      return accuracyFindings([{ ...account, path, diff: ["@@ -1 +1 @@", "-Each address shows a city.", `+${line}`] }], transcript, new Map());
    }
    for (const word of ["Each", "EVERY", "All", "always", "never", "nobody", "everyone", "anyone", "no one"]) {
      const proposed = verify(`Address: **${word}** record.`);
      expect(proposed.reusable).toEqual([]);
      expect(proposed.outstanding.get(1)?.missing).toEqual(["independent universal review"]);
    }
    expect(verify("Show the city if present.").reusable).toEqual([1]);
    expect(verify("Reach the delivery team.").reusable).toEqual([1]);
    expect(verify("Each address shows a city.", "README.md").outstanding.size).toBe(0);
    expect(verify("Each address shows a city.", account.path, "incorrect").findings).toHaveLength(1);
  });

  it("withholds the entire universal citation retry if one exception is sensitive", () => {
    const claim = { ...changes[0], missing: ["independent universal review"] };
    const counterexamples = ["Operator without access", "Wrong password"].map(scenario => ({
      kind: "permissions", scenario, observed: "Control hidden", outcome: "consistent",
    }));
    const reviews = [{ ...row, counterexamples, evidence: [...row.evidence, { path: "lib/settings.ts", quote: "unmatched source" }] }];
    const transcript = auditTranscript([...reads, ...read("lib/settings.ts", "export const enabled = true;"), { ...result(), structured_output: { reviews } }]);
    const gap = accuracyFindings([claim], transcript, new Map(), true).outstanding.get(row.id);
    expect(gap?.missing).toContain("quote mismatch");
    expect(gap?.recite).toBeUndefined();
    expect(gap?.challenges).toBeUndefined();
  });

  it("requires a concrete counterexample for each risk and refuses an approval that contradicts the observed outcome", () => {
    const cases = [{ ...changes[0], checks: ["behavior" as const], risks: ["permissions" as const, "configuration" as const] }];
    const setup = { kind: "configuration", scenario: "Already connected, configuration absent", observed: "Admin still sees Map", outcome: "contradiction" };
    const owner = { path: "lib/mgr/pos-view.ts", quote: "if (!connected && !configured)" };
    const test = { path: "tests/pos-ui.test.ts", quote: "expect(toPosMenuSetup(input)).toEqual(mapped)" };
    const index = new Map([["lib/mgr/pos-view", new Set([test.path])]]);
    function verify(counterexamples: typeof setup[], verdict = "accurate", citation = test, denied = false) {
      const testReview = [{ path: test.path, relevance: "covers", reason: "Asserts the mapped menu for a connected account." }];
      const reviews = [{ ...row, verdict, counterexamples, testReview, evidence: [...row.evidence, owner, citation], correction: "Qualify by connection state." }];
      return accuracyFindings(cases, auditTranscript([...reads, ...read(owner.path, owner.quote),
        ...read(citation.path, citation.quote, denied), { ...result(), structured_output: { reviews } }]), index);
    }
    expect(verify([]).outstanding.get(1)?.missing).toContain("missing counterexample");
    expect(verify([permission, { ...setup, observed: " " }]).outstanding.get(1)?.missing).toContain("counterexample required: configuration");
    expect(verify([setup]).outstanding.get(1)?.missing).toContain("counterexample required: permissions");
    expect(verify([permission, setup]).outstanding.get(1)?.missing).toContain("counterexample contradicts verdict");
    expect(verify([permission, { ...setup, outcome: "inconclusive" }]).outstanding.get(1)?.missing).toContain("inconclusive counterexample");
    for (const citation of [{ ...test, path: "tests/unrelated.test.ts" }, { ...test, quote: "it('checks setup', () => {" }]) {
      expect(verify([permission, setup], "incorrect", citation).outstanding.get(1)?.missing).toContain("missing related test assertion");
    }
    expect(verify([permission, setup], "incorrect", test, true).outstanding.get(1)?.missing).toContain("missing source read");
    const corrected = verify([permission, setup], "incorrect");
    expect(corrected.tested).toBe(1);
    expect(corrected.findings).toMatchObject([{ correction: "Qualify by connection state." }]);
  });

  it("confines supplied evidence to the exact checklist read, change and source path", () => {
    const retry = [{ ...changes[0], readFirst: [{ path: renderer, lines: [{ ref: "C1-ui1", line: 97, text: quote }] }] }, changes[1]];
    const input = JSON.stringify(retry, null, 2);
    function verify(text: string, path = renderer, citation = quote) {
      return accuracyFindings(retry, auditTranscript([
        ...read(".docs-guide-review.json", text),
        { ...result(), structured_output: { reviews: [{ ...row, evidence: [{ path, quote: citation }] }, other] } },
      ]), new Map()).outstanding;
    }
    expect([...verify(input).keys()]).toEqual([2]);
    expect([...verify(input.slice(0, -20)).keys()]).toEqual([1, 2]);
    expect([...verify(`<system-reminder>${input}`).keys()]).toEqual([1, 2]);
    expect([...verify(input.replace("fulfillment", "places")).keys()]).toEqual([1, 2]);
    expect(verify(input, "components/mgr/other.tsx").has(1)).toBe(true);
    expect(verify(input, renderer, "People and places").has(1)).toBe(true);
  });

  it("resolves only delivered line IDs for this change, requiring substantial rendering evidence", () => {
    const retry = changes.map((change, i) => ({ ...change, readFirst: [{ path: renderer, lines: [
      { ref: `C${i + 1}-ui1`, line: 97, text: quote }, { ref: `C${i + 1}-ui2`, line: 98, text: "</div>" },
    ] }] }));
    const input = JSON.stringify(retry, null, 2);
    function reviewRefs(ref: string, content = input) {
      const reviews = [{ ...row, verdict: "incorrect", correction: "Use Sales and fulfillment", rendering: [{ ref }], evidence: [] },
        { ...other, evidence: [{ ref: "C2-ui1" }] }];
      return accuracyFindings(retry, auditTranscript([
        ...read(".docs-guide-review.json", content), { ...result(), structured_output: { reviews } },
      ]), new Map());
    }
    const verified = reviewRefs("C1-ui1");
    expect(verified.findings).toEqual([{ id: 1, path: guide, sources: [renderer], correction: "Use Sales and fulfillment" }]);
    expect(verified.selected).toBe(2);
    for (const ref of ["C2-ui1", "C1-ui2", "C1-rule1", "C1-test1", "97", "ui1"]) {
      expect(reviewRefs(ref).outstanding.has(1)).toBe(true);
    }
    expect(reviewRefs("C1-ui1", input.slice(0, -10)).outstanding.size).toBe(2);
  });

  it("retains supported corrections but never combines partial evidence across changes", () => {
    const correction = "Change the Settings heading.";
    const verified = { ...row, verdict: "incorrect", correction, evidence: [{ path: `${resolve(renderer)}:97`, quote }] };
    const wrong = { ...other, verdict: "incorrect", correction: "Unverified", evidence: [
      ...other.evidence, { path: "./lib/mgr/nav.ts", quote: "People and places" },
    ] };
    const result = check([verified, wrong]);
    expect(result.findings).toEqual([{ path: guide, id: 1, sources: [renderer], correction }]);
    expect([...result.outstanding.keys()]).toEqual([2]);
    expect(result.outstanding.get(2)?.missing).toEqual(["missing source read"]);
    for (const path of ["./.docs-guide-review.json", `./${guide}`, "../outside.ts"]) {
      const evidence = [...row.evidence, { path, quote }];
      expect(check([{ ...row, evidence }, other], [...reads, ...read(path, quote)]).outstanding.get(1)?.missing)
        .toContain("invalid source path");
    }
  });
});

describe("historical guide comparisons", () => {
  const finding = { category: "missing", area: "portal", severity: "P2", detail: "Describe refused deliveries" };
  const row = { commit: "first", source: page, document: guide, task: "Refusal", verdict: "reported", finding };
  const checked = { ...row, commit: "second", verdict: "checked", finding: null };
  const checklist = read(".docs-agent-history.json", "private history");
  function verify(reviews: unknown[], reads = [...checklist, ...instructions, ...source], is_error = false) {
    const messages = [...reads, { ...result(), is_error, structured_output: { reviews } }];
    return historyFindings([{ commit: "first", anchors: [page] }, { commit: "second", anchors: [guide] }], auditTranscript(messages));
  }

  it("matches citations to successful workspace reads without accepting foreign or unread paths", () => {
    const cited = { ...row, source: `${resolve(page)}:8-12`, document: `./${guide}#orders` };
    expect(verify([cited, checked]).outstanding.size).toBe(0);
    const foreign = { ...cited, source: `../other/${page}`, document: "content/docs/portal-guide.mdx:42" };
    expect(verify([foreign, checked]).outstanding.get("first")).toEqual(["invalid source citation", "document read", "changed path"]);
    const denied = verify([cited, checked], [...checklist, ...instructions, ...read(page, "denied", true)]);
    expect(denied.outstanding.get("first")).toEqual(["source read"]);
    expect(denied.findings).toEqual([]);
  });

  it("passes only a supported finding to triage and never copies historical prose into it", () => {
    expect(verify([checked, row])).toEqual({ findings: [finding], outstanding: new Map() });
  });

  it("rejects duplicate, foreign or malformed comparisons, model failures and missing checklists", () => {
    expect(() => verify([row, row])).toThrow(/duplicate/);
    expect(() => verify([row, { ...checked, commit: "foreign" }])).toThrow(/unexpected commit/);
    expect(() => verify([checked, { ...row, finding: { ...finding, area: "private" } }])).toThrow(/invalid structured/);
    expect(() => verify([row, checked], undefined, true)).toThrow(/unsuccessful model/);
    expect(() => verify([row, checked], [...source, ...instructions])).toThrow(/checklist/);
  });

  it("identifies overlapping gaps without exporting unverified findings", () => {
    expect(verify([row]).outstanding.get("second")).toEqual(["missing review"]);
    expect(verify([row, { ...checked, verdict: "incomplete" }]).outstanding.get("second")).toEqual(["incomplete task"]);
    expect(verify([{ ...row, finding: null }, checked]).outstanding.get("first")).toEqual(["finding mismatch"]);
    const denied = verify([row, checked], [...checklist, ...read(page, "denied", true)]);
    expect(denied.findings).toEqual([]);
    expect(denied.outstanding.get("first")).toEqual(["source read", "document read"]);
    const unrelated = "lib/other.ts";
    const outside = verify([{ ...row, source: unrelated }, checked],
      [...checklist, ...instructions, ...source, ...read(unrelated, "unrelated")]);
    expect(outside.outstanding.get("first")).toEqual(["changed path"]);
    expect(outside.findings).toEqual([]);
  });

  it.each([true, false])("requires fresh evidence for only the unfinished comparison: complete=%s", complete => {
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), "history-retry-")));
    const file = join(cwd, ".docs-agent-history.json");
    const output = join(cwd, "output");
    const summary = join(cwd, "summary");
    const execution = join(cwd, "execution");
    const script = resolve("scripts/guide-history.ts");
    const run = (action: string, reviews: unknown[], withGuide: boolean) => {
      writeFileSync(execution, JSON.stringify([
        ...read(file, "private checklist"), ...read(join(cwd, page), "private source"),
        ...(withGuide ? read(join(cwd, guide), "private instructions") : []),
        { ...result(), structured_output: { reviews } },
      ]));
      return spawnSync("bun", [script, action], { cwd, encoding: "utf8", env: { ...process.env,
        RUNNER_TEMP: cwd, EXECUTION_FILE: execution, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary } });
    };
    try {
      const state = [{ commit: "first", anchors: [page] }, { commit: "second", anchors: [guide] }];
      writeFileSync(join(cwd, "history-commits.json"), JSON.stringify(state));
      writeFileSync(file, JSON.stringify(state));
      const first = run("verify", [row, { ...checked, document: "content/docs/unread.mdx" }], true);
      expect(first.status, first.stderr).toBe(0);
      expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([{ ...state[1], missing: ["document read", "changed path"] }]);
      expect(first.stdout).toContain("second: document read, changed path");
      const last = run("retry", [checked], complete);
      expect(last.status, last.stderr).toBe(complete ? 0 : 1);
      if (!complete) expect(last.stderr).toContain("incomplete after retry");
      expect(readFileSync(output, "utf8").trim()).toBe("retry=true");
      expect(JSON.parse(readFileSync(join(cwd, "doc-findings.jsonl"), "utf8"))).toEqual(finding);
      expect(first.stdout + last.stdout + readFileSync(summary, "utf8")).not.toMatch(/private|\.mdx|\.tsx|Refusal/i);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe("full guide audit", () => {
  it("emits a schema that a Draft 7 validator can use before starting the writer", () => {
    const cwd = mkdtempSync(join(tmpdir(), "guide-schema-"));
    try {
      for (const shell of ["(app)", "(portal)"]) mkdirSync(join(cwd, "app", shell), { recursive: true });
      const output = join(cwd, "output");
      execFileSync("bun", [resolve("scripts/guide-audit.ts"), "start"], {
        cwd, env: { ...process.env, RUNNER_TEMP: cwd, GITHUB_OUTPUT: output },
      });
      const schema = readFileSync(output, "utf8").match(/^args=--json-schema '([^']+)'$/m)![1];
      // Resolve ESLint's Draft 7 validator regardless of Bun's hoisting layout.
      const Ajv = createRequire(import.meta.resolve("eslint"))("ajv");
      const validate = new Ajv().compile(JSON.parse(schema));
      expect(validate({ routes: [claim] })).toBe(true);
      expect(validate({ routes: [{ route: claim.route }] })).toBe(false);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("keeps the sales review separate from picking, delivery and billing", () => {
    const [sales, fulfillment] = auditPlan();
    expect(sales.area).toBe("sales");
    expect(fulfillment.area).toBe("fulfillment");
    const families = (routes: typeof sales.routes) => new Set(routes.map(({ route }) => route.split("/")[1]));
    expect(families(sales.routes)).toEqual(new Set(["orders", "customers", "pricing"]));
    expect(families(fulfillment.routes)).toEqual(new Set(["pick", "routes", "work", "invoices"]));
  });

  it("assigns every dashboard route once, with a readable page and the matching guide section", () => {
    const plan = auditPlan();
    expect(plan.flatMap(batch => batch.routes.map(row => row.route)).sort()).toEqual(guideCoverage().map(row => row.route));
    for (const area of plan) {
      const file = area.area === "portal" ? "content/docs/portal-guide.mdx" : guide;
      const reads = area.routes.flatMap(row => row.pages.flatMap(path => read(path, readFileSync(path, "utf8"))));
      const reviews = area.routes.map(({ route }) => ({ ...claim, route }));
      const evidence = auditEvidence(area, [...reads, ...read(file, readFileSync(file, "utf8")), result(reviews)]);
      expect(evidence.complete, JSON.stringify(evidence)).toBe(true);
    }
  });

  it("counts successful reads but never exports model text, paths or denial details", () => {
    const evidence = auditEvidence(batch, [...source, ...instructions, result()]);
    expect(evidence).toMatchObject({ complete: true, covered: 1, tools: { Read: 2 }, denials: 1 });
    expect(JSON.stringify(evidence)).not.toMatch(/private|order|\.mdx|\.tsx/i);
  });

  it.each([
    ["claim without reads", [result()]],
    ["unmatched read request", [source[0], ...instructions, result()]],
    ["denied source", [...read(page, "access denied", true), ...instructions, result()]],
    ["partial page", [...read(page, "only imports", false, 1), ...instructions, result()]],
    ["guide heading alone", [...source, ...read(guide, "## Orders [#orders]\n<system-reminder>hidden</system-reminder>"), result()]],
    ["wrong section", [...source, ...read(guide, "## Invoices [#invoices]\nPay here"), result()]],
    ["wrong guide", [...source, ...read("content/docs/portal-guide.mdx", "## Orders [#orders]\nOrders"), result()]],
    ["duplicate claims", [...source, ...instructions, result([claim, claim])]],
    ["missing route", [...source, ...instructions, result([])]],
    ["unresolved task", [...source, ...instructions, result([{ ...claim, verdict: "incomplete" }])]],
    ["unrecorded gap", [...source, ...instructions, result([{ ...claim, verdict: "reported" }])]],
    ["fabricated edit", [...source, ...instructions, result([{ ...claim, verdict: "corrected" }])]],
    ["failed model", [...source, ...instructions, { ...result(), is_error: true }]],
    ["missing result", [...source, ...instructions]],
  ] as const)("rejects %s", (_, messages) => {
    expect(auditEvidence(batch, [...messages]).complete).toBe(false);
  });

  it("counts evidence gaps independently, including repeated reads and incomplete verdicts", () => {
    const routes = [
      ...batch.routes,
      { route: "/pick", pages: ["app/(app)/pick/page.tsx"], href: "/docs/staff-guide#pick-sheet" },
    ];
    const evidence = auditEvidence({ ...batch, routes }, [
      ...read(".docs-agent-routes.json", "private checklist"), ...source, ...source, ...instructions,
      ...read(routes[1].pages[0], "partial", false, 2), ...read(guide, "denied", true),
      result([claim, { ...claim, route: "/pick", verdict: "incomplete" }]),
    ]);
    expect(evidence).toMatchObject({
      complete: false, covered: 1, expected: 2, missing: { source: 1, guide: 1, assessment: 1 },
      reads: { checklist: 1, fullPage: 2, partialPage: 1, guide: 1, failed: 1 },
      assessments: { status: "valid", rows: 2, incomplete: 1 },
    });
  });

  it.each([
    ["source", [...instructions, result()], { source: 1, guide: 0, assessment: 0 }],
    ["guide", [...source, result()], { source: 0, guide: 1, assessment: 0 }],
    ["assessment", [...source, ...instructions, result([])], { source: 0, guide: 0, assessment: 1 }],
  ] as const)("isolates a missing %s without blaming other evidence", (_, messages, missing) => {
    expect(auditEvidence(batch, [...messages]).missing).toEqual(missing);
  });

  it("distinguishes absent, malformed and surplus assessments from missing reads", () => {
    expect(auditEvidence(batch, [...source, ...instructions]).assessments.status).toBe("absent");
    expect(auditEvidence(batch, [{ ...result(), structured_output: { routes: "private" } }]).assessments.status).toBe("invalid");
    const extra = result([claim, claim, { ...claim, route: "/unrelated" }]);
    expect(auditEvidence(batch, [...source, ...instructions, extra])).toMatchObject({
      complete: false, covered: 1, assessments: { duplicates: 1, unexpected: 1 },
    });
  });

  it("emits only safe diagnostics to both log and summary before rejecting the batch", () => {
    const cwd = mkdtempSync(join(tmpdir(), "audit-evidence-"));
    try {
      const execution = join(cwd, "execution.json");
      const summary = join(cwd, "summary");
      writeFileSync(join(cwd, "guide-batches.json"), JSON.stringify([batch]));
      writeFileSync(execution, JSON.stringify([...read(page, "private source"), result()]));
      const verify = () => spawnSync("bun", [resolve("scripts/guide-audit.ts"), "sales"], {
        env: { ...process.env, RUNNER_TEMP: cwd, GITHUB_STEP_SUMMARY: summary, EXECUTION_FILE: execution },
        encoding: "utf8",
      });
      const run = verify();
      expect(run.status).toBe(1);
      expect(run.stdout).toContain('"missing":{"source":0,"guide":1,"assessment":0}');
      const report = readFileSync(summary, "utf8");
      expect(report).toContain("source 0, guide 1, assessment 0");
      expect(run.stdout + run.stderr + report).not.toMatch(/private|orders|page\.tsx|staff-guide\.mdx/i);

      writeFileSync(execution, JSON.stringify([...source, ...instructions, { ...result(), is_error: true }]));
      const failed = verify();
      expect(failed.status).toBe(1);
      expect(failed.stderr).toContain("no successful model result");
      expect(readFileSync(summary, "utf8")).toContain("1/1 routes · Model: failed or incomplete");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it.each(["completed", "incomplete", "missing guide", "wrong route", "model error", "partial retry"])("rechecks only unfinished routes once: %s", outcome => {
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), "guide-retry-")));
    const execution = join(cwd, "execution.json");
    const output = join(cwd, "output");
    const state = join(cwd, "guide-batches.json");
    const next = { area: "stock", last: false, routes: [{ route: "/inventory", pages: ["app/(app)/inventory/page.tsx"] }] };
    const invoices = { route: "/invoices", pages: ["app/(app)/invoices/page.tsx"], href: "/docs/staff-guide#invoices" };
    const first = { category: "missing", area: "staff", severity: "P1", detail: "private invoice task" };
    const second = { ...first, detail: "private picking task" };
    const invoiceClaim = { ...claim, route: invoices.route, verdict: "reported", findings: [first] };
    const pick = { route: "/pick", pages: ["app/(app)/pick/page.tsx"], href: "/docs/staff-guide#pick-sheet" };
    const pickClaim = { ...claim, route: pick.route };
    const run = (args: string[], messages: unknown[]) => {
      writeFileSync(execution, JSON.stringify(messages));
      return spawnSync("bun", [resolve("scripts/guide-audit.ts"), "fulfillment", ...args], {
        cwd, encoding: "utf8", env: { ...process.env, RUNNER_TEMP: cwd, EXECUTION_FILE: execution,
          GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: join(cwd, "summary") },
      });
    };
    const pickSource = read(join(cwd, pick.pages[0]), "pick source");
    const pickGuide = read(join(cwd, guide), "## Pick [#pick-sheet]\nPick the order.");
    const findings = join(cwd, "doc-findings.jsonl");
    try {
      const unfinished = outcome === "partial retry" ? [pick, ...batch.routes] : [pick];
      writeFileSync(state, JSON.stringify([{ area: "fulfillment", last: false, routes: [invoices, ...unfinished] }, next]));
      const initial = run(["--allow-retry"], [
        ...read(join(cwd, invoices.pages[0]), "invoices source"), ...read(join(cwd, guide), "## Invoices [#invoices]\nOpen an invoice."),
        ...pickSource, ...pickGuide, result([invoiceClaim, { ...pickClaim, verdict: "incomplete" }]),
      ]);
      expect(initial.status, initial.stderr).toBe(0);
      expect(readFileSync(output, "utf8")).toContain("retry=true");
      const retry = JSON.parse(readFileSync(join(cwd, ".docs-agent-routes.json"), "utf8"));
      expect(retry).toMatchObject({ retry: true, routes: unfinished });
      expect(retry.routes).toHaveLength(unfinished.length);
      expect(JSON.parse(readFileSync(findings, "utf8"))).toEqual(first);
      expect(initial.stdout + readFileSync(join(cwd, "summary"), "utf8")).not.toContain(first.detail);
      const row = outcome === "wrong route" ? invoiceClaim : pickClaim;
      const final = run(["--retry"], [...pickSource, ...(outcome === "missing guide" ? [] : pickGuide),
        { ...result([{ ...row, verdict: outcome === "incomplete" ? "incomplete" : "reported", findings: [second] }]), is_error: outcome === "model error" },
      ]);
      if (outcome === "completed") {
        expect(final.status, final.stderr).toBe(0);
        expect(JSON.parse(readFileSync(state, "utf8"))).toEqual([next]);
      } else {
        expect(final.status).toBe(1);
        expect(JSON.parse(readFileSync(state, "utf8"))[0].area).toBe("fulfillment");
        expect(readFileSync(output, "utf8").match(/retry=true/g)).toHaveLength(1);
      }
      const pickVerified = ["completed", "partial retry", "model error"].includes(outcome);
      expect(readFileSync(findings, "utf8").trim().split("\n").map(line => JSON.parse(line)))
        .toEqual(pickVerified ? [first, second] : [first]);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("does not let a parent or parallel slot stand in for another page", () => {
    const parallel = { ...batch, routes: [{ ...batch.routes[0], pages: [page, "app/(app)/orders/@detail/page.tsx"] }] };
    expect(auditEvidence(parallel, [...source, ...instructions, result()]).complete).toBe(false);
  });
});
