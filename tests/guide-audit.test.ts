import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { auditEvidence, auditPlan } from "../scripts/guide-audit";
import { guideCoverage } from "../scripts/guide-coverage";

const guide = "content/docs/staff-guide.mdx";
const page = "app/(app)/orders/page.tsx";
const batch = {
  area: "sales" as const, last: false,
  routes: [{ route: "/orders", pages: [page], href: "/docs/staff-guide#orders" }],
};
const claim = { route: "/orders", task: "Private review: correct an order", verdict: "checked" };
const result = (routes = [claim]) => ({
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

  it("does not let a parent or parallel slot stand in for another page", () => {
    const parallel = { ...batch, routes: [{ ...batch.routes[0], pages: [page, "app/(app)/orders/@detail/page.tsx"] }] };
    expect(auditEvidence(parallel, [...source, ...instructions, result()]).complete).toBe(false);
  });
});
