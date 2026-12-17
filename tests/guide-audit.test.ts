import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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

  it("does not let a parent or parallel slot stand in for another page", () => {
    const parallel = { ...batch, routes: [{ ...batch.routes[0], pages: [page, "app/(app)/orders/@detail/page.tsx"] }] };
    expect(auditEvidence(parallel, [...source, ...instructions, result()]).complete).toBe(false);
  });
});
