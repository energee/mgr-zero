// bun scripts/update-documentation-health.ts [--publish] — read-only by default.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { auditSteps, dashboard, maintenanceBranches, workflows } from "./documentation-health.config";
import { auditResult, guideCounts, isFullAudit, maintenanceWindow, renderHealth, type Job, type Maintenance, type Run, type Ticket } from "./documentation-health";
import { guideCoverage } from "./guide-coverage";
import { issueDashboard } from "./issue-dashboard";

const exec = promisify(execFile);
const repo = process.env.GITHUB_REPOSITORY ?? (await exec("gh", ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"])).stdout.trim();
const branch = process.env.DEFAULT_BRANCH ?? "dev";

async function api<T>(...args: string[]): Promise<T> {
  const { stdout } = await exec("gh", ["api", ...args], { maxBuffer: 16 * 1024 * 1024 });
  return JSON.parse(stdout);
}

async function trackedIssues() {
  const query = `query($q: String!, $endCursor: String) {
    search(query: $q, type: ISSUE, first: 100, after: $endCursor) {
      issueCount pageInfo { hasNextPage endCursor }
      nodes { ... on Issue { number title createdAt state
        timelineItems(last: 50, itemTypes: [CLOSED_EVENT, REOPENED_EVENT]) {
          pageInfo { hasPreviousPage }
          nodes { __typename ... on ClosedEvent { createdAt stateReason } ... on ReopenedEvent { createdAt } }
        }
      } }
    }
  }`;
  const pages = await api<{ data: { search: { issueCount: number; nodes: Ticket[] } } }[]>(
    "graphql", "--paginate", "--slurp", "-f", `query=${query}`, "-f",
    `q=repo:${repo} is:issue author:app/github-actions author:${repo.split("/")[0]} in:title "Docs gap" OR "Doc agent failing" OR "Dreaming stale"`,
  );
  const issues = pages.flatMap(p => p.data.search.nodes);
  if (issues.length !== pages[0].data.search.issueCount) throw new Error("Incomplete issue search; refusing to report partial counts");
  return issues;
}

// Read PRs directly: search can lag behind merges. Never accept matching fork branches.
async function maintenancePulls(head: string, state: "OPEN" | "MERGED", since: number): Promise<Maintenance[]> {
  const [owner, name] = repo.split("/");
  const query = `query($owner:String!, $name:String!, $head:String!, $base:String!, $state:PullRequestState!, $cursor:String) {
    repository(owner:$owner, name:$name) {
      pullRequests(headRefName:$head, baseRefName:$base, states:[$state], orderBy:{field:UPDATED_AT,direction:DESC}, first:25, after:$cursor) {
        pageInfo { hasNextPage endCursor }
        nodes { number state isDraft mergedAt updatedAt changedFiles headRefName headRepository { nameWithOwner } mergeCommit { oid }
          files(first: 100) { nodes { path additions deletions } }
        }
      }
    }
  }`;
  type Pull = Maintenance & { updatedAt: string; changedFiles: number };
  type Page = { nodes: Pull[]; pageInfo: { hasNextPage: boolean; endCursor: string } };
  const selected: Pull[] = [];
  let cursor = "";
  for (;;) {
    const { data } = await api<{ data: { repository: { pullRequests: Page } } }>("graphql", "-f", `query=${query}`,
      "-f", `owner=${owner}`, "-f", `name=${name}`, "-f", `head=${head}`, "-f", `base=${branch}`, "-f", `state=${state}`,
      ...(cursor ? ["-f", `cursor=${cursor}`] : []));
    const page = data.repository.pullRequests;
    selected.push(...page.nodes.filter(p => p.headRepository?.nameWithOwner.toLowerCase() === repo.toLowerCase()
      && (state === "OPEN" || (p.mergedAt !== null && Date.parse(p.mergedAt) > since))));
    if (!page.pageInfo.hasNextPage || (state === "MERGED" && Date.parse(page.nodes[page.nodes.length - 1].updatedAt) <= since)) break;
    cursor = page.pageInfo.endCursor;
  }
  return Promise.all(selected.map(async pr => {
    if (pr.files?.nodes.length === pr.changedFiles) return pr;
    const pages = await api<{ filename: string; additions: number; deletions: number }[][]>(
      `repos/${repo}/pulls/${pr.number}/files?per_page=100`, "--paginate", "--slurp");
    const files = pages.flat();
    if (files.length !== pr.changedFiles) throw new Error("Incomplete maintenance PR diff; refusing to report partial document changes");
    return { ...pr, files: { nodes: files.map(file => ({ path: file.filename, additions: file.additions, deletions: file.deletions })) } };
  }));
}

// Select a single job by ID, not a moving branch or an earlier run attempt.
// Logs can expire independently of job metadata. Never print a log or CLI error
// that embeds its contents; the two optional meters stay unknown in that case.
async function latestGuideCounts(job: Job) {
  const log = await exec("gh", ["run", "view", "--repo", repo, "--job", String(job.id), "--log"],
    { maxBuffer: 8 * 1024 * 1024, timeout: 30_000 }).catch(() => {
    console.warn("Latest guide verification log unavailable. Reporting unknown comparison and review counts.");
  });
  if (log) return guideCounts(job.steps ?? [], log.stdout);
}

async function collect(previous?: string) {
  const now = Date.now();
  const { start } = maintenanceWindow(previous, now);
  const tickets = trackedIssues();
  const maintenance = Promise.all([...maintenanceBranches.keys()].flatMap(head =>
    (["OPEN", "MERGED"] as const).map(state => maintenancePulls(head, state, start))));
  const actions = `repos/${repo}/actions`;
  const runPath = (file: string) => `${actions}/workflows/${file}/runs?exclude_pull_requests=true`;
  const latest = Promise.all(Object.entries(workflows).map(async ([key, workflow]) => {
    const { workflow_runs } = await api<{ workflow_runs: Run[] }>(`${runPath(workflow.file)}&per_page=1`);
    return [key, workflow_runs[0]] as const;
  }));
  // PR run head_sha is the feature branch, not the merge that maintain checks out.
  // Only full audits on the default branch provide an unambiguous audited SHA.
  const streams = Object.keys(auditSteps) as (keyof typeof auditSteps)[];
  const audits = Promise.all(streams.map(async source => {
    const start = new Date(now - 30 * 86400000).toISOString().slice(0, 10);
    const path = `${runPath(workflows[source].file)}&branch=${encodeURIComponent(branch)}&created=%3E%3D${start}`;
    const results = [];
    for (const event of ["schedule", "workflow_dispatch"]) {
      const pages = await api<{ total_count: number; workflow_runs: Run[] }[]>(`${path}&event=${event}&per_page=100`, "--paginate", "--slurp");
      const runs = pages.flatMap(p => p.workflow_runs);
      if (runs.length !== pages[0].total_count) throw new Error("Incomplete audit run history");
      for (const run of runs.filter(isFullAudit)) {
        if (Date.parse(run.created_at) <= now - 30 * 86400000) continue;
        const { jobs } = await api<{ jobs: Job[] }>(`${actions}/runs/${run.id}/jobs?per_page=100`);
        results.push({ ...run, source, jobs, result: auditResult(source, run.conclusion, jobs) });
      }
    }
    return results;
  }));
  const [issues, prs, runs, history] = await Promise.all([tickets, maintenance, latest, audits]);
  const fullRuns = history.flat();
  const guide = fullRuns.filter(a => a.source === "guides")
    .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id)[0];
  const job = guide?.jobs.find(j => j.name === "maintain");
  const counts = guide?.status === "completed" && job?.id && job.conclusion !== "skipped" ? await latestGuideCounts(job) : undefined;
  return renderHealth({ repo, now, tickets: issues, maintenance: prs.flat(), coverage: guideCoverage(),
    runs: Object.fromEntries(runs), audits: fullRuns, guideCounts: counts }, previous);
}

console.log(await issueDashboard(repo, dashboard, collect, process.argv.includes("--publish")));
