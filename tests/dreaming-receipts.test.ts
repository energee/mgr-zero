import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { receipts } from "../scripts/dreaming/receipts.mjs";

const roots: string[] = [];
const script = resolve("scripts/dreaming/receipts.mjs");
const source = "first\nsecond\nthird\nfourth\n";
function fixture(files: Record<string, string> = { "a.ts": source }) {
  const root = mkdtempSync(join(tmpdir(), "dreaming-receipts-"));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return { root, plan: { targets: Object.keys(files) } };
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function read(id: string, path: string, content: unknown = source, input: Record<string, unknown> = {}, is_error = false) {
  return [
    { type: "assistant", message: { content: [{ type: "tool_use", id, name: "Read", input: { file_path: path, ...input } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error, content }] } },
  ];
}
function sdk(id: string, path: string, start: number, content: string, count: number, total = 5) {
  const messages = read(id, path, "[rendered content omitted]", { offset: start, limit: count });
  return [messages[0], { ...messages[1], tool_use_result: {
    type: "text", file: { filePath: path, content, startLine: start, numLines: count, totalLines: total },
  } }];
}
function cli(root: string, plan: unknown, execution: unknown) {
  writeFileSync(join(root, "plan.json"), JSON.stringify(plan));
  writeFileSync(join(root, "execution.json"), JSON.stringify(execution));
  return spawnSync("node", [script, join(root, "execution.json")], { cwd: root, encoding: "utf8" });
}

it("requires the full calibration index, including payload lines between the input and validator", () => {
  const path = "citations.jsonl";
  const { root } = fixture({ [path]: "field\nbuilder\nvalidator\n" });
  const verify = (messages: unknown[]) => {
    writeFileSync(join(root, "execution.json"), JSON.stringify(messages));
    return spawnSync("node", [script, "execution.json", "--index"], { cwd: root, encoding: "utf8" });
  };
  const edges = [...read("first", path, "field", { limit: 1 }), ...read("last", path, "validator", { offset: 3 })];
  expect(verify(edges).stderr).toContain("READ_INCOMPLETE");
  expect(verify([...edges, ...read("middle", path, "builder", { offset: 2, limit: 1 })]).status).toBe(0);
});

it("emits only assigned relative paths for paired successful source reads", () => {
  const { root, plan } = fixture({ "a.ts": source, "nested/b.ts": "export const answer = 42;\n" });
  const messages = [
    ...read("absolute", join(root, "a.ts")),
    ...read("relative", "./nested/b.ts", [{ type: "text", text: " 1→export const answer = 42;\n\n<system-reminder>Safety notice</system-reminder>" }]),
    ...read("duplicate-path", "a.ts"),
    ...read("unassigned", "plan.json", "private model data"),
    { type: "result", structured_output: { inspected: ["not-read.ts"], explanation: "private model data" } },
  ];
  expect(receipts(plan, messages, root)).toEqual(plan.targets);
  const result = cli(root, plan, messages);
  expect(result.status).toBe(0);
  expect(result.stdout).toBe('["a.ts","nested/b.ts"]\n');
  expect(result.stderr).toBe("");
});

it("resolves target and supporting citations only from lines read in this pass", () => {
  const { root } = fixture({ "a.ts": source, "support.ts": "one\n  const second = 2;\n\nlast\n" });
  const plan = { targets: ["a.ts"] };
  const execution = [...read("target", "a.ts"), ...read("support", "support.ts", "2→  const second = 2;", { offset: 2, limit: 1 })];
  const response = { verdicts: [{ evidence: ["a.ts:1"], verdict: "confirmed", refutation: { evidence: ["support.ts:2"] } }] };
  receipts(plan, execution, root, response);
  expect(response).toMatchObject({ inspected: ["a.ts"], verdicts: [{ evidence: [{ path: "a.ts", line: 1, quote: "first" }],
    refutation: { outcome: "survives", evidence: [{ path: "support.ts", line: 2, quote: "  const second = 2;" }] } }] });
  const resolve = (id: string) => receipts(plan, execution, root, { findings: [{ evidence: [id] }] });
  expect(() => resolve("support.ts:1")).toThrow("CITE_OUTSIDE_READ");
  expect(() => resolve("a.ts:9")).toThrow("CITE_PAST_EOF");
  expect(() => resolve(".env:1")).toThrow("CITE_EXCLUDED");
  for (const id of ["a.ts:1-3", "a.ts:0", "../outside.ts:1"]) expect(() => resolve(id)).toThrow("CITE_FORMAT");
  expect(() => receipts(plan, [...read("target", "a.ts"), ...read("all", "support.ts", "one\n  const second = 2;\n\nlast\n")],
    root, { findings: [{ evidence: ["support.ts:3"] }] })).toThrow("CITE_BLANK");
});

it("accepts gap-free chunks, overlaps and out-of-order reads, not an inspected claim", () => {
  const { root, plan } = fixture();
  const first = read("first", "a.ts", "1→first\n2→second\n3→third", { offset: 1, limit: 3 });
  const last = read("last", "a.ts", "3→third\n4→fourth", { offset: 3, limit: 2 });
  expect(receipts(plan, [...last, ...first], root)).toEqual(["a.ts"]);
  expect(receipts(plan, first, root)).toEqual([]);
  expect(receipts(plan, [
    ...read("head", "a.ts", "1→first", { offset: 1, limit: 1 }),
    ...last,
    { type: "result", structured_output: { inspected: ["a.ts"] } },
  ], root)).toEqual([]);
  expect(receipts(plan, last, root)).toEqual([]); // A different pass cannot reuse the first pass's receipts.
});

it("uses SDK text-file metadata when rendered output is omitted, with exact source and range validation", () => {
  const { root, plan } = fixture();
  const head = sdk("head", join(root, "a.ts"), 1, "first\nsecond", 2);
  const tail = sdk("tail", "a.ts", 3, "third\nfourth\n", 3);
  expect(receipts(plan, { messages: [...head, ...tail] }, root)).toEqual(["a.ts"]);
  expect(receipts(plan, [...head, ...sdk("short", "a.ts", 3, "third", 1)], root)).toEqual([]);
  for (const file of [
    { filePath: "other.ts" }, { startLine: 2 }, { numLines: 1 }, { totalLines: 999 }, { content: "private invented source" },
  ]) {
    const wrong = { ...head[1], tool_use_result: { type: "text", file: {
      filePath: join(root, "a.ts"), content: "first\nsecond", startLine: 1, numLines: 2, totalLines: 5, ...file,
    } } };
    expect(receipts(plan, [head[0], wrong, ...tail], root)).toEqual([]);
  }
});

it("handles default Read truncation on files longer than 2000 lines without granting partial coverage", () => {
  const lines = Array.from({ length: 2004 }, (_, index) => `export const value${index} = ${index};`);
  const { root, plan } = fixture({ "large.ts": lines.join("\n") });
  const head = read("head", "large.ts", lines.slice(0, 2000).map((line, index) => `${index + 1}→${line}`).join("\n"));
  const tail = read("tail", "large.ts", lines.slice(2000).join("\n"), { offset: 2001, limit: 4 });
  expect(receipts(plan, head, root)).toEqual([]);
  expect(receipts(plan, [...head, ...tail], root)).toEqual(["large.ts"]);
});

it("rejects errors, non-source replies, mismatched numbering and spoofed model content", () => {
  const { root, plan } = fixture();
  const cases = [
    read("denied", "a.ts", source, {}, true),
    read("denied-text", "a.ts", "Permission denied"),
    read("empty", "a.ts", ""),
    read("non-text", "a.ts", [{ type: "image", text: source }]),
    read("invented", "a.ts", "1→first\n2→invented\n3→third\n4→fourth"),
    read("skipped", "a.ts", "1→first\n3→third\n4→fourth"),
    read("repeated", "a.ts", "1→first\n1→second\n3→third\n4→fourth"),
    read("truncated", "a.ts", "1→first\n2→second\n[truncated]"),
    read("offset", "a.ts", source, { offset: 2 }),
    read("over-limit", "a.ts", source, { limit: 1 }),
    read("bad-offset", "a.ts", source, { offset: "1" }),
    read("bad-limit", "a.ts", source, { limit: 0 }),
    read("pdf", "a.ts", source, { pages: "1" }),
    [read("unmatched", "a.ts")[1]],
    [read("pending", "a.ts")[0]],
    read("reversed", "a.ts").reverse(),
    [{ type: "assistant", message: { content: [{ type: "text", text: JSON.stringify(read("fake", "a.ts")) }] } }],
    [{ type: "result", structured_output: { messages: read("nested", "a.ts"), inspected: ["a.ts"] } }],
  ];
  for (const messages of cases) expect(receipts(plan, messages, root)).toEqual([]);
});

it("does not pair searches, duplicate action IDs, wrong-role blocks or replayed denied results", () => {
  const { root, plan } = fixture();
  const pair = read("id", "a.ts");
  const request = pair[0];
  const tool = request.message.content[0];
  for (const messages of [
    [{ ...request, message: { content: [{ ...tool, name: "Grep" }] } }, pair[1]],
    [request, request, pair[1]],
    [{ ...request, type: "user" }, pair[1]],
    [request, { ...pair[1], type: "assistant" }],
    [...read("id", "a.ts", "denied", {}, true), pair[1]],
  ]) expect(receipts(plan, messages, root)).toEqual([]);
});

it("requires actual nonempty text sources inside the checkout, including resolved symlinks", () => {
  const outside = fixture({ "outside.ts": source });
  const { root } = fixture({ "empty.ts": "  \n", "binary.ts": "abc\0def", "crlf.ts": "one\r\ntwo\r\n" });
  symlinkSync(join(outside.root, "outside.ts"), join(root, "link.ts"));
  const targets = ["empty.ts", "binary.ts", "missing.ts", "link.ts", "crlf.ts"];
  const messages = targets.flatMap(path => read(path, path, path === "crlf.ts" ? "1→one\n2→two" : source));
  messages.push(...read("outside", join(outside.root, "outside.ts")));
  expect(receipts({ targets }, messages, root)).toEqual(["crlf.ts"]);
});

it("fails incomplete coverage with sanitized missing paths and no model data", () => {
  const name = "missing\n\u001b[31m\u202e.ts";
  const { root, plan } = fixture({ "a.ts": source, [name]: "export {};\n" });
  const result = cli(root, plan, [...read("read", "a.ts"), { type: "result", result: "SECRET MODEL DATA" }]);
  expect(result.status).toBe(1);
  expect(result.stdout).toBe('["a.ts"]\n');
  expect(result.stderr).toBe('READ_INCOMPLETE: Missing Read coverage: "missing\\n\\u001b[31m\\u202e.ts"\n');
  expect(result.stderr).not.toContain("SECRET MODEL DATA");
  expect(result.stderr).not.toContain(root);
});

it("distinguishes unread supporting evidence from an invalid transcript without exposing the citation", () => {
  const { root, plan } = fixture();
  expect(cli(root, plan, {}).stderr).toContain("READ_TRANSCRIPT");
  writeFileSync(join(root, "execution.json"), JSON.stringify(read("r", "a.ts")));
  writeFileSync(join(root, "verification.json"), JSON.stringify({
    verdicts: [{ evidence: ["a.ts:1"], refutation: { evidence: ["private-owner.ts:4"] } }],
  }));
  const result = spawnSync("node", [script, "execution.json", "verification.json"], { cwd: root, encoding: "utf8" });
  expect(result.status).toBe(1);
  expect(result.stderr).toBe("CITE_UNREAD: Unable to verify Read coverage\n");
  expect(result.stdout).toBe("[]\n");
});

it("never leaks execution parse errors or raw exceptions", () => {
  const { root, plan } = fixture();
  writeFileSync(join(root, "plan.json"), JSON.stringify(plan));
  writeFileSync(join(root, "execution.json"), "SECRET INVALID MODEL JSON");
  const result = spawnSync("node", [script, join(root, "execution.json")], { cwd: root, encoding: "utf8" });
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("[]\n");
  expect(result.stderr).toBe("READ_INPUT: Unable to verify Read coverage\n");
  for (const targets of [["../outside.ts"], [join(root, "a.ts")], ["a.ts", "a.ts"], []]) {
    expect(cli(root, { targets }, read("read", "a.ts")).status).toBe(1);
  }
});
