import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readReview, ReviewFailure } from "../scripts/guide-reviewer";

const homes: string[] = [];
const schema = JSON.stringify({ type: "object", properties: { reviews: { type: "array" } }, required: ["reviews"] });
const output = { reviews: [{ id: 1, verdict: "accurate" }] };
const success = { type: "result", subtype: "success", is_error: false, structured_output: output };

function fakeCli(stdout: string, status = 0, stderr = "") {
  const home = mkdtempSync(join(tmpdir(), "guide-reviewer-"));
  homes.push(home);
  const bin = join(home, ".local/bin");
  mkdirSync(bin, { recursive: true });
  const executable = join(bin, "claude");
  writeFileSync(executable, `#!${process.execPath}
const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(join(home, "invocation.json"))}, JSON.stringify({
  args: process.argv.slice(2), input: fs.readFileSync(0, "utf8"), env: process.env,
}));
process.stdout.write(${JSON.stringify(stdout)});
process.stderr.write(${JSON.stringify(stderr)});
process.exitCode = ${status};
`);
  chmodSync(executable, 0o700);
  vi.stubEnv("HOME", home);
  vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "fixture-oauth");
  return home;
}

function stream(messages: unknown[]) {
  return messages.map(message => JSON.stringify(message)).join("\n") + "\n";
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

describe("native guide reviewer", () => {
  it("hands actual CLI read results and structured output to the transcript auditor", () => {
    const path = "components/mgr/views/orders.tsx";
    fakeCli(stream([
      { type: "system", subtype: "init", tools: ["Read", "Glob"] },
      { type: "assistant", message: { content: [
        { type: "text", text: "Private model reasoning is not evidence" },
        { type: "tool_use", name: "Read", id: "source", input: { file_path: resolve(path), limit: 12 } },
        { type: "tool_use", name: "Read", id: "full", input: { file_path: resolve("lib/mgr/nav.ts"), offset: 0 } },
        { type: "tool_use", name: "Read", id: "denied", input: { file_path: resolve(".env.local") } },
        { type: "tool_use", name: "Glob", id: "search", input: { pattern: "**/*.tsx" } },
      ] } },
      { type: "user", message: { content: [
        { type: "tool_result", tool_use_id: "source", content: [{ type: "text", text: "12→Order actions" }] },
        { type: "tool_result", tool_use_id: "full", content: "1→Staff navigation" },
        { type: "tool_result", tool_use_id: "unrequested", content: "Invented read" },
        { type: "tool_result", tool_use_id: "denied", is_error: true, content: "Permission denied" },
        { type: "tool_result", tool_use_id: "search", content: "Unopened search hit" },
      ] } },
      { type: "assistant", message: { content: [
        { type: "tool_use", name: "StructuredOutput", id: "answer", input: output },
      ] } },
      success,
    ]));

    const transcript = readReview("Review this batch", schema);
    expect(transcript.successful).toEqual([
      { path, partial: true, limit: 12, text: "12→Order actions" },
      { path: "lib/mgr/nav.ts", partial: false, text: "1→Staff navigation" },
    ]);
    expect(transcript.failed).toBe(1);
    expect(transcript.tools).toEqual({ Read: 3, Grep: 0, Glob: 1, Edit: 0, Write: 0 });
    expect(transcript.result?.structured_output).toEqual(output);
    expect(transcript.modelSucceeded).toBe(true);
  });

  it("ignores a CLI-disabled search and an explicitly denied request without accepting either as evidence", () => {
    fakeCli(stream([
      { type: "system", subtype: "init", tools: ["Read", "Glob"] },
      { type: "assistant", message: { content: [
        { type: "tool_use", id: "g", name: "Grep", input: { pattern: "private-secret" } },
        { type: "tool_use", id: "b", name: "Bash", input: { command: "private-secret" } },
        { type: "tool_use", id: "r", name: "Read", input: { file_path: "app/page.tsx" } },
      ] } },
      { type: "user", message: { content: [
        { type: "tool_result", tool_use_id: "b", is_error: true, content: "private-secret" },
        { type: "tool_result", tool_use_id: "g", is_error: true,
          content: "<tool_use_error>Error: No such tool available: Grep. Grep is disabled for this session, in subagents as well as here.</tool_use_error>" },
        { type: "tool_result", tool_use_id: "r", content: "Actual rendering code" },
      ] } },
      { ...success, permission_denials: [{ tool_name: "Bash", tool_use_id: "b", tool_input: { command: "private-secret" } }] },
    ]));
    const transcript = readReview("Review", schema);
    expect(transcript.rejected).toEqual(["Bash denied", "Grep unavailable"]);
    expect(transcript.successful).toEqual([{ path: "app/page.tsx", partial: false, text: "Actual rendering code" }]);
  });

  it.each(["executed", "unconfirmed", "other tool", "other id", "advertised", "no inventory", "duplicate result", "reused id"])(
    "blocks a disallowed tool without unambiguous proof of rejection: %s", scenario => {
      const tool = { type: "tool_use", id: "x", name: "Grep", input: { pattern: "private-secret" } };
      const result = { type: "tool_result", tool_use_id: "x", is_error: scenario !== "executed",
        content: ["advertised", "no inventory"].includes(scenario)
          ? "<tool_use_error>Error: No such tool available: Grep</tool_use_error>" : "private-secret" };
      const denials = ["unconfirmed", "advertised", "no inventory"].includes(scenario) ? [] : [
        { tool_name: scenario === "other tool" ? "Bash" : "Grep", tool_use_id: scenario === "other id" ? "other" : "x" },
      ];
      fakeCli(stream([
        { type: "system", subtype: "init", tools: scenario === "no inventory" ? undefined
          : scenario === "advertised" ? ["Read", "Grep"] : ["Read"] },
        { type: "assistant", message: { content: scenario === "reused id" ? [tool, { ...tool, name: "Read" }] : [tool] } },
        { type: "user", message: { content: scenario === "duplicate result" ? [result, { ...result, is_error: false }] : [result] } },
        { ...success, permission_denials: denials },
      ]));
      expect(() => readReview("Review", schema)).toThrow(expect.objectContaining({ retryable: false }));
    });

  it("sums CLI cost estimates and marks an incomplete measurement unknown", () => {
    const meter = { model: "opus" as const, calls: 0, costUsd: 0 };
    const home = fakeCli(stream([{ ...success, total_cost_usd: 0.5 }]));
    readReview("pending only", schema, meter);
    readReview("pending only", schema, meter);
    expect(meter).toMatchObject({ costUsd: 1, calls: 2 });
    const { args } = JSON.parse(readFileSync(join(home, "invocation.json"), "utf8"));
    expect(args[args.indexOf("--model") + 1]).toBe("claude-opus-5-6");
    fakeCli(stream([success]));
    readReview("unmetered", schema, meter);
    expect(meter.costUsd).toBeNull();
  });

  it("uses the installed absolute executable, private stdin and restricted tools and environment", () => {
    const home = fakeCli(stream([success]));
    for (const key of ["GITHUB_TOKEN", "GH_TOKEN", "GITHUB_ENV", "GITHUB_OUTPUT", "GITHUB_STEP_SUMMARY", "GITHUB_PATH",
      "ACTIONS_RUNTIME_TOKEN", "ANTHROPIC_API_KEY", "CLAUDE_CONFIG_DIR", "NODE_OPTIONS"]) vi.stubEnv(key, "private-parent-value");
    const prompt = 'Private batch $(touch /tmp/never-run)\n"quoted"';
    readReview(prompt, schema);
    const invocation = JSON.parse(readFileSync(join(home, "invocation.json"), "utf8"));
    expect(invocation.input).toBe(prompt);
    expect(invocation.args).toEqual([
      "--print", "--output-format", "stream-json", "--verbose", "--no-session-persistence",
      "--settings", ".github/claude-ci-settings.json", "--setting-sources", "user",
      "--permission-mode", "dontAsk", "--tools", "Read,Glob", "--allowedTools", "Read,Glob,StructuredOutput",
      "--model", "claude-sonnet-5-6", "--effort", "high", "--json-schema", schema,
      "--disable-slash-commands", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}', "--disallowedTools", "mcp__*",
    ]);
    expect(invocation.env.HOME).toBe(home);
    expect(invocation.env.CLAUDE_CODE_OAUTH_TOKEN).toBe("fixture-oauth");
    expect(Object.values(invocation.env)).not.toContain("private-parent-value");
    expect(Object.keys(invocation.env)).not.toContainEqual(expect.stringMatching(/^(GITHUB_|ACTIONS_|GH_)/));
  });

  it.each([
    ["reviewer exited with status 1", stream([success]), 1],
    ["invalid reviewer transcript", '{"private-secret":invalid}\n', 0],
    ["missing model result", stream([{ type: "assistant", message: { content: "private-secret" } }]), 0],
    ["unsuccessful model result", stream([{ ...success, subtype: "private-secret", is_error: true, errors: ["private-secret"] }]), 0],
    ["unsuccessful model result", stream([{ ...success, is_error: undefined }]), 0],
    ["structured output attempts exhausted", stream([{ ...success, subtype: "error_max_structured_output_retries", is_error: true }]), 1],
    ["missing structured output", stream([{ ...success, structured_output: undefined }]), 0],
    ["missing structured output", stream([{ ...success, structured_output: null }]), 0],
    ["missing structured output", stream([{ ...success, structured_output: "private-secret" }]), 0],
    ["missing structured output", stream([{ ...success, structured_output: [] }]), 0],
    ["unexpected message after result", stream([success, success]), 0],
    ["malformed reviewer block", stream([{ type: "assistant", message: { content: [null] } }, success]), 0],
    ["unexpected reviewer tool (MCP): missing result", stream([{ type: "assistant", message: { content: [{ type: "tool_use", name: "mcp__private__read", id: "bad", input: {} }] } }, success]), 0, false],
    ["unexpected reviewer tool (unknown): missing result", stream([{ type: "assistant", message: { content: [{ type: "tool_use", name: "private-secret", id: "bad", input: {} }] } }, success]), 0, false],
    ["reviewer authentication failed", stream([{ type: "assistant", error: "authentication_failed", message: { content: "private-secret" } }]), 1, false],
    ["reviewer billing failure", stream([{ type: "assistant", error: "billing_error", message: { content: "private-secret" } }]), 1, false],
    ["reviewer rate limited", stream([{ type: "assistant", error: "rate_limit", message: { content: "private-secret" } }]), 1, false],
  ] as const)("reports %s without exposing private output", (reason, stdout, status, retryable: boolean = true) => {
    fakeCli(stdout, status, "private-secret stderr");
    let failure: unknown;
    try {
      readReview("private-secret prompt", schema);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(ReviewFailure);
    expect(failure).toMatchObject({ message: reason, retryable });
    expect((failure as Error).cause).toBeUndefined();
  });

  it("sanitizes executable startup failures", () => {
    const home = fakeCli(stream([success]));
    rmSync(join(home, ".local/bin/claude"));
    expect(() => readReview("private-secret", schema)).toThrow(expect.objectContaining({
      message: "reviewer startup failed", retryable: false,
    }));
  });
});
