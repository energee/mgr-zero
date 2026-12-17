// Model findings reach GitHub only through a deterministic enum-only publisher.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const script = resolve("scripts/file-doc-findings.sh");
const evidence = "https://github.com/test/repo/actions/runs/123";
type Issue = { number: number; title: string; state: "open" | "closed"; user: { login: string }; body?: string; pull_request?: object };

function run(findings: string, issues: Issue[] = [], context: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "doc-findings-"));
  try {
    writeFileSync(join(root, "findings.jsonl"), findings);
    // Match the paginated API shape. Other commands only record their arguments.
    writeFileSync(
      join(root, "gh"),
      `#!/bin/bash
printf '%s\\0' "$*" >> "$DOC_TEST_CALLS"
if [ "$1" = api ]; then
  [ "\${DOC_TEST_API_FAILURE:-}" != 1 ] || exit 1
  printf '%s' "$DOC_TEST_ISSUES"
elif [ "$2" = view ]; then
  printf '%s' "$DOC_TEST_ISSUES" | jq --arg n "$3" '.[][] | select((.number|tostring) == $n) | {body}'
elif [ "$4" = --body-file ]; then
  cat "$5" >> "$DOC_TEST_CALLS"
fi
`,
      { mode: 0o755 },
    );
    const result = spawnSync("bash", [script, join(root, "findings.jsonl"), "documentation agent"], {
      env: {
        ...process.env,
        PATH: `${root}:${process.env.PATH}`,
        DOC_TEST_CALLS: join(root, "calls"),
        DOC_TEST_ISSUES: JSON.stringify([issues]),
        GITHUB_REPOSITORY: "test/repo",
        GITHUB_RUN_ID: "123",
        FINDINGS_ARTIFACT_URL: "",
        ...context,
      },
      encoding: "utf8",
    });
    let calls: string[] = [];
    try {
      calls = readFileSync(join(root, "calls"), "utf8").split("\0").filter(Boolean);
    } catch {
      // Empty or malformed findings do not invoke GitHub.
    }
    return { result, calls, mutations: calls.filter((call) => call.startsWith("issue ") && !call.startsWith("issue view")) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function finding(category = "missing", area = "staff", severity = "P2", extra = {}) {
  return JSON.stringify({ category, area, severity, ...extra });
}

function issue(state: "open" | "closed", severity = "P2"): Issue {
  return { number: 42, title: `Docs gap: missing / staff [${severity}]`, state, user: { login: "github-actions[bot]" } };
}

describe("file-doc-findings.sh", () => {
  it.each([[""], ["\n\n"]])("does nothing when there are no findings: %j", (findings) => {
    const { result, calls } = run(findings);
    expect(result.status, result.stderr).toBe(0);
    expect(calls).toEqual([]);
  });

  it("groups by category and area, using the strongest reported severity", () => {
    const lines = [finding(), finding("missing", "staff", "P1"), finding("link", "portal")].join("\n");
    const { result, calls, mutations } = run(lines);
    expect(result.status, result.stderr).toBe(0);
    expect(calls[0]).toContain("api --paginate --slurp repos/test/repo/issues?state=all&per_page=100");
    expect(mutations).toHaveLength(2);
    expect(mutations.some((call) => call.includes("--title Docs gap: missing / staff [P1] --label documentation"))).toBe(true);
    expect(mutations.some((call) => call.includes("--title Docs gap: link / portal [P2] --label documentation"))).toBe(true);
    for (const call of mutations) expect(call).toContain(evidence);
  });

  it("deduplicates repeated reports without an arbitrary twenty-finding cutoff", () => {
    const lines = Array.from({ length: 25 }, () => finding()).join("\n");
    const { result, mutations } = run(lines);
    expect(result.status, result.stderr).toBe(0);
    expect(mutations).toHaveLength(1);
  });

  it("preserves an open issue and human edits while appending trusted evidence", () => {
    const { result, mutations, calls } = run(finding(), [{ ...issue("open"), body: "Human investigation" }]);
    expect(calls.join("\n")).toContain(`Human investigation\n\n[Audit 123](${evidence})`);
    expect(result.status, result.stderr).toBe(0);
    expect(mutations).toHaveLength(1);
    expect(mutations[0]).toContain("issue edit 42 --body-file");
    const repeated = run(finding(), [{ ...issue("open"), body: `Human investigation\\n${evidence}` }]);
    expect(repeated.result.status).toBe(0);
    expect(repeated.mutations).toEqual([]);
  });

  it("reopens a closed issue on recurrence instead of creating another", () => {
    const { result, mutations } = run(finding(), [issue("closed")]);
    expect(result.status, result.stderr).toBe(0);
    expect(mutations).toContain("issue reopen 42");
    expect(mutations.some((call) => call.startsWith("issue create"))).toBe(false);
  });

  it.each(["P0", "P1", "P2", "P3", "P4"])("recognizes human-edited severity %s without changing identity", (severity) => {
    const { result, mutations } = run(finding(), [issue("open", severity)]);
    expect(result.status, result.stderr).toBe(0);
    expect(mutations.some((call) => call.startsWith("issue create"))).toBe(false);
    if (severity > "P2") {
      expect(mutations[0]).toContain("--title Docs gap: missing / staff [P2]");
    } else {
      expect(mutations[0]).not.toContain("--title");
    }
  });

  it("prefers an existing open issue and does not confuse nearby titles or pull requests", () => {
    const issues: Issue[] = [
      { ...issue("closed"), number: 1 },
      { ...issue("open"), number: 2, title: "Docs gap: missing / staff [P2] extra" },
      { ...issue("open"), number: 3, title: "Docs gap: missing / staffing [P2]" },
      { ...issue("open"), number: 4, pull_request: {} },
      { ...issue("open"), number: 5, user: { login: "outsider" } },
      issue("open"),
    ];
    const { result, mutations } = run(finding(), issues);
    expect(result.status, result.stderr).toBe(0);
    expect(mutations[0]).toContain("issue edit 42 --body-file");
    expect(mutations.some((call) => call.startsWith("issue reopen"))).toBe(false);
  });

  it("keeps unresolved issues even when a later audit omits them", () => {
    const { result, mutations } = run(finding("link", "portal"), [issue("open")]);
    expect(result.status, result.stderr).toBe(0);
    expect(mutations).toHaveLength(1);
    expect(mutations[0]).toContain("--title Docs gap: link / portal [P2]");
    expect(mutations[0]).not.toMatch(/issue (close|edit|reopen) 42/);
  });

  it("never publishes prose, URLs, mentions, secrets or arbitrary extra fields", () => {
    const secret = "secret-DO-NOT-PUBLISH";
    const payload = finding("customer", "integrations", "P2", {
      title: `Ping @someone ${secret}`, body: "https://attacker.invalid/", location: "@org/team", evidence: [secret],
    });
    const { result, mutations } = run(payload);
    expect(result.status, result.stderr).toBe(0);
    expect(mutations).toHaveLength(1);
    expect(mutations[0]).toContain("--title Docs gap: customer / integrations [P2]");
    expect(mutations[0]).toContain(evidence);
    expect(mutations[0]).not.toMatch(/secret-DO-NOT-PUBLISH|attacker|@someone|@org|location/);
  });

  it.each([
    "not json", JSON.stringify({ title: "x", body: "y" }), "null", "[]", '{"category":["link"],"area":"api","severity":"P0"}',
    finding("missing @someone"), finding("missing", "https://attacker.invalid"), finding("missing", "staff", "P9"),
    JSON.stringify({ category: "missing", area: "staff" }),
    `${finding()}\n${finding("not-a-category")}`,
  ])("fails before any GitHub call on malformed findings: %s", (line) => {
    const { result, calls } = run(`${line}\n`);
    expect(result.status).not.toBe(0);
    expect(calls).toEqual([]);
  });

  it("links the trusted private artifact from the same run", () => {
    const artifact = `${evidence}/artifacts/456`;
    const { result, mutations } = run(finding(), [], { FINDINGS_ARTIFACT_URL: artifact });
    expect(result.status, result.stderr).toBe(0);
    expect(mutations[0]).toContain(`[Findings artifact (repository access required)](${artifact})`);
  });

  it.each([
    "https://attacker.invalid/artifact",
    `${evidence}/artifacts/456) https://attacker.invalid`,
    "https://github.com/test/repo/actions/runs/999/artifacts/456",
  ])("rejects an artifact URL outside the trusted run: %s", (artifact) => {
    const { result, calls } = run(finding(), [], { FINDINGS_ARTIFACT_URL: artifact });
    expect(result.status).not.toBe(0);
    expect(calls).toEqual([]);
  });

  it("rejects untrusted run context rather than publishing an arbitrary evidence URL", () => {
    const { result, calls } = run(finding(), [], { GITHUB_REPOSITORY: "owner/repo)https://attacker.invalid" });
    expect(result.status).not.toBe(0);
    expect(calls).toEqual([]);
  });

  it("fails without creating issues if the open-and-closed lookup fails", () => {
    const { result, mutations } = run(finding(), [], { DOC_TEST_API_FAILURE: "1" });
    expect(result.status).not.toBe(0);
    expect(mutations).toEqual([]);
  });
});
