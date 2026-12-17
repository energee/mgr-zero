import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { issueDashboard } from "../scripts/issue-dashboard";

const repo = "example/brewery";
const spec = { id: "health", title: "Documentation — Health & Status" };
const start = "<!-- issue-dashboard:health:start -->";
const end = "<!-- issue-dashboard:health:end -->";
const block = (generated: string) => `${start}\n${generated}\n${end}`;

type FakeIssue = {
  number: number;
  title: string;
  body: string;
  state: string;
  html_url: string;
  user: { login: string };
  author_association: string;
  pull_request?: object;
};

type State = {
  issues: FakeIssue[];
  pinned: number[];
  searchHidden?: number[];
  listsLagCreation?: boolean;
  incomplete?: boolean;
  totalCount?: number;
  beforeRead?: Partial<FakeIssue>;
  afterCreate?: FakeIssue;
  failPin?: boolean;
};

function fixture(number = 42, changes: Partial<FakeIssue> = {}): FakeIssue {
  return {
    number, title: spec.title, body: `${block("Old status")}\n\n## Maintainer notes\n\nKeep this.\n`,
    state: "open", html_url: `https://github.com/${repo}/issues/${number}`,
    user: { login: "github-actions[bot]" }, author_association: "NONE", ...changes,
  };
}

// Every command goes to this executable, never the real gh or a live API. Reads
// share a fixture; only mutation commands write it, so parallel discovery is safe.
const fakeGh = `
const fs = require("node:fs");
const path = require("node:path");
const root = __dirname;
const args = process.argv.slice(2);
fs.appendFileSync(path.join(root, "calls"), JSON.stringify(args) + "\\n");
const file = path.join(root, "state.json");
const state = JSON.parse(fs.readFileSync(file, "utf8"));
const save = () => fs.writeFileSync(file, JSON.stringify(state));
const output = value => process.stdout.write(JSON.stringify(value));
if (args[0] === "issue" && args[1] === "pin") {
  if (state.failPin) { process.stderr.write("pin denied"); process.exit(1); }
  state.pinned.push(Number(args[2])); save(); process.exit(0);
}
if (args[0] !== "api") throw new Error("Unexpected gh command: " + args);
const endpoint = args[1];
const fields = {};
for (let i = 2; i < args.length; i++) {
  if (args[i] === "-f") {
    const value = args[++i];
    const equals = value.indexOf("=");
    fields[value.slice(0, equals)] = value.slice(equals + 1);
  }
}
const method = args[args.indexOf("--method") + 1];
if (endpoint === "search/issues") {
  let items = state.listsLagCreation ? [] : state.issues.filter(issue => issue.body.includes("issue-dashboard:health") && !state.searchHidden?.includes(issue.number));
  const authors = fields.q.split(" ").filter(word => word.startsWith("author:")).map(word => word.slice(7));
  if (authors.length) items = items.filter(issue => authors.includes(issue.user.login === "github-actions[bot]" ? "app/github-actions" : issue.user.login));
  if (fields.q.includes("is:open")) items = items.filter(issue => issue.state === "open");
  if (fields.q.includes("is:closed")) items = items.filter(issue => issue.state === "closed");
  output({ total_count: state.totalCount ?? items.length, incomplete_results: state.incomplete ?? false, items: items.slice(0, 100) });
} else if (endpoint.startsWith("repos/example/brewery/issues?")) {
  output(state.listsLagCreation ? [] : [...state.issues].sort((a, b) => b.number - a.number).slice(0, 10));
} else if (endpoint === "repos/example/brewery/issues" && method === "POST") {
  const number = Math.max(0, ...state.issues.map(issue => issue.number)) + 1;
  const issue = { number, ...fields, state: "open", html_url: "https://github.com/example/brewery/issues/" + number, user: { login: "github-actions[bot]" }, author_association: "NONE" };
  state.issues.push(issue);
  if (state.afterCreate) state.issues.push(state.afterCreate);
  save(); output(issue);
} else if (/^repos\\/example\\/brewery\\/issues\\/\\d+$/.test(endpoint)) {
  const issue = state.issues.find(issue => issue.number === Number(endpoint.split("/").at(-1)));
  if (method === "GET") {
    if (state.beforeRead) { Object.assign(issue, state.beforeRead); delete state.beforeRead; save(); }
  } else if (method === "PATCH") { Object.assign(issue, fields); save(); }
  else throw new Error("Unexpected method: " + method);
  output(issue);
} else if (endpoint === "graphql") {
  output({ data: { repository: { pinnedIssues: { nodes: state.pinned.map(number => ({ issue: { number } })) } } } });
} else throw new Error("Unexpected endpoint: " + endpoint);
`;

let root: string;
function state(): State {
  return JSON.parse(readFileSync(join(root, "state.json"), "utf8")) as State;
}
function setState(value: State): void {
  writeFileSync(join(root, "state.json"), JSON.stringify(value));
}
function calls(): string[][] {
  return readFileSync(join(root, "calls"), "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line) as string[]);
}
function mutations(): string[][] {
  return calls().filter(args => args[0] !== "api" || (args[1] !== "graphql" && args[args.indexOf("--method") + 1] !== "GET"));
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "issue-dashboard-"));
  writeFileSync(join(root, "gh"), `#!${process.execPath}\n${fakeGh}`, { mode: 0o755 });
  writeFileSync(join(root, "calls"), "");
  setState({ issues: [], pinned: [] });
  vi.stubEnv("PATH", `${root}:${process.env.PATH}`);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("issueDashboard", () => {
  it("previews generated Markdown only without creating or pinning an issue", async () => {
    const render = vi.fn(async () => "# Current status\n");
    expect(await issueDashboard(repo, spec, render, false)).toBe("# Current status\n");
    expect(render).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(mutations()).toEqual([]);
    expect(state().issues).toEqual([]);
  });

  it("passes only exact generated Markdown, not markers or human notes, to preview", async () => {
    setState({ issues: [fixture(42, { body: `Human preface\n${block("Previous\n")}\n\n## Maintainer notes\nPrivate context` })], pinned: [] });
    const render = vi.fn(async (previous: string | undefined) => `New from ${previous}`);
    expect(await issueDashboard(repo, spec, render, false)).toBe("New from Previous\n");
    expect(render).toHaveBeenCalledExactlyOnceWith("Previous\n");
    expect(mutations()).toEqual([]);
  });

  it("creates once with a notes section and pins the same issue on reruns", async () => {
    const url = await issueDashboard(repo, spec, async () => "Healthy", true);
    expect(url).toBe(`https://github.com/${repo}/issues/1`);
    expect(state().issues[0].body).toBe(`${block("Healthy")}\n\n## Maintainer notes\n\n`);
    expect(state().pinned).toEqual([1]);
    expect(await issueDashboard(repo, spec, async () => "Healthy", true)).toBe(url);
    expect(mutations().map(args => args[0] === "issue" ? "pin" : args[args.indexOf("--method") + 1])).toEqual(["POST", "pin"]);
    expect(state().issues).toHaveLength(1);
  });

  it("pins the POST result when both GitHub lists lag creation", async () => {
    setState({ issues: [], pinned: [], listsLagCreation: true });
    await issueDashboard(repo, spec, async () => "Healthy", true);
    await issueDashboard(repo, spec, async () => "Updated", true);
    expect(state().pinned).toEqual([1]);
    expect(state().issues.map(issue => issue.number)).toEqual([1]);
    expect(state().issues[0].body).toContain(block("Updated"));
  });

  it("preserves browser-edited CRLF maintainer notes", async () => {
    const after = "\r\n\r\n## Maintainer notes\r\n\r\nCheck again Friday.\r\n";
    setState({ issues: [fixture(42, { body: `${start}\r\nOld\r\n${end}${after}` })], pinned: [42] });
    await issueDashboard(repo, spec, async previous => `${previous} and new`, true);
    expect(state().issues[0].body).toBe(`${start}\r\nOld and new\r\n${end}${after}`);
  });

  it("recovers the same old, closed, renamed, unpinned issue created by a human owner", async () => {
    const old = fixture(1, { title: "Renamed dashboard", state: "closed", user: { login: "example" }, author_association: "OWNER" });
    const later = Array.from({ length: 100 }, (_, i) => fixture(i + 2, { title: "Unrelated", body: "Other work" }));
    setState({ issues: [old, ...later], pinned: [] });
    const render = vi.fn(async () => "Recovered");
    expect(await issueDashboard(repo, spec, render, true)).toBe(old.html_url);
    expect(render).toHaveBeenCalledExactlyOnceWith("Old status");
    expect(state().issues.find(issue => issue.number === 1)).toMatchObject({ title: spec.title, state: "open", body: `${block("Recovered")}\n\n## Maintainer notes\n\nKeep this.\n` });
    expect(state().pinned).toEqual([1]);
    expect(mutations().some(args => args.includes("POST"))).toBe(false);
  });

  it("accepts an org member's initial dashboard without admin-read API permissions", async () => {
    setState({ issues: [fixture(42, { user: { login: "maintainer" }, author_association: "MEMBER" })], pinned: [42] });
    await issueDashboard(repo, { ...spec, bootstrapAuthor: "maintainer" }, async () => "Updated by automation", true);
    expect(state().issues[0].body).toContain(block("Updated by automation"));
    expect(calls().some(args => args.some(arg => arg.includes("collaborators")))).toBe(false);
  });

  it("preserves all human text outside the managed block byte for byte", async () => {
    const before = "A human introduction.\n\n";
    const after = "\n\n## Maintainer notes\n\n- Keep @someone's checklist.\n\n## Follow-up\nTrailing space  \n";
    setState({ issues: [fixture(42, { body: before + block("Before") + after })], pinned: [42] });
    await issueDashboard(repo, spec, async () => "After\n", true);
    expect(state().issues[0].body).toBe(before + block("After\n") + after);
    expect(mutations()).toHaveLength(1);
  });

  it("merges notes edited during rendering and immediately before the write", async () => {
    const after = "\n\n## Maintainer notes\nSaved while rendering.\n";
    setState({ issues: [fixture()], pinned: [42] });
    await issueDashboard(repo, spec, async () => {
      const value = state();
      value.issues[0].body = block("Old status") + after;
      value.beforeRead = { body: `New preface\n${block("Old status")}${after}Last-second note.\n` };
      setState(value);
      return "New status";
    }, true);
    expect(state().issues[0].body).toBe(`New preface\n${block("New status")}${after}Last-second note.\n`);
  });

  it.each(["during render", "before write"])("refuses to overwrite another publisher's generated content %s", async phase => {
    setState({ issues: [fixture()], pinned: [] });
    await expect(issueDashboard(repo, spec, async () => {
      const value = state();
      const body = block("Another publisher's status");
      if (phase === "during render") value.issues[0].body = body;
      else value.beforeRead = { body };
      setState(value);
      return "Stale status";
    }, true)).rejects.toThrow(/generated content.*changed/);
    expect(state().issues[0].body).toBe(block("Another publisher's status"));
    expect(mutations()).toEqual([]);
  });

  it("adopts an issue created during rendering even before search indexes it", async () => {
    const previous: (string | undefined)[] = [];
    const url = await issueDashboard(repo, spec, async value => {
      previous.push(value);
      if (value === undefined) setState({ issues: [fixture(7)], pinned: [], searchHidden: [7] });
      return "Fresh status";
    }, true);
    expect(previous).toEqual([undefined, "Old status"]);
    expect(url).toBe(`https://github.com/${repo}/issues/7`);
    expect(state().issues).toHaveLength(1);
    expect(mutations().some(args => args.includes("POST"))).toBe(false);
    expect(state().pinned).toEqual([7]);
  });

  it("rechecks identity after rendering an issue adopted from a competing creator", async () => {
    await expect(issueDashboard(repo, spec, async previous => {
      const value = state();
      value.issues.push(fixture(previous === undefined ? 1 : 2));
      setState(value);
      return "Fresh status";
    }, true)).rejects.toThrow(/Ambiguous dashboard identity/);
    expect(mutations()).toEqual([]);
  });

  it("refuses markers damaged immediately before writing", async () => {
    setState({ issues: [fixture()], pinned: [], beforeRead: { body: `${start}\nDamaged by a human edit` } });
    await expect(issueDashboard(repo, spec, async () => "Fresh", true)).rejects.toThrow(/malformed managed markers/);
    expect(state().issues[0].body).toBe(`${start}\nDamaged by a human edit`);
    expect(mutations()).toEqual([]);
  });

  it("round-trips empty generated Markdown without consuming the notes section", async () => {
    await issueDashboard(repo, spec, async () => "", true);
    const render = vi.fn(async (previous: string | undefined) => previous ?? "Missing");
    expect(await issueDashboard(repo, spec, render, false)).toBe("");
    expect(state().issues[0].body).toBe(`${block("")}\n\n## Maintainer notes\n\n`);
  });

  it("refuses duplicate identity matches across open and closed issues", async () => {
    setState({ issues: [fixture(1), fixture(2, { state: "closed", title: "Renamed" })], pinned: [] });
    const render = vi.fn(async () => "New status");
    await expect(issueDashboard(repo, spec, render, true)).rejects.toThrow(/Ambiguous dashboard identity/);
    expect(render).not.toHaveBeenCalled();
    expect(mutations()).toEqual([]);
  });

  it("detects a duplicate arriving during rendering without updating either issue", async () => {
    setState({ issues: [fixture(1)], pinned: [] });
    await expect(issueDashboard(repo, spec, async () => {
      const value = state();
      value.issues.push(fixture(2));
      setState(value);
      return "New status";
    }, true)).rejects.toThrow(/Ambiguous dashboard identity/);
    expect(mutations()).toEqual([]);
  });

  it("reports an unavoidable simultaneous-creation race instead of pinning an arbitrary duplicate", async () => {
    setState({ issues: [], pinned: [], afterCreate: fixture(99) });
    await expect(issueDashboard(repo, spec, async () => "New status", true)).rejects.toThrow(/Ambiguous dashboard identity/);
    expect(state().pinned).toEqual([]);
    expect(mutations()).toHaveLength(1);
  });

  it.each([
    `${start}\nMissing end`,
    `Missing start\n${end}`,
    `${end}\nBackwards\n${start}`,
    `${block("First")}\n${block("Second")}`,
    `inline ${block("Not a block")}`,
    "No markers at all",
  ])("refuses a trusted issue with malformed markers: %s", async body => {
    setState({ issues: [fixture(42, { body })], pinned: [] });
    await expect(issueDashboard(repo, spec, async () => "New", true)).rejects.toThrow(/malformed managed markers/);
    expect(state().issues[0].body).toBe(body);
    expect(mutations()).toEqual([]);
  });

  it("refuses markers removed while rendering instead of creating a replacement", async () => {
    setState({ issues: [fixture()], pinned: [] });
    await expect(issueDashboard(repo, spec, async () => {
      setState({ issues: [fixture(42, { title: "Renamed", body: "Human removed the dashboard" })], pinned: [] });
      return "New";
    }, true)).rejects.toThrow(/identity changed/);
    expect(mutations()).toEqual([]);
  });

  it.each([true, false])("updates the trusted dashboard beyond a page of lookalikes (pinned: %s)", async pinned => {
    const original = fixture(1);
    const lookalikes = Array.from({ length: 105 }, (_, i) => fixture(i + 2, {
      user: { login: "outsider" }, author_association: "NONE", state: "closed",
    }));
    setState({ issues: [original, ...lookalikes], pinned: pinned ? [1] : [] });
    expect(await issueDashboard(repo, spec, async () => "Current", true)).toBe(original.html_url);
    const updated = state();
    expect(updated.pinned).toEqual([1]);
    expect(updated.issues[0].body).toContain(block("Current"));
    expect(updated.issues.slice(1)).toEqual(lookalikes);
  });

  it("does not adopt an outsider's spoofed dashboard or a pull request", async () => {
    const outsider = fixture(1, { user: { login: "outsider" }, author_association: "NONE" });
    const pr = fixture(2, { pull_request: {} });
    setState({ issues: [outsider, pr], pinned: [] });
    expect(await issueDashboard(repo, spec, async () => "Trusted", true)).toBe(`https://github.com/${repo}/issues/3`);
    expect(state().issues.find(issue => issue.number === 1)).toEqual(outsider);
    expect(state().pinned).toEqual([3]);
  });

  it.each([{ incomplete: true }, { totalCount: 101 }])("fails closed when issue discovery is incomplete: %j", async discovery => {
    setState({ issues: [], pinned: [], ...discovery });
    await expect(issueDashboard(repo, spec, async () => "New", true)).rejects.toThrow(/search is incomplete/);
    expect(mutations()).toEqual([]);
  });

  it("surfaces a pin failure rather than reporting successful publication", async () => {
    setState({ issues: [fixture()], pinned: [], failPin: true });
    await expect(issueDashboard(repo, spec, async () => "Old status", true)).rejects.toThrow(/pin denied/);
    expect(state().pinned).toEqual([]);
  });

  it("refuses rendered identity markers before making any writes", async () => {
    await expect(issueDashboard(repo, spec, async () => block("Nested"), true)).rejects.toThrow(/must not contain/);
    expect(mutations()).toEqual([]);
  });
});
