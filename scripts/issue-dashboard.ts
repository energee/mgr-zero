import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);

type Issue = {
  number: number;
  title: string;
  body: string | null;
  state: string;
  html_url: string;
  user: { login: string };
  author_association: string;
  pull_request?: unknown;
};

type ManagedIssue = { issue: Issue; before: string; generated: string; after: string };

async function gh(...args: string[]): Promise<string> {
  const { stdout } = await execute("gh", args, { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 });
  return stdout;
}

async function api<T>(endpoint: string, fields: Record<string, string> = {}, method = "GET"): Promise<T> {
  const args = ["api", endpoint, "--method", method];
  for (const [key, value] of Object.entries(fields)) args.push("-f", `${key}=${value}`);
  return JSON.parse(await gh(...args)) as T;
}

/**
 * Owns only the Markdown between issue-dashboard:<id>:start/end HTML comments.
 * The caller's workflow must serialize publishers with GitHub concurrency:
 * GitHub issue creation and body updates have no compare-and-swap operation.
 */
export async function issueDashboard(
  repo: string,
  spec: { id: string; title: string; bootstrapAuthor?: string },
  render: (previous: string | undefined) => Promise<string>,
  publish: boolean,
): Promise<string> {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(spec.id)) {
    throw new Error("Use an owner/name repository and a lowercase, hyphen-separated dashboard id.");
  }
  const prefix = `<!-- issue-dashboard:${spec.id}:`;
  const start = `${prefix}start -->`;
  const end = `${prefix}end -->`;

  function managed(issue: Issue): ManagedIssue {
    const body = issue.body ?? "";
    const startAt = body.indexOf(start);
    const endAt = body.indexOf(end);
    // GitHub's browser editor can save human notes with CRLF line endings.
    const afterStart = startAt + start.length;
    const contentStart = afterStart + (body[afterStart] === "\r" ? 2 : 1);
    const contentEnd = endAt - (body[endAt - 2] === "\r" ? 2 : 1);
    if (
      body.split(prefix).length !== 3 || startAt < 0 || endAt < 0 || contentStart > contentEnd ||
      (startAt > 0 && body[startAt - 1] !== "\n") || body[contentStart - 1] !== "\n" ||
      body[endAt - 1] !== "\n" || !/^(?:\r?\n|$)/.test(body.slice(endAt + end.length))
    ) {
      throw new Error(`Dashboard issue #${issue.number} has malformed managed markers; no changes made.`);
    }
    return { issue, before: body.slice(0, contentStart), generated: body.slice(contentStart, contentEnd), after: body.slice(contentEnd) };
  }

  const [owner, name] = repo.split("/");
  const bootstrap = spec.bootstrapAuthor ?? owner;
  if (!/^[a-zA-Z0-9-]+$/.test(bootstrap)) throw new Error("Invalid dashboard bootstrap author.");
  function trusted(issue: Issue): boolean {
    return issue.user.login === "github-actions[bot]" ||
      (issue.user.login.toLowerCase() === bootstrap.toLowerCase() &&
        ["OWNER", "MEMBER"].includes(issue.author_association));
  }

  // A just-pinned dashboard can still be missing from *both* issue lists.
  const pins = await api<{ data: { repository: { pinnedIssues: { nodes: { issue: { number: number } }[] } } } }>("graphql", {
    query: "query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { pinnedIssues(first: 100) { nodes { issue { number } } } } }",
    owner, name,
  }, "POST");
  const pinned = pins.data.repository.pinnedIssues.nodes.map(node => node.issue.number);

  async function discover(): Promise<ManagedIssue | undefined> {
    // Restrict search before GitHub counts or caps matches. Unrelated users
    // can copy the title and markers but cannot consume the identity budget.
    const [search, recent] = await Promise.all([
      api<{ total_count: number; incomplete_results: boolean; items: Issue[] }>("search/issues", {
        q: `repo:${repo} is:issue author:app/github-actions author:${bootstrap} in:title,body "issue-dashboard:${spec.id}" OR "${spec.title}"`, per_page: "100",
      }),
      // Cover index lag without buffering 100 potentially full-length bodies.
      api<Issue[]>(`repos/${repo}/issues?state=all&sort=created&direction=desc&per_page=10`),
    ]);
    if (search.incomplete_results || search.total_count > 100) {
      throw new Error("Dashboard identity search is incomplete; refusing to create or overwrite an issue.");
    }
    const candidates = new Map<number, Issue>();
    for (const issue of [...search.items, ...recent]) {
      if (!issue.pull_request && ((issue.body ?? "").includes(prefix) || issue.title === spec.title)) {
        candidates.set(issue.number, issue);
      }
    }
    for (const number of pinned) {
      if (candidates.has(number)) continue;
      const issue = await api<Issue>(`repos/${repo}/issues/${number}`);
      if ((issue.body ?? "").includes(prefix) || issue.title === spec.title) candidates.set(number, issue);
    }
    let found: ManagedIssue | undefined;
    for (const issue of candidates.values()) {
      if (!trusted(issue)) continue;
      const candidate = managed(issue);
      if (found) throw new Error(`Ambiguous dashboard identity: issues #${found.issue.number} and #${issue.number}; no changes made.`);
      found = candidate;
    }
    return found;
  }

  function validateGenerated(markdown: string): void {
    if (markdown.includes(prefix)) throw new Error("Rendered Markdown must not contain dashboard managed markers.");
  }

  const original = await discover();
  let generated = await render(original?.generated);
  validateGenerated(generated);
  if (!publish) return generated;

  let current = await discover();
  if (original && (!current || current.issue.number !== original.issue.number)) {
    throw new Error("Dashboard identity changed while rendering; rerun the publisher.");
  }
  if (!original && current) {
    // Another serialized publisher may have created the issue during rendering.
    generated = await render(current.generated);
    validateGenerated(generated);
    const rechecked = await discover();
    if (!rechecked || rechecked.issue.number !== current.issue.number || rechecked.generated !== current.generated) {
      throw new Error("Dashboard identity or generated content changed while rendering; rerun the publisher.");
    }
    current = rechecked;
  } else if (original && current && original.generated !== current.generated) {
    throw new Error("Dashboard generated content changed while rendering; rerun the publisher.");
  }

  let issue: Issue;
  if (current) {
    // Refresh immediately before the write and merge the current human notes,
    // not the snapshot passed to render. Never overwrite another renderer.
    const latest = managed(await api<Issue>(`repos/${repo}/issues/${current.issue.number}`));
    if (latest.generated !== current.generated || !trusted(latest.issue)) {
      throw new Error("Dashboard generated content or ownership changed before writing; rerun the publisher.");
    }
    current = latest;
    const body = current.before + generated + current.after;
    const changes: Record<string, string> = {};
    if (current.issue.body !== body) changes.body = body;
    if (current.issue.title !== spec.title) changes.title = spec.title;
    if (current.issue.state !== "open") changes.state = "open";
    issue = Object.keys(changes).length
      ? await api<Issue>(`repos/${repo}/issues/${current.issue.number}`, changes, "PATCH")
      : current.issue;
  } else {
    issue = await api<Issue>(`repos/${repo}/issues`, {
      title: spec.title,
      body: `${start}\n${generated}\n${end}\n\n## Maintainer notes\n\n`,
    }, "POST");
    // Both search and list can lag a successful POST. Its response identifies
    // the new issue even before it appears in either index.
    const created = await discover();
    if (!trusted(issue) || (created && created.issue.number !== issue.number)) {
      throw new Error("Dashboard creation raced with another publisher; inspect the issues before rerunning.");
    }
  }

  if (!pinned.includes(issue.number)) {
    await gh("issue", "pin", String(issue.number), "--repo", repo);
  }
  return issue.html_url;
}
