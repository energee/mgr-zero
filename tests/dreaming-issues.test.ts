import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { feedback, publish } from "../scripts/dreaming/issues.mjs";

const head = "a".repeat(40);
const repo = "example/project";
const marker = (id: string) => `<!-- dreaming:finding:${id} -->`;
function finding(id = "b".repeat(64), severity = "P2") {
  return {
    id, severity, rule: "tenant-boundary", concept: "order-access", confidence: "C3", sensitive: false,
    paths: ["src/orders.ts"], title: "Orders disclose another tenant's data",
    impact: "A buyer can read another account.", expected: "Only authorized orders are returned.",
    evidence: [{ path: "src/orders.ts", line: 12 }], fix: "Apply the tenant predicate.",
    risk: "Review staff access.", acceptance: "A cross-tenant read is denied.",
  };
}
type Issue = { number: number; title?: string; body?: string; state?: string; labels?: { name: string }[]; author?: { login: string } };
const bot = { login: "app/github-actions" };
const confirmed = [{ name: "dreaming: confirmed" }];
type Gh = Mock<(...args: string[]) => string>;
function client(options: { issues?: Issue[]; heads?: string[]; create?: () => string; searchIssues?: Issue[]; labels?: string[] } = {}): Gh {
  const issues = [...(options.issues ?? [])];
  const heads = [...(options.heads ?? [head])];
  const gh = vi.fn((...args: string[]) => {
    if (args[0] === "repo") return "main\n";
    if (args[0] === "api") return heads.length > 1 ? heads.shift()! : heads[0];
    if (args[0] === "label" && args[1] === "list") return JSON.stringify((options.labels ?? ["severity: high", "severity: medium", "severity: low"]).map(name => ({ name })));
    if (args[0] === "label" && args[1] === "create") return "";
    if (args[0] === "issue" && args[1] === "list") {
      const rows = args.includes("--search") ? (options.searchIssues ?? issues) : issues;
      return JSON.stringify(rows.map(row => ({ labels: [], ...row })));
    }
    if (args[0] === "issue" && args[1] === "view") return JSON.stringify(issues.find(issue => String(issue.number) === args[2]));
    if (args[0] === "issue" && args[1] === "create") {
      if (options.create) return options.create();
      const number = issues.length + 100;
      issues.push({ number, title: args[args.indexOf("--title") + 1], body: args[args.indexOf("--body") + 1] });
      return `https://github.com/${repo}/issues/${number}\n`;
    }
    throw new Error(`Unexpected gh call: ${args.slice(0, 2).join(" ")}`);
  });
  return gh;
}
function writes(gh: Gh) {
  return gh.mock.calls.filter(args => args[0] === "issue" && ["create", "edit", "reopen"].includes(args[1]));
}
function run(gh: Gh, findings = [finding()], records: { id: string; issue: number }[] = [], limit = 2) {
  return publish({ findings, records, head, repo, limit, gh });
}
afterEach(() => vi.unstubAllEnvs());

describe("dreaming issue publishing", () => {
  it("finds an issue filed by behavior after the operation's source changes", () => {
    const gh = client();
    const row = { ...finding(), behaviorId: finding().id, conceptId: "a".repeat(64) };
    run(gh, [row]);
    const create = writes(gh)[0];
    const body = create[create.indexOf("--body") + 1];
    const later = client({ issues: [{ number: 27, body, author: bot }] });
    expect(run(later, [finding(row.conceptId)])).toEqual({ [row.conceptId]: 27 });
    expect(writes(later)).toEqual([]);
  });

  it("searches closed and open issues by marker and keywords before creating a severity-labelled issue", () => {
    const gh = client();
    expect(run(gh)).toEqual({ [finding().id]: 100 });
    const searches = gh.mock.calls.filter(args => args.includes("--search"));
    expect(searches.length).toBeGreaterThanOrEqual(2);
    expect(searches.every(args => args[args.indexOf("--state") + 1] === "all")).toBe(true);
    expect(searches.some(args => args.includes(finding().id))).toBe(true);
    expect(searches.some(args => args.some(arg => arg.includes("order access")))).toBe(true);
    const create = writes(gh)[0];
    expect(create).toContain("severity: medium");
    expect(create[create.indexOf("--body") + 1]).toContain(marker(finding().id));
  });

  it.each(["OPEN", "CLOSED"])("matches a %s human issue without changing it", state => {
    const gh = client({ issues: [{ number: 7, title: finding().title, state, labels: confirmed }] });
    expect(run(gh)).toEqual({ [finding().id]: 7 });
    expect(writes(gh)).toEqual([]);
  });

  it("prefers a stable marker even after the title changes", () => {
    const gh = client({ issues: [{ number: 9, title: "Rewritten title", body: marker(finding().id), state: "CLOSED", author: bot }] });
    expect(run(gh)).toEqual({ [finding().id]: 9 });
    expect(writes(gh)).toEqual([]);
  });

  it("recognizes a bot marker from before source fingerprints without creating a second issue", () => {
    const prior = "9".repeat(64);
    const gh = client({ issues: [{ number: 18, title: "Changed title", body: marker(prior), author: bot }] });
    const candidate = { ...finding(), conceptId: prior };
    expect(run(gh, [candidate])).toEqual({ [candidate.id]: 18 });
    expect(writes(gh)).toEqual([]);
  });

  it("reuses an old rule-specific copy marker after duplicate reclassification", () => {
    const prior = "4".repeat(64);
    const gh = client({ issues: [{ number: 37, title: "Previous rule", body: marker(prior), author: bot }] });
    const candidate = { ...finding(), rule: "DUP-005", sourceIds: ["3".repeat(64), prior] };
    expect(run(gh, [candidate])).toEqual({ [candidate.id]: 37 });
    expect(writes(gh)).toEqual([]);
  });

  it("reuses a historical two-site marker after a third copy is found", () => {
    const pair = "7".repeat(64);
    const gh = client({ issues: [{ number: 27, title: "Old report", body: marker(pair), author: bot }] });
    const candidate = { ...finding(), pairIds: [pair] };
    expect(run(gh, [candidate])).toEqual({ [candidate.id]: 27 });
    expect(writes(gh)).toEqual([]);
  });

  it("recognizes a filed trio after another copy makes the pair distinct again", () => {
    const pair = "7".repeat(64);
    const create = client();
    const trio = { ...finding(), pairIds: ["8".repeat(64), "9".repeat(64), pair] };
    run(create, [trio]);
    const args = writes(create)[0];
    const body = args[args.indexOf("--body") + 1];
    const gh = client({ issues: [{ number: 27, title: "Old report", body, author: bot }] });
    expect(run(gh, [{ ...finding(), id: pair }])).toEqual({ [pair]: 27 });
    expect(writes(gh)).toEqual([]);
  });

  it("matches a differently titled human issue about the same concept", () => {
    const gh = client({ issues: [{ number: 15, title: "Order access leaks tenant data", state: "OPEN", labels: confirmed }] });
    expect(run(gh)).toEqual({ [finding().id]: 15 });
    expect(writes(gh)).toEqual([]);
  });

  it("uses ledger links without reopening or replacing closed issues", () => {
    const gh = client();
    expect(run(gh, [finding()], [{ id: finding().id, issue: 32 }])).toEqual({ [finding().id]: 32 });
    expect(writes(gh)).toEqual([]);
  });

  it("finds a just-created issue even when search indexing lags", () => {
    const gh = client({ searchIssues: [], issues: [{ number: 18, title: "Changed title", body: marker(finding().id), author: bot }] });
    expect(run(gh)).toEqual({ [finding().id]: 18 });
    expect(writes(gh)).toEqual([]);
  });

  it("caps combined P2/P3 creation, not high-severity issues or existing matches", () => {
    const a = finding("1".repeat(64), "P2");
    const b = { ...finding("2".repeat(64), "P3"), title: "A different issue", concept: "other-access" };
    const c = { ...finding("3".repeat(64), "P1"), title: "Critical issue", concept: "critical-access" };
    const gh = client();
    expect(run(gh, [a, b, c, a], [], 1)).toEqual({ [a.id]: 100, [c.id]: 101 });
    expect(writes(gh)).toHaveLength(2);
  });

  it("does not mistake an unrelated keyword search result for a duplicate", () => {
    const gh = client({ issues: [{ number: 7, title: "Unrelated maintenance", body: "No corresponding finding." }] });
    expect(run(gh)).toEqual({ [finding().id]: 101 });
    expect(writes(gh)).toHaveLength(1);
  });

  it("ignores unendorsed copies of the finding marker and title even after self-closure", () => {
    const gh = client({ issues: [
      { number: 9, title: finding().title, body: marker(finding().id), state: "CLOSED", author: { login: "contributor" } },
      { number: 10, title: finding().title, state: "OPEN" },
    ] });
    expect(run(gh)).toEqual({ [finding().id]: 102 });
    expect(writes(gh)).toHaveLength(1);
  });

  it("does not link a new defect to the dashboard, another fingerprint, or a broad topic", () => {
    const f = { ...finding(), rule: "CON-002", concept: "price", title: "Discounts round the wrong amount" };
    const gh = client({ issues: [
      { number: 1, title: "Dreaming — Repository Health", body: "<!-- dreaming:health:begin -->\nP2 CON-002 · price", labels: confirmed, author: bot },
      { number: 2, title: f.title, body: marker("a".repeat(64)), labels: confirmed, author: bot },
      { number: 3, title: "Add price groups", labels: confirmed },
    ] });
    expect(run(gh, [f])).toEqual({ [f.id]: 103 });
    expect(writes(gh)).toHaveLength(1);
  });

  it("keeps keyword searches within GitHub's query length limit", () => {
    const gh = client();
    run(gh, [{ ...finding(), title: "rounding ".repeat(100) }]);
    for (const args of gh.mock.calls.filter(args => args.includes("--search"))) {
      expect(args[args.indexOf("--search") + 1].length).toBeLessThan(256);
    }
  });

  it("refuses publication when search results reach GitHub's truncation boundary", () => {
    const issues = Array.from({ length: 1000 }, (_, index) => ({ number: index + 1, title: "Unrelated" }));
    const gh = client({ searchIssues: issues });
    expect(() => run(gh)).toThrow(/incomplete/);
    expect(writes(gh)).toEqual([]);
  });

  it("does not repeat publication after an uncertain create failure", () => {
    const gh = client({ create: () => { throw new Error("connection lost"); } });
    expect(() => run(gh)).toThrow("connection lost");
    expect(writes(gh)).toHaveLength(1);
  });

  it("rejects a moved audit head before any write", () => {
    const gh = client({ heads: [head, "c".repeat(40)] });
    expect(() => run(gh)).toThrow(/moved/);
    expect(writes(gh)).toEqual([]);
  });

  it("checks the workflow branch when GITHUB_REF_NAME is set", () => {
    vi.stubEnv("GITHUB_REF_NAME", "release/next");
    const gh = client();
    run(gh);
    expect(gh.mock.calls.some(args => args.includes(`repos/${repo}/commits/release%2Fnext`))).toBe(true);
  });

  it("escapes markup and notifications without running finding instructions", () => {
    const gh = client();
    const f = { ...finding(), title: "Danger @team <img src=x>", fix: "$(touch /tmp/no) [execute](https://bad.test) @org/team" };
    run(gh, [f]);
    const create = writes(gh)[0];
    const body = create[create.indexOf("--body") + 1];
    expect(body).not.toContain("@org");
    expect(body).not.toContain("[execute](https://bad.test)");
    expect(create[create.indexOf("--title") + 1]).not.toContain("<img");
    expect(gh.mock.calls.every(args => ["repo", "api", "issue", "label"].includes(args[0]))).toBe(true);
  });

  it("does not publish P0, P4 or sensitive findings", () => {
    const gh = client();
    expect(run(gh, [finding("0".repeat(64), "P0"), finding("4".repeat(64), "P4"), { ...finding(), sensitive: true }])).toEqual({});
    expect(writes(gh)).toEqual([]);
  });

  it("creates a missing severity label before creating an issue", () => {
    const gh = client({ labels: [] });
    run(gh);
    expect(gh.mock.calls.some(args => args[0] === "label" && args[1] === "create" && args[2] === "severity: medium")).toBe(true);
    expect(writes(gh)).toHaveLength(1);
  });

  it("redacts credentials from published prose and search queries", () => {
    const gh = client();
    const token = `ghp_${"x".repeat(30)}`;
    run(gh, [{ ...finding(), title: `Exposed ${token}`, impact: `password=hunter2 and ${token}` }]);
    expect(gh.mock.calls.flat().join("\\n")).not.toContain(token);
    expect(gh.mock.calls.flat().join("\\n")).not.toContain("hunter2");
  });
});

describe("dreaming explicit issue feedback", () => {
  it.each([
    ["confirmed", "confirmed"], ["false positive", "false-positive"], ["duplicate", "duplicate"],
    ["intentional", "intentional"], ["deferred", "deferred"], ["resolved", "resolved"], ["regressed", "regressed"],
  ])("reads dreaming: %s as %s", (label, status) => {
    const gh = client({ issues: [{ number: 7, state: "OPEN", labels: [{ name: `dreaming: ${label}` }] }] });
    expect(feedback({ repo, records: [{ id: finding().id, issue: 7 }], gh })).toEqual({ [finding().id]: status });
  });

  it("treats closure as closed, not verified, and ignores unlabelled open issues", () => {
    const gh = client({ issues: [{ number: 7, state: "CLOSED", labels: [] }, { number: 8, state: "OPEN", labels: [] }] });
    expect(feedback({ repo, records: [{ id: "a", issue: 7 }, { id: "b", issue: 8 }, { id: "c" }], gh })).toEqual({ a: "closed" });
    expect(writes(gh)).toEqual([]);
  });

  it("restores a reopened issue to the outstanding list without overwriting explicit decisions", () => {
    const gh = client({ issues: [{ number: 7, state: "OPEN", labels: [] }, { number: 8, state: "OPEN", labels: [] }] });
    const records = [{ id: "a", issue: 7, status: "closed" }, { id: "b", issue: 8, status: "intentional" }];
    expect(feedback({ repo, records, gh })).toEqual({ a: "reported" });
  });

  it("retains verified fixes across closed snapshots but rechecks reopened issues", () => {
    const gh = client({ issues: [{ number: 7, state: "CLOSED" }, { number: 8, state: "OPEN" }] });
    const records = [7, 8].map(issue => ({ issue, id: `f${issue}`, status: "resolved", resolution: { prs: [9] } }));
    expect(feedback({ repo, records, gh })).toEqual({ f8: "reported" });
  });

  it("keeps recurrence evidence despite stale labels and reports closure separately from confirmation", () => {
    const gh = client({ issues: [
      { number: 7, state: "CLOSED", labels: confirmed },
      { number: 8, state: "CLOSED", labels: [{ name: "dreaming: resolved" }] },
      { number: 9, state: "CLOSED" },
    ] });
    const closed = new Set<number>();
    const records = [{ issue: 7, id: "fix" }, { issue: 8, id: "a", status: "regressed" }, { issue: 9, id: "b", status: "regressed" }];
    expect(feedback({ repo, records, gh, closed })).toEqual({ fix: "confirmed" });
    expect(closed).toEqual(new Set([7, 8, 9]));
  });

  it("fetches feedback in one list call for multiple linked issues", () => {
    const gh = client({ issues: [
      { number: 7, state: "OPEN", labels: [{ name: "dreaming: confirmed" }] },
      { number: 8, state: "CLOSED", labels: [] },
    ] });
    expect(feedback({ repo, records: [{ id: "a", issue: 7 }, { id: "b", issue: 8 }], gh })).toEqual({ a: "confirmed", b: "closed" });
    expect(gh.mock.calls).toHaveLength(1);
  });

  it("does not guess when contradictory feedback labels remain", () => {
    const gh = client({ issues: [{ number: 7, state: "CLOSED", labels: [{ name: "dreaming: resolved" }, { name: "dreaming: regressed" }] }] });
    expect(() => feedback({ repo, records: [{ id: "a", issue: 7 }], gh })).toThrow(/Conflicting/);
  });
});
