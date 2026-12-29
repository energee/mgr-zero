// tests/doc-agent-watch.test.ts — the doc agents fail loudly and re-audit on a clock.
// Dreaming failed 13 days running (9/29–10/11) on one allowlist line and nobody saw it.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { parse as load } from "yaml";
import { incidentCommands } from "../scripts/doc-agent-watch";

const read = (path: string) => readFileSync(path, "utf8");
type Workflow = { on: Record<string, { workflows?: string[]; types?: string[] } | null>; jobs: Record<string, { if?: string; permissions?: Record<string, string>; steps?: { name?: string; run?: string; with?: Record<string, unknown> }[] }> };

describe("doc agent watch", () => {
  const source = read(".github/workflows/doc-agent-watch.yml");
  const watch = load(source) as Workflow;

  it("watches every doc workflow, and hosted jobs, by its exact name", () => {
    // hosted-jobs failed 20 runs in a row (404 on a stale production build) unnoticed.
    const names = ["dreaming", "documentation-agent", "http-api-agent", "hosted-jobs"].map((f) => (load(read(`.github/workflows/${f}.yml`)) as { name: string }).name);
    expect(watch.on.workflow_run?.workflows).toEqual(names);
    expect(watch.on.workflow_run?.types).toEqual(["completed"]);
  });

  it("opens an issue on a run that did not succeed, and when dreaming goes stale", () => {
    expect(watch.jobs["failed-run"].if).toContain('["failure","timed_out","startup_failure"]');
    expect(watch.on).toHaveProperty("schedule");
    expect(source).toContain("--grep='^dream:'");
    expect(watch.jobs["failed-run"].permissions).toEqual({ issues: "write", actions: "read" });
    expect(watch.jobs["stale-dream"].permissions).toEqual({ contents: "read", issues: "write" });
  });

  function watches(job: string, name: string, event: string, headBranch: string, conclusion = job === "recovered" ? "success" : "failure"): boolean {
    const github = { event_name: "workflow_run", event: { workflow_run: { name, event, head_branch: headBranch, conclusion } } };
    return new Function("github", "contains", "fromJSON", `return ${watch.jobs[job].if}`)(
      github, (values: string[], value: string) => values.includes(value), JSON.parse,
    );
  }

  it("tracks dev audits and post-merge reviews, but not skips or unrelated dispatches", () => {
    for (const name of ["Dreaming", "Full guide audit", "Daily documentation triage"]) {
      expect(watches("doc-incidents", name, "schedule", "dev")).toBe(true);
      expect(watches("doc-incidents", name, "workflow_dispatch", "main")).toBe(false);
      expect(watches("doc-incidents", name, "workflow_dispatch", "feature")).toBe(false);
    }
    for (const name of ["Document changes from PR #2605", "Document API changes from PR #2605"]) {
      expect(watches("doc-incidents", name, "pull_request", "feature")).toBe(true);
      expect(watches("doc-incidents", name, "pull_request", "feature", "success")).toBe(true);
      expect(watches("doc-incidents", name, "pull_request", "feature", "skipped")).toBe(false);
      expect(watches("failed-run", name, "pull_request", "feature")).toBe(false);
    }
    expect(watches("doc-incidents", "hosted jobs", "schedule", "dev")).toBe(false);
  });

  it("refreshes health after incident reconciliation, not before it or after a healthy hosted job", () => {
    const health = load(read(".github/workflows/documentation-health.yml")) as Workflow;
    const title = (load(source)["run-name"] as string).trim().slice(3, -2);
    function refresh(name: string, conclusion: string) {
      const producer = { event_name: "workflow_run", event: { workflow_run: { name, conclusion } } };
      const display_title = new Function("github", `return ${title}`)(producer);
      const github = { ref: "refs/heads/dev", event_name: "workflow_run", event: {
        repository: { default_branch: "dev" }, workflow_run: { display_title, event: "workflow_run", conclusion: "success" },
      } };
      return new Function("github", "format", `return ${health.jobs.update.if}`)(github, () => github.ref);
    }
    expect(health.on.workflow_run?.workflows).toEqual(["doc agent watch"]);
    expect(refresh("Document changes from PR #123", "success")).toBe(true);
    expect(refresh("Full API audit", "failure")).toBe(true);
    expect(refresh("Dreaming", "success")).toBe(true);
    expect(refresh("Document changes from PR #123", "skipped")).toBe(false);
    expect(refresh("hosted jobs", "success")).toBe(false);
  });

  it.each(["failed-run", "recovered"])("tracks hosted %s on dev schedules and main dispatches", (job) => {
    expect(watches(job, "hosted jobs", "schedule", "dev")).toBe(true);
    expect(watches(job, "hosted jobs", "workflow_dispatch", "main")).toBe(true);
    expect(watches(job, "hosted jobs", "workflow_dispatch", "feature")).toBe(false);
  });

  it("checks stale dreams on dev without renaming the dreaming/main head", () => {
    const job = watch.jobs["stale-dream"];
    const checkout = job.steps!.find((step) => step.with?.["fetch-depth"] === 0)!;
    expect(checkout.with?.ref).toBe("dev");
    const script = job.steps!.find((step) => step.name === "Open an issue when no dream has landed for 3 days")!.run!;
    expect(script).toContain("git log origin/dev");
    expect(script).toContain('$dream..origin/dev');
    expect(script).toContain("PR targeting dev");
    expect(script).toContain("dreaming/main");
    expect(script).not.toContain("origin/main");
    expect(source).toContain("Dreaming stale: no dream on dev for 3+ days");
  });

  // Runs a job's step under bash with a fake gh and curl. The job lookup builds the run's
  // jobs from FAILED_JOBS and SUCCEEDED_JOBS and applies the step's real --jq
  // filter, only from call number JOBS_READY_ON (default 1), counted in COUNT_FILE.
  // curl prints its arguments and fails when CURL_FAILS is set.
  const runFailedRun = (env: Record<string, string>, job = "failed-run") => {
    const script = watch.jobs[job].steps![0].run!;
    const fakeGh = `
      sleep() { :; }
      curl() { echo "CURL $*"; [ -z "$CURL_FAILS" ]; }
      gh() {
        case "$1 $2" in
          "api --paginate")
            n=$(( $(cat "$COUNT_FILE" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$COUNT_FILE"
            if [ "$n" -ge "\${JOBS_READY_ON:-1}" ]; then
              { printf '%s\\n' "$FAILED_JOBS" | jq -R 'select(length > 0) | {name: ., conclusion: "failure"}'
                printf '%s\\n' "$SUCCEEDED_JOBS" | jq -R 'select(length > 0) | {name: ., conclusion: "success"}'; } | jq -s '{jobs: .}' | jq -r "\${@: -1}"
            fi ;;
          "issue list")
            if [[ "$*" == *"--state closed"* ]]; then if [[ "$*" == *"$CLOSED_TITLE"* ]]; then echo 1700; fi
            elif [[ "$*" == *"$EXISTING_TITLE"* ]]; then echo 1598; fi ;;
          "issue reopen") echo "REOPEN $*" ;;
          "issue create") echo "CREATE $*" ;;
          "issue comment") echo "COMMENT $*" ;;
          "issue close") echo "CLOSE $*" ;;
          *) return 2 ;;
        esac
      }
    `;
    const countFile = join(mkdtempSync(join(tmpdir(), "doc-agent-watch-")), "count");
    return spawnSync("bash", ["-e", "-c", fakeGh + script], {
      encoding: "utf8",
      env: { ...process.env, NAME: "hosted jobs", GH_REPO: "test/repo", RUN_ID: "42", URL: "https://example.test/run/42",
        CONCLUSION: "failure", FAILED_JOBS: "", SUCCEEDED_JOBS: "", EXISTING_TITLE: "none", CLOSED_TITLE: "none", COUNT_FILE: countFile,
        CURL_FAILS: "", MGR_URL: "https://mgr.example.test", ...env },
    });
  };

  describe("documentation incidents", () => {
    const run = {
      path: ".github/workflows/documentation-agent.yml", conclusion: "failure", run_attempt: 1,
      html_url: "https://github.com/org/repo/actions/runs/42", updated_at: "2026-12-28T17:35:37Z",
      display_title: "Document changes from PR #2605",
    };
    const green = { ...run, conclusion: "success" };
    const pending = { number: 2614, title: "Doc agent failing: documentation agent / pending corrections",
      state: "open", body: "Earlier run: https://github.com/org/repo/actions/runs/41", updated_at: "2026-12-28T16:00:00Z", closed_at: null };
    const accuracy = { ...pending, number: 100, title: "Doc agent failing: documentation agent / accuracy" };
    const failed = (name: string) => ({ name, conclusion: "failure" });
    const passed = (name: string) => ({ name, conclusion: "success" });
    const blocked = { ...failed("maintain"), steps: [failed("Alert the watchdog about an unpublished guide correction")] };

    it("groups blocked patches with carry-forward conflicts across PRs, retaining each run link once", () => {
      const old = { ...failed("maintain"), steps: [failed("Carry forward pending guide corrections")] };
      expect(incidentCommands(run, [old], [])[0]).toContain(pending.title);
      const repeat = incidentCommands(run, [blocked], [pending]);
      expect(repeat).toEqual([["edit", "2614", "--body", expect.stringContaining(pending.body)]]);
      expect(repeat[0][3]).toContain(`${run.html_url}/attempts/1`);
      expect(incidentCommands(run, [blocked], [{ ...pending, body: repeat[0][3] }])).toEqual([]);
      expect(repeat[0][3]).toContain("PR #2605");
    });

    it("reopens despite later issue edits, but does not replay a failure already closed", () => {
      const edited = { ...pending, state: "closed", closed_at: "2026-12-28T16:10:00Z", updated_at: "2026-12-28T18:00:00Z" };
      expect(incidentCommands(run, [blocked], [edited])).toEqual([
        ["reopen", "2614"], ["edit", "2614", "--body", expect.stringContaining(run.html_url)],
      ]);
      expect(incidentCommands(run, [blocked], [{ ...edited, closed_at: edited.updated_at }])).toEqual([]);
    });

    it("separates accuracy, guide and API incidents even for identically titled runs", () => {
      const review = { ...failed("maintain"), steps: [failed("Require verified final citations")] };
      expect(incidentCommands(run, [review], [pending])[0]).toContain(accuracy.title);
      const api = { ...run, path: ".github/workflows/http-api-agent.yml" };
      const conflict = { ...failed("maintain"), steps: [failed("Alert the watchdog about an unpublished API correction")] };
      expect(incidentCommands(api, [conflict], [pending])[0]).toContain("Doc agent failing: http api agent / pending corrections");
    });

    it("needs publication to clear a conflict, not a green review on dev alone or an empty queue", () => {
      const review = { ...passed("maintain"), steps: [passed("Carry forward pending guide corrections"), passed("Validate the generated guide")] };
      const skipped = { name: "publish", conclusion: "skipped" };
      expect(incidentCommands(green, [review, skipped], [pending, accuracy])).toEqual([]);
      expect(incidentCommands(green, [passed("backlog / queue")], [pending, accuracy])).toEqual([]);
      const publish = { ...passed("publish"), steps: [passed("Publish documentation pull request")] };
      expect(incidentCommands(green, [review, publish], [pending, accuracy])).toEqual([
        ["close", "2614", "--comment", expect.stringContaining(run.html_url)],
      ]);
    });

    it.each([
      ["http-api-agent", "http api agent", "Validate the maintained reference", "Save the maintained reference"],
      ["dreaming", "Dreaming", "Validate dream changes", "Save dream bundle"],
    ])("requires a changed document before declaring %s validation recovered", (file, name, validate, save) => {
      const success = { ...green, path: `.github/workflows/${file}.yml` };
      const incident = { ...pending, title: `Doc agent failing: ${name} / validation` };
      const steps = [passed(validate), { name: save, conclusion: "skipped" }];
      expect(incidentCommands(success, [{ ...passed("maintain"), steps }], [incident])).toEqual([]);
      steps[1] = passed(save);
      expect(incidentCommands(success, [{ ...passed("maintain"), steps }], [incident])[0][0]).toBe("close");
    });

    it("does not treat advancing the Dreaming marker as publishing a dream", () => {
      const dream = { ...green, path: ".github/workflows/dreaming.yml" };
      const incident = { ...pending, title: "Doc agent failing: Dreaming / publication" };
      const steps = [{ name: "Publish dream pull request", conclusion: "skipped" }, passed("Advance the last-checked marker")];
      expect(incidentCommands(dream, [{ ...passed("publish"), steps }], [incident])).toEqual([]);
      steps[0].conclusion = "success";
      expect(incidentCommands(dream, [{ ...passed("publish"), steps }], [incident])[0][0]).toBe("close");
    });

    it("does not clear a failed held-back validation on the ordinary guide checks", () => {
      const recheck = "Recheck the guide without held-back changes";
      const incident = { ...pending, title: "Doc agent failing: documentation agent / held-back validation" };
      expect(incidentCommands(run, [{ ...failed("maintain"), steps: [failed(recheck)] }], [])[0]).toContain(incident.title);
      const steps = [passed("Validate the generated guide"), { name: recheck, conclusion: "skipped" }];
      expect(incidentCommands(green, [{ ...passed("maintain"), steps }], [incident])).toEqual([]);
      steps[1] = passed(recheck);
      expect(incidentCommands(green, [{ ...passed("maintain"), steps }], [incident])[0][0]).toBe("close");
    });

    it("closes only a checked cause, not a newer incident or a legacy PR-specific review", () => {
      const checked = { ...passed("maintain"), steps: [passed("Verify guide accuracy evidence")] };
      const legacy = { ...accuracy, number: 2598, title: "Doc agent failing: Document changes from PR #2577" };
      expect(incidentCommands(green, [checked], [pending, legacy, accuracy])).toEqual([
        ["close", "100", "--comment", expect.stringContaining(run.html_url)],
      ]);
      expect(incidentCommands(green, [checked], [{ ...accuracy, updated_at: "2026-12-28T19:00:00Z" }])).toEqual([]);
      expect(incidentCommands(run, [checked, failed("report")], [accuracy])).toEqual([
        ["create", "--title", "Doc agent failing: documentation agent / report", "--body", expect.any(String)],
      ]);
    });

    it("reopens a Dreaming startup incident without job records and closes it on recovery", () => {
      const dream = { ...run, path: ".github/workflows/dreaming.yml", conclusion: "startup_failure" };
      const issue = { ...pending, title: "Doc agent failing: Dreaming / workflow", state: "closed", closed_at: pending.updated_at };
      expect(incidentCommands(dream, [], [issue])[0][0]).toBe("reopen");
      expect(incidentCommands({ ...dream, conclusion: "success" }, [passed("maintain")], [{ ...issue, state: "open" }])[0][0]).toBe("close");
    });
  });

  it("alerts for a different failed hosted worker while leaving repeat failures quiet", () => {
    const result = runFailedRun({ FAILED_JOBS: "order-email\nretention", EXISTING_TITLE: "Hosted job failing: order-email" });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("hosted job order-email issue #1598 already open; not commenting");
    expect(result.stdout).toContain("CREATE issue create --title Hosted job failing: retention");
    expect(result.stdout).not.toContain("COMMENT");
  });

  it("retries an empty job list before naming a hosted failure", () => {
    // #1699: the job list was empty just after the run completed, so an
    // order-email 401 was filed as "workflow startup".
    const raced = runFailedRun({ FAILED_JOBS: "order-email", JOBS_READY_ON: "3" });
    expect(raced.status).toBe(0);
    expect(raced.stdout).toContain("CREATE issue create --title Hosted job failing: order-email");
    const empty = runFailedRun({});
    expect(empty.status).toBe(0);
    expect(empty.stdout).toContain("CREATE issue create --title Hosted job failing: hosted jobs");
    expect(empty.stdout).not.toContain("workflow startup");
  });

  it("labels only a startup_failure run as workflow startup", () => {
    const result = runFailedRun({ CONCLUSION: "startup_failure" });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("CREATE issue create --title Hosted job failing: workflow startup");
  });

  it("labels an order-email failure high severity, since customers wait on it", () => {
    // order-email returned 401 for 19 days (#1700) behind an unlabeled issue.
    const email = runFailedRun({ FAILED_JOBS: "order-email" });
    expect(email.stdout).toContain("CREATE issue create --title Hosted job failing: order-email --body");
    expect(email.stdout).toMatch(/--label severity: high\n/);
    const retention = runFailedRun({ FAILED_JOBS: "retention" });
    expect(retention.stdout).not.toContain("--label");
  });

  it("reopens a hosted job's closed issue instead of filing another when it fails again", () => {
    // A flapping job keeps one thread, so its diagnosis notes stay in one place (#1700).
    const result = runFailedRun({ FAILED_JOBS: "order-email", CLOSED_TITLE: "Hosted job failing: order-email" });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("REOPEN issue reopen 1700 --comment");
    expect(result.stdout).not.toContain("CREATE");
  });

  it("closes a hosted job's failure issue when that job succeeds, even while another job fails", () => {
    // #1895 and #1915 stayed open weeks after their one failure. During #1700
    // order-email failed every run, so no run as a whole succeeded for 19 days.
    expect(watch.jobs.recovered.if).toContain("github.event.workflow_run.name == 'hosted jobs'");
    expect(watch.jobs.recovered.if).toContain('["success","failure","timed_out"]');
    expect(watch.jobs.recovered.permissions).toEqual({ issues: "write", actions: "read" });
    const mixed = runFailedRun({ FAILED_JOBS: "order-email", SUCCEEDED_JOBS: "retention", EXISTING_TITLE: "Hosted job failing: retention" }, "recovered");
    expect(mixed.status).toBe(0);
    expect(mixed.stdout).toContain("CLOSE issue close 1598 --comment");
    expect(mixed.stdout.match(/CLOSE/g)).toHaveLength(1);
    const stillFailing = runFailedRun({ FAILED_JOBS: "retention", SUCCEEDED_JOBS: "order-email", EXISTING_TITLE: "Hosted job failing: retention" }, "recovered");
    expect(stillFailing.stdout).not.toContain("CLOSE");
  });

  it("retries an empty job list before deciding nothing recovered", () => {
    const raced = runFailedRun({ SUCCEEDED_JOBS: "retention", EXISTING_TITLE: "Hosted job failing: retention", JOBS_READY_ON: "3" }, "recovered");
    expect(raced.status).toBe(0);
    expect(raced.stdout).toContain("CLOSE issue close 1598");
  });

  it("closes the catch-all titles only when the whole run succeeds", () => {
    // "workflow startup" and "hosted jobs" name no job, so only a green run clears them.
    for (const title of ["workflow startup", "hosted jobs"]) {
      const green = runFailedRun({ CONCLUSION: "success", SUCCEEDED_JOBS: "order-email", EXISTING_TITLE: `Hosted job failing: ${title}` }, "recovered");
      expect(green.stdout).toContain("CLOSE issue close 1598");
      const red = runFailedRun({ FAILED_JOBS: "retention", SUCCEEDED_JOBS: "order-email", EXISTING_TITLE: `Hosted job failing: ${title}` }, "recovered");
      expect(red.stdout).not.toContain("CLOSE");
    }
  });

  describe("production deploy", () => {
    // Every merge to main deploys production, and nothing checked that it worked.
    const title = "Production deploy failing";
    const deploy = (env: Record<string, string>) => runFailedRun({ URL: "https://deploy.example.test", SHA: "abc123", DESCRIPTION: "", ...env }, "production-deploy");

    it("runs only on a production deployment status that finished, and the other jobs never do", () => {
      const job = watch.jobs["production-deploy"];
      expect(watch.on).toHaveProperty("deployment_status");
      expect(job.if).toContain("github.event_name == 'deployment_status'");
      // Vercel names the environment "Production" and also posts "inactive" when a deploy is replaced.
      expect(job.if).toContain("github.event.deployment_status.environment == 'Production'");
      expect(job.if).toContain('["success","failure","error"]');
      expect(job.permissions).toEqual({ issues: "write" });
      expect(job.steps![0].run).not.toContain("${{");
      for (const [name, other] of Object.entries(watch.jobs)) {
        if (name !== "production-deploy") expect(other.if).toMatch(/github\.event_name == '(workflow_run|schedule)'/);
      }
    });

    it("opens a high-severity issue when the deploy fails, without requesting the site", () => {
      const result = deploy({ STATE: "failure", DESCRIPTION: "run npx vercel inspect dpl_x --logs" });
      expect(result.status).toBe(0);
      expect(result.stdout).toContain(`CREATE issue create --title ${title} --body`);
      expect(result.stdout).toContain("https://deploy.example.test");
      expect(result.stdout).toContain("vercel inspect dpl_x");
      expect(result.stdout).toMatch(/--label severity: high\n/);
      expect(result.stdout).not.toContain("CURL");
    });

    it("reopens the closed issue on an error, and comments on an open one", () => {
      const reopened = deploy({ STATE: "error", CLOSED_TITLE: title });
      expect(reopened.stdout).toContain("REOPEN issue reopen 1700 --comment");
      expect(reopened.stdout).not.toContain("CREATE");
      const repeated = deploy({ STATE: "failure", EXISTING_TITLE: title });
      expect(repeated.stdout).toContain("COMMENT issue comment 1598 --body");
      expect(repeated.stdout).not.toMatch(/CREATE|REOPEN/);
    });

    it("on success requests the live login page and closes the open issue", () => {
      const result = deploy({ STATE: "success", EXISTING_TITLE: title });
      expect(result.status).toBe(0);
      // --max-redirs 0 only refuses a redirect when --location follows it.
      expect(result.stdout).toMatch(/CURL .*--fail-with-body --location --max-redirs 0 .*https:\/\/mgr\.example\.test\/login\n/);
      expect(result.stdout).toContain("CLOSE issue close 1598 --comment");
      const quiet = deploy({ STATE: "success" });
      expect(quiet.stdout).not.toMatch(/CREATE|CLOSE|REOPEN|COMMENT/);
    });

    it("opens the issue when a successful deploy does not serve the login page", () => {
      const result = deploy({ STATE: "success", CURL_FAILS: "1" });
      expect(result.status).toBe(0);
      expect(result.stdout).toContain(`CREATE issue create --title ${title} --body`);
      expect(result.stdout).toContain("/login");
      expect(result.stdout).not.toContain("CLOSE");
    });

    it("fails rather than passing when MGR_URL is not configured", () => {
      const result = deploy({ STATE: "success", MGR_URL: "" });
      expect(result.status).not.toBe(0);
      expect(result.stdout).toContain("MGR_URL repository variable is required");
    });
  });

  it("keeps weekly audits independent of a successful daily triage", () => {
    for (const file of ["documentation-agent", "http-api-agent"]) {
      const text = read(`.github/workflows/${file}.yml`);
      const workflow = load(text) as Workflow;
      expect(workflow.on).toHaveProperty("schedule");
      expect(workflow.jobs.maintain.if).toContain("github.event_name == 'schedule'");
    }
    // CI-only merges skip the API agent the way DOCS: none skips the guide agent.
    const api = load(read(".github/workflows/http-api-agent.yml")) as Workflow;
    expect(api.jobs.maintain.if).toContain("!contains(github.event.pull_request.body, 'API: none')");
  });
});

describe("pull request template", () => {
  const template = read(".github/pull_request_template.md");

  it("prompts for the lines dreaming and the doc agents read", () => {
    expect(template).toContain("## Durable decisions (for the dreaming log)");
    for (const prompt of ["`TO` + `DO: <exact TODO.md item text>`", "`DOCS` + `: none`", "`API` + `: none`"]) expect(template).toContain(prompt);
  });

  it("prompts for a closing keyword so a finished issue closes on merge", () => {
    // Seven register PRs merged with their issues left open (#942–#975).
    expect(template).toMatch(/^Closes #$/m);
  });

  it("never carries a live directive, which would fire on every PR left unedited", () => {
    // pr-directives matches ^TODO: lines; the workflows match the substrings below.
    expect(template).not.toMatch(/^TODO:/m);
    expect(template).not.toContain("DOCS: none");
    expect(template).not.toContain("API: none");
  });
});
