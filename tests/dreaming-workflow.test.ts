import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// ponytail: yaml is already installed transitively (fumadocs); a real parser without a new dependency.
import { parse as load } from "yaml";

const read = (path: string) => readFileSync(path, "utf8");

type Workflow = {
  jobs: Record<"maintain" | "publish", { steps: { name?: string; run?: string; env?: Record<string, string> }[] }>;
};
const workflow = load(read(".github/workflows/dreaming.yml")) as Workflow;
const validation = workflow.jobs.maintain.steps.find((step) => step.name === "Validate dream changes")!.run!;
const publication = workflow.jobs.publish.steps.find((step) => step.name === "Publish dream pull request")!.run!;
const windowStep = workflow.jobs.maintain.steps.find((step) => step.name === "Find the accepted and checked windows")!.run!;
const preparation = workflow.jobs.maintain.steps.find((step) => step.name === "Prepare cumulative dream documents")!;
// Exercise the real trust boundary, stopping before authenticated remote publication.
const publishShell = publication.slice(publication.indexOf("git fetch"), publication.indexOf('body="'));
const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (key.startsWith("GIT_")) delete env[key];
}

function git(cwd: string, ...args: string[]) {
  const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

function checkBundle(
  edit: (repo: string) => void,
  check: (result: { published: SpawnSyncReturns<string>; publisher: string; base: string }) => void,
  advanceDev = false,
) {
  const root = mkdtempSync(join(tmpdir(), "dream-bundle-"));
  const producer = join(root, "producer");
  const publisher = join(root, "publisher");
  try {
    mkdirSync(join(producer, ".agents/agents"), { recursive: true });
    git(producer, "init", "-b", "dev");
    git(producer, "config", "user.name", "Fixture");
    git(producer, "config", "user.email", "fixture@example.invalid");
    git(producer, "config", "core.hooksPath", "/dev/null");
    writeFileSync(join(producer, "AGENTS.md"), "original\n");
    git(producer, "add", ".");
    git(producer, "commit", "-m", "trusted dev");
    const base = git(producer, "rev-parse", "HEAD");
    git(producer, "update-ref", "refs/remotes/origin/dev", base);
    git(root, "clone", producer, publisher);
    edit(producer);
    const validated = spawnSync("bash", ["-e", "-o", "pipefail", "-c", validation], {
      cwd: producer,
      env: { ...env, GITHUB_OUTPUT: join(root, "output"), RUNNER_TEMP: root, DREAM_SHA: "", DREAM_LOGIN: "Fixture", DREAM_EMAIL: "fixture@example.invalid" },
      encoding: "utf8",
    });
    expect(validated.status, validated.stderr).toBe(0);
    expect(read(join(root, "output"))).toContain("changed=true");
    if (advanceDev) {
      writeFileSync(join(publisher, "application.ts"), "new dev code\n");
      git(publisher, "add", ".");
      git(publisher, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "intervening dev");
      git(publisher, "update-ref", "refs/remotes/origin/dev", "HEAD");
    }
    const published = spawnSync("bash", ["-e", "-o", "pipefail", "-c", publishShell], {
      cwd: publisher,
      env: { ...env, RUNNER_TEMP: producer, TRUSTED_BASE: base, DREAM_LOGIN: "Fixture", DREAM_EMAIL: "fixture@example.invalid" },
      encoding: "utf8",
    });
    check({ published, publisher, base });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function runPublication(overrides: Record<string, string | undefined> = {}, script?: string) {
  const root = mkdtempSync(join(tmpdir(), "dream-publication-"));
  try {
    writeFileSync(join(root, "dream-paths"), `${overrides.PATH_CHANGED ?? ".agents/PROGRESS.md"}\0`);
    const stubs = `
      sleep() { :; }
      timeout() { shift; "$@"; }
      git() {
        if [ "$1" = rev-parse ]; then echo published-sha
        elif [ "$1" = push ]; then echo "PUSH $*" >&2
        fi
      }
      gh() {
        case "$1 $2" in
          "pr list")
            printf '[{"number":42,"baseRefName":"%s"}]' "$LIST_BASE" | jq -r "\${@: -1}" ;;
          "pr view")
            if [[ "$*" == *autoMergeRequest* ]]; then echo "$AUTO_MERGE"; return; fi
            n=$(( $(cat "$RUNNER_TEMP/views" 2>/dev/null || echo 0) + 1 ))
            echo "$n" > "$RUNNER_TEMP/views"
            base="$VIEW_BASE"
            [ "$n" -lt "\${RETARGET_ON:-99}" ] || base=main
            printf '{"state":"%s","baseRefName":"%s","headRefName":"dreaming/main","headRefOid":"%s"}' "$PR_STATE" "$base" "$PR_SHA" | jq -r "\${@: -1}" ;;
          "api "*)
            echo "CI_LOOKUP $*" >&2
            n=$(( $(cat "$RUNNER_TEMP/lookups" 2>/dev/null || echo 0) + 1 ))
            echo "$n" > "$RUNNER_TEMP/lookups"
            [ "$n" -lt "\${CI_READY_ON:-1}" ] || echo 123 ;;
          "run watch")
            echo "WATCH $*" >&2
            return "$CHECK_EXIT" ;;
          "run view")
            printf '{"headSha":"%s","workflowName":"%s","event":"pull_request","jobs":[{"name":"test","conclusion":"%s"}]}' "$CI_SHA" "$CHECK_WORKFLOW" "$CHECK_STATE" | jq -r "\${@: -1}" ;;
          "pr edit"|"pr create"|"pr merge") echo "WRITE $*" >&2 ;;
          *) return 2 ;;
        esac
      }
    `;
    const helpers = publication.slice(0, publication.indexOf("current_pr="));
    return spawnSync("bash", ["-e", "-o", "pipefail", "-c", stubs + (script ?? helpers + publication.slice(publication.indexOf('body="')))], {
      env: {
        ...env, RUNNER_TEMP: root, GITHUB_OUTPUT: join(root, "output"),
        EXPECTED_PR: "42", EXPECTED_SHA: "old-sha", REBUILT: "false",
        LIST_BASE: "dev", VIEW_BASE: "dev", PR_STATE: "OPEN", PR_SHA: "published-sha",
        AUTO_MERGE: "false", GITHUB_REPOSITORY: "test/repo", CI_SHA: "published-sha",
        CHECK_EXIT: "0", CHECK_WORKFLOW: "ci", CHECK_STATE: "success", ...overrides,
      },
      encoding: "utf8",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** Runs the window step on a dev where a dream PR was squash-merged after the commits in `mergedWhileOpen`. `lookup` replaces the head GitHub reports the dream read. */
function dreamWindow(mergedWhileOpen: string[], lookup?: string) {
  const root = mkdtempSync(join(tmpdir(), "dream-window-"));
  const output = join(root, "output");
  writeFileSync(output, ""); // The runner creates it too, so a step that fails early leaves it empty.
  try {
    const repo = join(root, "repo");
    mkdirSync(repo);
    git(repo, "init", "-b", "dev");
    const commit = (message: string) => {
      git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "core.hooksPath=/dev/null", "commit", "--allow-empty", "-m", message);
      return git(repo, "rev-parse", "HEAD");
    };
    const dreamed = commit("the dev head the dream read");
    for (const message of mergedWhileOpen) commit(message);
    const head = commit("dream: agent doc maintenance (#42)");
    git(repo, "update-ref", "refs/remotes/origin/dev", head);
    const stubs = `
      gh() {
        case "$1 $2" in
          "pr list") echo '[{"commits":[{"oid":"dream-commit"},{"oid":"later-commit"}]}]' | jq -r "\${@: -1}" ;;
          "api repos/test/repo/commits/dream-commit") echo '{"parents":[{"sha":"${lookup ?? dreamed}"}]}' | jq -r "\${@: -1}" ;;
          *) return 2 ;;
        esac
      }
    `;
    const result = spawnSync("bash", ["-e", "-o", "pipefail", "-c", stubs + windowStep], {
      cwd: repo, env: { ...env, GITHUB_OUTPUT: output, GITHUB_REPOSITORY: "test/repo" }, encoding: "utf8",
    });
    return { result, dreamed, head, output: Object.fromEntries(readFileSync(output, "utf8").trim().split("\n").map((line) => line.split("="))) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("dreaming workflow", () => {
  it("is valid YAML (a column-0 line inside a `run: |` block once broke the file)", () => {
    for (const file of [".github/workflows/dreaming.yml", ".github/workflows/documentation-agent.yml"]) {
      expect(() => load(read(file))).not.toThrow();
    }
  });

  it("runs only from dev and leaves publication to the deterministic job", () => {
    const source = read(".github/workflows/dreaming.yml");

    expect(source).not.toMatch(/^  push:/m);
    expect(source).toContain("if: github.ref == 'refs/heads/dev'");
    expect(source).not.toContain("origin/main");
    expect(source).not.toContain("ref: main");
    expect(publication).toContain("gh pr create --base dev --head dreaming/main");
    const modelArgs = source.match(/claude_args: '([^']+)'/)?.[1] ?? "";
    expect(modelArgs).not.toMatch(/git (add|commit|checkout|push)|gh pr (create|edit)/);
    expect(modelArgs).toContain('--disallowedTools "Bash(git:*)"');
    expect(modelArgs).toContain("--permission-mode dontAsk");
    expect(read(".agents/agents/dreaming.md")).not.toContain("## Publish");
  });

  it("dreams on the recorded dev head when no dream PR is open", () => {
    // Checkout pins github.sha, which lags origin/dev when dev moves while the run queues;
    // the publish ancestry check against the recorded head would then reject the bundle.
    expect(preparation.env?.DEV_HEAD).toBe("${{ steps.window.outputs.head }}");
    expect(preparation.run).toMatch(/else\n(\s+#.*\n)*\s+git checkout -B dreaming\/main "\$DEV_HEAD"\nfi/);
  });

  it("lets the validate step accept every file the mechanical TODO step writes", () => {
    // The script runs before validation; a path missing here fails every run that moves an item.
    const written = [...read("scripts/pr-directives.ts").matchAll(/writeFileSync\("([^"]+)"/g)].map((m) => m[1]);
    const allowlist = read(".github/workflows/dreaming.yml").match(/case "\$path" in\n\s+(\S+)\) ;;/)?.[1].split("|") ?? [];

    expect(written).toEqual(expect.arrayContaining(["TODO.md", ".agents/PROGRESS.md"]));
    for (const path of written) expect(allowlist).toContain(path);
  });

  it("recovers from a conflicting dreaming/main without a silent rebuild", () => {
    const workflow = read(".github/workflows/dreaming.yml");

    // `git merge --abort` fails under set -e when the merge never started.
    expect(workflow).toContain("git merge --abort || true");
    expect(workflow).toContain("::warning::dreaming/main no longer merges");
    expect(workflow).toContain("rebuilt=$rebuilt");
    expect(workflow).toContain('REBUILT: ${{ needs.maintain.outputs.rebuilt }}');
  });

  it("only overwrites the dreaming/main head that maintain observed", () => {
    const workflow = read(".github/workflows/dreaming.yml");

    expect(workflow).toContain("dream_sha=$(git rev-parse -q --verify origin/dreaming/main || true)");
    expect(workflow).toContain('EXPECTED_SHA: ${{ needs.maintain.outputs.dream_sha }}');
    expect(workflow).toContain(
      'git push --force-with-lease="refs/heads/dreaming/main:${EXPECTED_SHA}" origin dreaming/main'
    );
    expect(workflow).not.toMatch(/git push (-f|--force) origin dreaming\/main/);
  });

  // The watchdog filed "Dreaming stale" four times in five weeks because a finished dream
  // waited on a person. Logs merge themselves once CI passes; a dream that touches the
  // rules agents follow (AGENTS.md, agent definitions, ARCHITECTURE.md) still waits.
  it("merges a log-only dream by itself and keeps rule changes for a person", () => {
    const logs = publication.match(/logs_only=true\n\s*while[\s\S]*?case "\$path" in\n\s+(\S+)\) ;;/)?.[1].split("|");

    expect(logs?.sort()).toEqual([".agents/DRIFT.md", ".agents/MEMORY.md", ".agents/PROGRESS.md", "TODO.md"]);
    expect(publication).toContain('gh pr merge "$pr" --squash --match-head-commit "$published_sha"');
    expect(publication).not.toContain(" --auto ");
    // A PR armed by an earlier log-only run must be disarmed when a later run adds a rule change.
    expect(publication).toContain('gh pr merge "$pr" --disable-auto');
  });

  it("refuses old main PRs before preparing or publishing their shared head", () => {
    const prepareGuard = preparation.run!.slice(0, preparation.run!.indexOf("dream_sha="));
    for (const script of [prepareGuard, undefined]) {
      const result = runPublication({ LIST_BASE: "main" }, script);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("targeting a branch other than dev");
      expect(result.stderr).not.toMatch(/PUSH|WRITE/);
    }
  });

  it.each([
    { VIEW_BASE: "main" },
    { PR_STATE: "CLOSED" },
  ])("refuses stale PR metadata before pushing: %j", (overrides) => {
    const result = runPublication(overrides);
    expect(result.status).not.toBe(0);
    expect(result.stderr).not.toMatch(/PUSH|WRITE/);
  });

  it.each([
    { CHECK_EXIT: "1" },
    { CHECK_STATE: "failure" },
    { CHECK_WORKFLOW: "untrusted" },
    { CI_SHA: "different-sha" },
    { CI_READY_ON: "31" },
    { RETARGET_ON: "2" },
    { PR_SHA: "different-sha" },
  ])("does not merge without successful CI and a fresh matching dev PR: %j", (overrides) => {
    const result = runPublication(overrides);
    expect(result.status).not.toBe(0);
    expect(result.stderr).not.toContain("WRITE pr merge");
  });

  it("waits for CI registration and success then squashes a log-only dev PR at its published head", () => {
    const result = runPublication({ CI_READY_ON: "3" });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr.match(/CI_LOOKUP/g)).toHaveLength(3);
    expect(result.stderr).toContain("WATCH run watch 123 --exit-status --interval 10");
    expect(result.stderr).toContain("WRITE pr merge 42 --squash --match-head-commit published-sha");
  });

  it("disarms rule-changing dreams instead of merging them", () => {
    const result = runPublication({ PATH_CHANGED: "AGENTS.md", AUTO_MERGE: "true" });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("WRITE pr merge 42 --disable-auto");
    expect(result.stderr).not.toContain("--squash");
    expect(result.stderr).not.toContain("CI_LOOKUP");
  });

  it("hardens the model job like the documentation agent", () => {
    const workflow = read(".github/workflows/dreaming.yml");
    const docsAgent = read(".github/workflows/documentation-agent.yml");
    const settings = JSON.parse(read(".github/claude-ci-settings.json")) as {
      permissions: { deny: string[] };
    };

    expect(docsAgent).toContain("settings: .github/claude-ci-settings.json");
    // The dream runs on a checked-out dreaming/main, so its deny list must come from dev.
    expect(workflow).toContain('git show origin/dev:.github/claude-ci-settings.json > "$RUNNER_TEMP/claude-ci-settings.json"');
    expect(workflow).toContain("settings: ${{ runner.temp }}/claude-ci-settings.json");
    for (const file of [workflow, docsAgent]) {
      expect(file).not.toContain('"deny"');
    }
    expect(settings.permissions.deny).toContain("Read(/home/runner/.ssh/**)");
    expect(settings.permissions.deny).toContain("Grep(**/*token*)");
    // CI agents check out the repo, so the local-dev Bash allowlist would apply to them too.
    const local = JSON.parse(read(".claude/settings.json")) as { permissions: { allow: string[] } };
    for (const rule of local.permissions.allow.filter((r) => r.startsWith("Bash("))) {
      expect(settings.permissions.deny).toContain(rule);
    }
    expect(workflow).toContain("persist-credentials: false");
    expect(workflow).toContain("show_full_output: false");
    expect(workflow).not.toContain("id-token: write");
    expect(workflow).toMatch(
      /name: Run dream[\s\S]*?GH_TOKEN: \$\{\{ github\.token \}\}[\s\S]*?name: Validate dream changes/
    );
  });

  it("dreams the PRs that merged while the last dream was open", () => {
    const { result, dreamed, head, output } = dreamWindow(["Merged while the dream PR was open (#43)"]);
    expect(result.status, result.stderr).toBe(0);
    expect(output).toEqual({ base: dreamed, head, new: "true" });
  });

  it("does not re-dream a window that holds only the dream itself", () => {
    expect(dreamWindow([]).output.new).toBe("false");
  });

  it.each(["", "f".repeat(40)])("fails instead of reporting an empty window when the dreamed head is unusable: %j", (lookup) => {
    const { result, output } = dreamWindow(["Unread (#43)"], lookup);
    expect(result.status).not.toBe(0);
    expect(output.new).toBeUndefined();
  });

  it("does not swallow bot identity lookups", () => {
    const workflow = read(".github/workflows/dreaming.yml");

    expect(workflow).toContain('id="$(gh api "users/${login}" --jq .id)"');
  });

  it("commits every dream commit, merges included, as the MGR GitHub App", () => {
    const workflow = read(".github/workflows/dreaming.yml");

    const jobs = load(workflow).jobs as Record<string, { steps: { uses?: string }[] }>;
    const appTokenSteps = Object.values(jobs).flatMap((job) => job.steps)
      .filter((step) => step.uses?.startsWith("actions/create-github-app-token@"));
    expect(appTokenSteps).toHaveLength(2);
    expect(workflow).toContain("permission-metadata: read");
    expect(workflow).not.toContain("github-actions[bot]");
    expect(workflow).not.toContain("--reset-author");
  });

  it("persists drift in a structured file the agent may prune", () => {
    const prompt = read(".agents/agents/dreaming.md");
    const architecture = read(".agents/ARCHITECTURE.md");
    const drift = read(".agents/DRIFT.md");
    const readme = read("README.md");
    const agents = read("AGENTS.md");

    expect(prompt).toContain(".agents/DRIFT.md");
    expect(prompt).toMatch(/digests[\s\S]{0,40}(if any|when present|may be\s+none)/i);
    expect(agents).toContain(".agents/DRIFT.md");
    expect(architecture).toContain("| `lib/chat/` |");
    // A contradiction the agent resolved is written where the fact belongs and
    // leaves the ledger; the pair is the invariant, not the filename. The
    // command table this once pinned to README is now the generated HTTP API
    // reference and README only links to it, so follow the content there.
    expect(read("content/docs/api/today.mdx")).toContain("`get_today`");
    expect(readme).toContain("/docs/api");
    expect(drift).not.toContain("`get_today`");
    for (const line of drift.split("\n").filter((l) => l.startsWith("-"))) {
      expect(line).toMatch(/^- \[ \] /);
    }
  });

  it("feeds recurring review and watchdog friction back into the agent docs", () => {
    const prompt = read(".agents/agents/dreaming.md");
    const workflow = read(".github/workflows/dreaming.yml");

    // gh issue is blocked for the model, so the workflow hands it the open watchdog issues.
    expect(workflow).toContain("Collect open watchdog issues");
    expect(workflow).toContain("WATCHDOG_ISSUES");
    expect(prompt).toContain("## Recurring friction");
    expect(prompt).toMatch(/gh pr view <n> --json reviews,comments/);
    expect(prompt).toMatch(/two or more/i);
  });

  it("summarizes repeat attempts and PRs without passing issue bodies to the dream", () => {
    const collect = workflow.jobs.maintain.steps.find(step => step.name === "Collect open watchdog issues")!.run!;
    const ticket = { number: 12, title: "Doc agent failing: documentation agent / pending corrections", comments: [],
      body: "Private note\nPR #17: https://github.com/o/r/actions/runs/42/attempts/1\nPR #18: https://github.com/o/r/actions/runs/43/attempts/1" };
    const root = mkdtempSync(join(tmpdir(), "dream-watchdog-"));
    try {
      const output = join(root, "output");
      const result = spawnSync("bash", ["-e", "-c", `gh() { jq -r "\${@: -1}"; }\n${collect}`], {
        input: JSON.stringify([ticket]), encoding: "utf8", env: { ...env, GITHUB_OUTPUT: output },
      });
      expect(result.status, result.stderr).toBe(0);
      const summary = read(output);
      expect(summary).toContain("2 failed attempts");
      expect(summary).toContain("PR #17, PR #18");
      expect(summary).not.toMatch(/Private note|https:/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("captures only the trusted Git window without staging its evidence", () => {
    const repo = mkdtempSync(join(tmpdir(), "dream-evidence-"));
    try {
      git(repo, "init", "-b", "main");
      git(repo, "config", "user.name", "Fixture");
      git(repo, "config", "user.email", "fixture@example.invalid");
      git(repo, "config", "core.hooksPath", "/dev/null");
      writeFileSync(join(repo, "AGENTS.md"), "original\n");
      git(repo, "add", ".");
      git(repo, "commit", "-m", "before the window");
      const base = git(repo, "rev-parse", "HEAD");
      writeFileSync(join(repo, "changed.md"), "new evidence\n");
      git(repo, "add", ".");
      git(repo, "commit", "-m", "inside the window");
      const head = git(repo, "rev-parse", "HEAD");
      const capture = workflow.jobs.maintain.steps.find((step) => step.name === "Capture trusted Git evidence")!.run!;
      const result = spawnSync("bash", ["-e", "-o", "pipefail", "-c", capture], {
        cwd: repo, env: { ...env, ACCEPTED_BASE: base, DEV_HEAD: head }, encoding: "utf8",
      });
      expect(result.status, result.stderr).toBe(0);
      const evidence = read(join(repo, ".git/dream-evidence.log"));
      expect(evidence).toContain(head);
      expect(evidence).not.toContain(base);
      expect(evidence).toContain("changed.md");
      git(repo, "add", "-A");
      expect(git(repo, "diff", "--cached", "--name-only")).toBe("");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("rejects a forbidden precommitted file hidden behind an allowed staged document", () => {
    checkBundle((repo) => {
      writeFileSync(join(repo, "application.ts"), "forbidden\n");
      git(repo, "add", ".");
      git(repo, "commit", "-m", "hidden forbidden change");
      writeFileSync(join(repo, "AGENTS.md"), "allowed staged doc\n");
    }, ({ published, publisher, base }) => {
      expect(published.status).toBe(1);
      expect(published.stdout?.toString()).toContain("Dream bundle changed forbidden path: application.ts");
      expect(git(publisher, "rev-parse", "HEAD")).toBe(base);
      expect(existsSync(join(publisher, "application.ts"))).toBe(false);
    });
  });

  it("does not publish forbidden content hidden in an intermediate producer commit", () => {
    checkBundle((repo) => {
      writeFileSync(join(repo, "application.ts"), "harmless private sentinel\n");
      git(repo, "add", ".");
      git(repo, "commit", "-m", "forbidden intermediate content");
      git(repo, "rm", "application.ts");
      git(repo, "commit", "-m", "remove intermediate content");
      writeFileSync(join(repo, "AGENTS.md"), "allowed curated document\n");
    }, ({ published, publisher, base }) => {
      expect(published.status, published.stderr?.toString()).toBe(0);
      expect(read(join(publisher, "AGENTS.md"))).toBe("allowed curated document\n");
      expect(git(publisher, "log", "--format=%H", `${base}..HEAD`, "--", "application.ts")).toBe("");
    });
  });

  it.each([false, true])("accepts the exact allowed tree with intervening dev=%s", (advanceDev) => {
    checkBundle((repo) => {
      writeFileSync(join(repo, ".agents/agents/example.md"), "allowed agent instructions\n");
      writeFileSync(join(repo, "AGENTS.md"), "curated\n");
    }, ({ published, publisher, base }) => {
      expect(published.status, published.stderr?.toString()).toBe(0);
      expect(read(join(publisher, "AGENTS.md"))).toBe("curated\n");
      expect(git(publisher, "diff", "--name-only", base, "HEAD")).toBe(".agents/agents/example.md\nAGENTS.md");
    }, advanceDev);
  });

  it("rejects a bundle without the recorded trusted ancestor", () => {
    checkBundle((repo) => {
      git(repo, "checkout", "--orphan", "unrelated");
      git(repo, "commit", "-m", "unrelated root");
      writeFileSync(join(repo, "AGENTS.md"), "allowed staged doc\n");
    }, ({ published, publisher, base }) => {
      expect(published.status).toBe(1);
      expect(published.stdout?.toString()).toContain("does not descend from the recorded dev head");
      expect(git(publisher, "rev-parse", "HEAD")).toBe(base);
    });
  });

  it.each(["AGENTS.md", ".agents/agents/[ab].md"])("rejects a symlink masquerading as allowed Markdown: %s", (path) => {
    checkBundle((repo) => {
      if (existsSync(join(repo, path))) rmSync(join(repo, path));
      symlinkSync("/synthetic/forbidden-target", join(repo, path));
    }, ({ published, publisher, base }) => {
      expect(published.status).toBe(1);
      expect(git(publisher, "rev-parse", "HEAD")).toBe(base);
    });
  });

  it.each([".agents/agents/nested/forbidden.md", "forbidden\nAGENTS.md"])("rejects non-allowlisted path %j", (path) => {
    checkBundle((repo) => {
      mkdirSync(join(repo, ".agents/agents/nested"), { recursive: true });
      writeFileSync(join(repo, path), "forbidden\n");
      git(repo, "add", ".");
      git(repo, "commit", "-m", "hidden forbidden path");
      writeFileSync(join(repo, "AGENTS.md"), "allowed staged doc\n");
    }, ({ published, publisher, base }) => {
      expect(published.status).toBe(1);
      expect(published.stdout?.toString()).toContain("Dream bundle changed forbidden path:");
      expect(git(publisher, "rev-parse", "HEAD")).toBe(base);
    });
  });

  it("accepts deletion of an allowed document", () => {
    checkBundle((repo) => rmSync(join(repo, "AGENTS.md")), ({ published, publisher }) => {
      expect(published.status, published.stderr?.toString()).toBe(0);
      expect(existsSync(join(publisher, "AGENTS.md"))).toBe(false);
    });
  });

  it("integrates new documentation and reports gaps through a deterministic job", () => {
    const prompt = read(".agents/agents/dreaming.md");
    const source = read(".github/workflows/dreaming.yml");
    const jobs = (load(source) as { jobs: Record<string, { permissions: Record<string, string> }> }).jobs;

    expect(source).toContain("--diff-filter=A \"$ACCEPTED_BASE\" \"$DEV_HEAD\" -- '*.md' '*.mdx' > .git/dream-new-docs.txt");
    expect(prompt).toContain("## Integrate new and missed documentation");
    expect(prompt).toContain(".dream-findings.jsonl");
    expect(jobs.maintain.permissions.issues).toBe("read");
    expect(jobs.report.permissions.issues).toBe("write");
    expect(source).toContain('scripts/file-doc-findings.sh "$RUNNER_TEMP/dream-findings.jsonl"');
    expect(source).toContain("if: always() && needs.maintain.outputs.findings == 'true'");
    // Specs and plans stay read-only: dreaming links and reports, never rewrites
    // (dreaming-design §Scope; the API backlog plan is generated by docs:api).
    expect(source).not.toContain(".agents/superpowers");
  });

  it("keeps findings out of the dream", () => {
    checkBundle((repo) => {
      writeFileSync(join(repo, "AGENTS.md"), "linked\n");
      writeFileSync(join(repo, ".dream-findings.jsonl"), '{"category":"missing","area":"agents","severity":"P2"}\n');
    }, ({ published, publisher, base }) => {
      expect(published.status, published.stderr?.toString()).toBe(0);
      expect(git(publisher, "diff", "--name-only", base, "HEAD")).toBe("AGENTS.md");
    });
  });

  it("rejects a dream that edits a spec", () => {
    checkBundle((repo) => {
      mkdirSync(join(repo, ".agents/superpowers/specs"), { recursive: true });
      writeFileSync(join(repo, ".agents/superpowers/specs/a.md"), "rewritten\n");
      git(repo, "add", ".");
      git(repo, "commit", "-m", "hidden spec edit");
      writeFileSync(join(repo, "AGENTS.md"), "allowed staged doc\n");
    }, ({ published, publisher, base }) => {
      expect(published.status).toBe(1);
      expect(published.stdout?.toString()).toContain("Dream bundle changed forbidden path: .agents/superpowers/specs/a.md");
      expect(git(publisher, "rev-parse", "HEAD")).toBe(base);
    });
  });

  it("keeps the context a dream once pruned (PR #30, restored in PR #60)", () => {
    const prompt = read(".agents/agents/dreaming.md");
    const memory = read(".agents/MEMORY.md");
    const agents = read("AGENTS.md");

    expect(prompt).toContain("not a changelog");
    expect(prompt).toMatch(/already\s+protected by a regression test/);
    expect(memory).toMatch(/Chat notifications are staff-only/);
    expect(agents).toMatch(/^\| Chat notifications \(Slack today, provider-neutral design\) \|/m);
  });
});
