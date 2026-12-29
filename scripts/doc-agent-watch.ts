// Run from the trusted default branch. Only Actions metadata determines the issue identity.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import type { Job } from "./documentation-health";
import { accuracySteps, auditStages, auditSteps, docAlertTitle, type DocCause, heldBackCheck, workflows } from "./documentation-health.config";

type Run = { path: string; conclusion: string; run_attempt: number; html_url: string; updated_at: string; display_title: string };
type Issue = { number: number; title: string; body: string | null; state: string; updated_at: string; closed_at: string | null };

const writers = [auditSteps.guides[0], auditSteps.api[0], "Run dream"];
const validation = new Set(["Validate dream changes", ...auditStages.guides.validation, ...auditStages.guides.repair,
  ...auditStages.api.validation, ...auditStages.api.repair]);

function reviewStage(step: string, green: boolean): DocCause | undefined {
  // These validators exit successfully without checking anything on an empty draft.
  if (green && (step === auditSteps.api[1] || step === "Validate dream changes")) return;
  if (green && (step === "Save the maintained reference" || step === "Save dream bundle")) return "validation";
  if (step === heldBackCheck) return "held-back validation";
  if (step.startsWith("Carry forward pending ") || step.startsWith("Alert the watchdog about an unpublished ")) {
    // Prepare can succeed on dev alone while the rolling PR still conflicts.
    return green ? undefined : "pending corrections";
  }
  if (accuracySteps.includes(step)) return "accuracy";
  if (writers.includes(step)) return "writer";
  if (auditStages.guides.coverage.includes(step) || step.startsWith("Audit ")) return "audit";
  if (validation.has(step)) return "validation";
  return "maintenance";
}

function runCauses(jobs: Job[], green: boolean): Set<DocCause> {
  const causes = new Set<DocCause>();
  const outcomes = green ? ["success"] : ["failure", "timed_out"];
  for (const job of jobs) {
    if (!outcomes.includes(job.conclusion ?? "")) continue;
    if (green) causes.add("workflow");
    if (job.name === "publish") {
      // Dreaming can advance its marker without publishing a PR.
      if (green && !job.steps?.some(step => step.name.startsWith("Publish ") && step.conclusion === "success")) continue;
      causes.add("publication");
      if (green) causes.add("pending corrections");
    } else if (job.name === "report") {
      causes.add("report");
    } else if (job.name === "backlog / queue") {
      causes.add("backlog");
    } else if (job.name === "maintain") {
      let identified = false;
      for (const step of job.steps ?? []) {
        if (!outcomes.includes(step.conclusion ?? "")) continue;
        const cause = reviewStage(step.name, green);
        if (cause) causes.add(cause);
        identified = true;
      }
      if (green || !identified) causes.add("maintenance");
    }
  }
  // Startup failures and timeouts can arrive without job records.
  if (!green && !causes.size) causes.add("workflow");
  return causes;
}

export function incidentCommands(run: Run, jobs: Job[], issues: Issue[]): string[][] {
  const agent = [workflows.guides, workflows.api, workflows.dreaming].find(w => run.path === `.github/workflows/${w.file}`);
  if (!agent) throw new Error("Unrecognized documentation workflow");
  const green = run.conclusion === "success";
  const url = `${run.html_url}/attempts/${run.run_attempt}`;
  const pr = run.display_title.match(/^Document (?:API )?changes from PR #(\d+)$/)?.[1];
  const commands: string[][] = [];
  for (const cause of runCauses(jobs, green)) {
    const title = docAlertTitle(agent.name, cause);
    const issue = issues.find(i => i.title === title);
    if (green) {
      if (issue?.state === "open" && issue.updated_at <= run.updated_at) {
        commands.push(["close", String(issue.number), "--comment", `**${cause}** recovered: ${url}. Check earlier runs for any unapplied patches.`]);
      }
      continue;
    }
    const evidence = `**${agent.name} / ${cause}**${pr ? ` for PR #${pr}` : ""} ended \`${run.conclusion}\`: ${url}`;
    if (!issue) {
      commands.push(["create", "--title", title, "--body", evidence]);
      continue;
    }
    if (issue.state === "closed") {
      if (issue.closed_at && issue.closed_at > run.updated_at) {
        console.log(`Issue #${issue.number} was closed after ${url}; not reopening.`);
        continue;
      }
      commands.push(["reopen", String(issue.number)]);
    }
    if (!issue.body?.includes(evidence + "\n") && !issue.body?.endsWith(evidence)) {
      commands.push(["edit", String(issue.number), "--body", `${issue.body ?? ""}\n\n${evidence}`]);
    }
  }
  return commands;
}

if (import.meta.main) {
  const { workflow_run: run } = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH!, "utf8"));
  const repo = `repos/${process.env.GITHUB_REPOSITORY}`;
  const options = { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 } as const;
  let jobs: Job[] = [];
  if (run.conclusion !== "startup_failure") {
    // GitHub can return an empty job list immediately after completion (#1699).
    for (let attempt = 0; attempt < 5; attempt++) {
      if (attempt) await delay(10_000);
      const path = `${repo}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`;
      jobs = JSON.parse(execFileSync("gh", ["api", path], options)).jobs;
      if (jobs.length) break;
    }
  }
  // List directly rather than relying on the search index to see a just-opened incident.
  const rows = execFileSync("gh", ["api", "--paginate", `${repo}/issues?state=all&creator=github-actions%5Bbot%5D&per_page=100`, "--jq",
    '.[] | select(.pull_request == null and (.title | startswith("Doc agent failing: "))) | {number,title,state,updated_at,closed_at,body} | @json'], options);
  const issues = rows.split("\n").filter(Boolean).map(row => JSON.parse(row));
  for (const command of incidentCommands(run, jobs, issues)) {
    execFileSync("gh", ["issue", ...command], { stdio: "inherit" });
  }
}
