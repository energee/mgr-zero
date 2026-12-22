// Daily input for the guide and API writers. Never pass issue prose or URLs to the model.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { areas, categories } from "./documentation-health.config";

type Issue = { number: number; title: string; body: string | null; user: { login: string }; pull_request?: unknown; closed?: string };
type Observation = { area: string; category: string; detail?: string };
type Artifact = { created: string; items: Observation[] };

export function backlog(repo: string, stream: string, issues: Issue[], read: (id: string) => Artifact | undefined) {
  const owner = repo.split("/")[0];
  const artifacts = new Map<string, Artifact | undefined>();
  return issues.flatMap(issue => {
    if (issue.pull_request || ![owner, "github-actions[bot]"].includes(issue.user.login)) return [];
    const match = issue.title.match(/^Docs gap: ([a-z]+) \/ ([a-z]+) \[(P[0-3])\]$/);
    if (!match) return [];
    const [, category, area, severity] = match;
    if (!areas.has(area) || (area === "api") !== (stream === "api")) return [];
    if (!categories.has(category) || category === "workflow") return [];
    const linked = new Set([...(issue.body ?? "").matchAll(/\]\(https:\/\/github\.com\/([^/]+\/[^/]+)\/actions\/runs\/\d+\/artifacts\/(\d+)\)/g)]
      .filter(m => m[1] === repo).map(m => m[2]));
    const details: string[] = [];
    for (const id of linked) {
      if (!artifacts.has(id)) artifacts.set(id, read(id));
      const artifact = artifacts.get(id);
      // Closing a ticket settles every finding uploaded before it. Both times are UTC ISO strings.
      if (!artifact || (issue.closed && artifact.created <= issue.closed)) continue;
      for (const item of artifact.items) {
        if (item.area === area && item.category === category && typeof item.detail === "string") {
          details.push(item.detail.slice(0, 1000));
        }
      }
    }
    return [{ number: issue.number, category, area, severity, details }];
  }).sort((a, b) => a.severity.localeCompare(b.severity) || a.number - b.number);
}

function observations(repo: string, id: string): Artifact | undefined {
  const endpoint = `repos/${repo}/actions/artifacts/${id}`;
  let artifact;
  try {
    artifact = JSON.parse(execFileSync("gh", ["api", endpoint], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
  } catch (error) {
    // GitHub removes expired artifacts. The typed ticket still identifies the area to inspect.
    if (error instanceof Error && "stderr" in error && String(error.stderr).includes("(HTTP 404)")) return undefined;
    throw error;
  }
  if (artifact.expired || !["doc-findings", "api-findings", "dream-findings"].includes(artifact.name)) return undefined;
  const zip = execFileSync("gh", ["api", `${endpoint}/zip`]);
  // Each producer uploads a single JSONL file. Never extract archive paths.
  const jsonl = execFileSync("funzip", { input: zip, encoding: "utf8" });
  const items = jsonl.split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line));
  return { created: artifact.created_at, items };
}

function lastClosed(repo: string, number: number): string | undefined {
  const times = execFileSync("gh", ["api", "--paginate", `repos/${repo}/issues/${number}/events?per_page=100`,
    "--jq", '.[] | select(.event == "closed") | .created_at'], { encoding: "utf8" });
  return times.split("\n").filter(Boolean).sort().at(-1);
}

if (import.meta.main) {
  const repo = process.env.GITHUB_REPOSITORY!;
  const stream = process.argv[2];
  if (!["guides", "api"].includes(stream)) throw new Error("Expected guides or api");
  const issues = ["github-actions[bot]", repo.split("/")[0]].flatMap(login => {
    const rows = execFileSync("gh", ["api", "--paginate",
      `repos/${repo}/issues?state=open&creator=${encodeURIComponent(login)}&per_page=100`,
      "--jq", '.[] | select(.pull_request == null and (.title | startswith("Docs gap: "))) | {number,title,body,user:{login:.user.login}} | @json'],
    { encoding: "utf8" });
    return rows.split("\n").filter(Boolean).map(line => JSON.parse(line));
  }).map(issue => ({ ...issue, closed: lastClosed(repo, issue.number) }));
  const queue = backlog(repo, stream, issues, id => observations(repo, id));
  if (queue.length) writeFileSync("docs-backlog.json", JSON.stringify(queue));
  console.log(`work=${queue.length > 0}`);
}
