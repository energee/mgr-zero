// tests/workflow-contract.test.ts — preserves the production-readiness workflow fixes merged in PRs #21 and #22.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, matchesGlob, resolve } from "node:path";
import { configDefaults } from "vitest/config";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const INVITE_TEST = "tests/commands-invites.test.ts";

function readWorkflow(name: string) {
  return readFileSync(resolve(__dirname, "..", ".github", "workflows", name), "utf8");
}

function readActionField(workflow: string, action: string, field: string) {
  const actionPattern = new RegExp(
    `^( {8})uses: ${action.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}@[^\\s]+(?:\\s+#.*)?\\s*$`,
    "m"
  );
  const step = workflow
    .split(/(?=^ {6}- (?:name|uses):)/m)
    .find((candidate) => actionPattern.test(candidate));

  if (!step) {
    throw new Error(`Could not find the active ${action} workflow step`);
  }

  const actionMatch = step.match(actionPattern);
  const actionIndent = actionMatch?.[1].length;

  if (actionIndent === undefined) {
    throw new Error(`Could not find the active ${action} workflow step`);
  }

  const lines = step.split(/\r?\n/);
  const withIndex = lines.findIndex((line) =>
    new RegExp(`^ {${actionIndent}}with:(?:\\s+#.*)?\\s*$`).test(line)
  );

  if (withIndex === -1) {
    throw new Error(`Could not find active ${field} for ${action}`);
  }
  const fieldPattern = new RegExp(
    `^ {${actionIndent + 2}}${field.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:\\s*(["'])([^\\n]*?)\\1(?:\\s+#.*)?\\s*$`
  );

  for (const line of lines.slice(withIndex + 1)) {
    const indent = line.match(/^ */)?.[0].length ?? 0;

    if (line.trim() && indent <= actionIndent) {
      break;
    }

    const match = line.match(fieldPattern);

    if (match) {
      return match[2];
    }
  }

  throw new Error(`Could not find active ${field} for ${action}`);
}

const ci = readWorkflow("ci.yml");
const review = readWorkflow("claude-code-review.yml");
const dreaming = readWorkflow("dreaming.yml");
const supabaseEnvMapper = readFileSync(resolve(__dirname, "..", "scripts", "supabase-env.mjs"), "utf8");
const vitestConfig = readFileSync(resolve(__dirname, "..", "vitest.config.mts"), "utf8");
const prePush = readFileSync(resolve(__dirname, "..", "scripts", "pre-push.sh"), "utf8");
const hook = readFileSync(resolve(__dirname, "..", ".githooks", "pre-push"), "utf8");

describe("workflow action field reader", () => {
  it("requires a direct scalar child of the action's with mapping", () => {
    const fieldNestedUnderEnv = `
jobs:
  test:
    steps:
      - name: Run Claude
        uses: anthropics/claude-code-action@v1
        with:
          prompt: 'real prompt'
        env:
          claude_args: 'nested value'
`;
    const fieldInComment = `
jobs:
  test:
    steps:
      - name: Run Claude
        uses: anthropics/claude-code-action@v1
        with:
          # claude_args: 'commented value'
          prompt: 'real prompt'
`;

    expect(() =>
      readActionField(
        fieldNestedUnderEnv,
        "anthropics/claude-code-action",
        "claude_args"
      )
    ).toThrow("Could not find active claude_args");
    expect(() =>
      readActionField(
        fieldInComment,
        "anthropics/claude-code-action",
        "claude_args"
      )
    ).toThrow("Could not find active claude_args");
  });
});

describe("production-readiness workflow contract", () => {
  it("pins every external action to an immutable commit and uses one checkout revision", () => {
    const checkouts = new Set<string>();
    const directory = resolve(__dirname, "..", ".github", "workflows");
    for (const file of readdirSync(directory).filter((name) => /\.ya?ml$/.test(name))) {
      const workflow = parse(readWorkflow(file));
      for (const job of Object.values(workflow.jobs) as { uses?: string; steps?: { uses?: string }[] }[]) {
        for (const entry of [job, ...(job.steps ?? [])]) {
          if (!entry.uses || entry.uses.startsWith("./")) continue;
          expect(entry.uses, `${file}: ${entry.uses}`).toMatch(/@[0-9a-f]{40}\b$/);
          if (entry.uses.startsWith("actions/checkout@")) checkouts.add(entry.uses);
        }
      }
    }
    expect(checkouts.size).toBe(1);
  });

  it("runs the pure project in parallel and the database project in four isolated shards", () => {
    expect(ci).toContain('shard: ["1/4", "2/4", "3/4", "4/4"]');
    expect(ci).toContain("bunx vitest run --project pure --fileParallelism --maxWorkers=2");
    expect(ci).toContain('bunx vitest run --project database --shard=${{ matrix.shard }}');
    expect(ci).toMatch(/needs: \[quality, pure_tests, test_shard\]/);
    expect(ci).toContain("supabase start --workdir tests/supabase");
    expect(ci).toContain("supabase status --workdir tests/supabase -o env");
    expect(ci).toContain("DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54352/postgres");
    expect(ci).toContain("MGR_TEST_STACK=1");
    expect(vitestConfig).toMatch(/include:\s*\[\s*"tests\/\*\*\/\*\.test\.ts"/);
    expect(matchesGlob(INVITE_TEST, "tests/**/*.test.ts")).toBe(true);
    expect(configDefaults.exclude.some((pattern) => matchesGlob(INVITE_TEST, pattern))).toBe(false);
  });

  it("cancels superseded runs and keeps database-free checks outside the test shards", () => {
    expect(ci).toContain("cancel-in-progress: true");
    // A push to main gets its own group (its sha), so a later merge never cancels it: the
    // migration-order step compares each push with the commit before it, and a cancelled
    // run's range is checked by no later run.
    expect(ci).toContain("group: ci-${{ github.event.pull_request.number || github.sha }}");
    expect(ci).toMatch(/^  quality:\s*$/m);
    expect(ci).toMatch(/^  test:\s*$/m);
    expect(ci.match(/supabase start/g)).toHaveLength(1);
  });

  it("reclaims stale test stacks before startup and always stops its own stack", () => {
    // Three stops: reclaim before startup, between start retries, and always at the end.
    expect(ci.match(/supabase stop --workdir tests\/supabase --no-backup/g)).toHaveLength(3);
    expect(ci).toMatch(/- run: supabase stop --workdir tests\/supabase --no-backup[^\n]*\n(?:\s*#[^\n]*\n)*\s*- name: Start the test stack/);
    expect(ci).toMatch(/if: always\(\)\s+run: supabase stop --workdir tests\/supabase --no-backup/);
  });

  // Every CI failure in Sept–Oct 2026 was an image pull throttled with toomanyrequests.
  it("retries the stack start, stopping the half-started stack between attempts", () => {
    expect(ci).toMatch(/for attempt in 1 2 3; do\s+supabase start --workdir tests\/supabase [^\n]*&& exit 0\s+\[ "\$attempt" = 3 \] && exit 1/);
  });

  // 2026-11-28 (main) and 2026-12-10: all three tries failed "failed to bind host port
  // 0.0.0.0:54352/tcp: address already in use"; 5435x sits in Linux's ephemeral range.
  it("keeps outbound connections off the test-stack ports before anything connects", () => {
    const shard = parse(ci).jobs.test_shard.steps;
    expect(shard[0].run).toContain('sudo sysctl -w net.ipv4.ip_local_port_range="60000 65000"');
    expect(ci).toMatch(/stack start failed \(attempt \$attempt\)[^\n]*\n\s*sudo ss -tanp 'sport = :54352' \|\| true/);
  });

  it("does not ask for a test when only the generated database types changed", () => {
    const gate = parse(ci).jobs.quality.steps.find((step: { name?: string }) => step.name?.startsWith("TDD gate")).run;
    const run = (files: string) => spawnSync("bash", ["-e", "-c", `git() { printf '%s\\n' ${files}; }\n${gate}`], { encoding: "utf8", env: { ...process.env, BASE_REF: "main" } });
    expect(run("lib/supabase/database.generated.ts package.json bun.lock").status).toBe(0);
    expect(run("lib/supabase/database.generated.ts lib/mgr/orders.ts").status).toBe(1);
  });

  it("land-pr regenerates the database types on the freshly reset test database and commits them", () => {
    const landPr = readFileSync(resolve(__dirname, "..", "scripts", "land-pr.sh"), "utf8");
    // The database test-db.sh just reset, isolated 5436x stacks included; Docker Hub as in CI.
    expect(landPr).toContain('bash scripts/test-db.sh --locked-reset && SUPABASE_INTERNAL_IMAGE_REGISTRY=docker.io bun run types:database "$(sed -n "s/^DATABASE_URL=//p" .env.test.local)?sslmode=disable" && node_modules/.bin/vitest run');
    // Check, then commit, as separate steps (AGENTS.md Negative 17).
    expect(landPr).toMatch(/if ! git diff --quiet -- lib\/supabase\/database\.generated\.ts; then\n\s+bunx tsc --noEmit \|\| \{ echo "regenerated database types fail tsc"; exit 3; \}\n\s+git add lib\/supabase\/database\.generated\.ts \|\| exit 3\n\s+git commit -q -m "chore: regenerate database types\$\{CLAUDE_SESSION_URL:\+/);
    expect(landPr.split("\n").filter((line) => line.includes("git commit") && line.includes("tsc"))).toEqual([]);
  });

  it("land-pr runs changed component tests, and those naming a changed function, too", () => {
    const landPr = readFileSync(resolve(__dirname, "..", "scripts", "land-pr.sh"), "utf8");
    expect(landPr.match(/-- 'tests\/\*\.test\.ts' 'tests\/\*\.test\.tsx'\)/g)).toHaveLength(2);
  });

  // supabase db push refuses a migration older than hosted's newest (vercel-build.sh).
  it("rejects a pull request, or a push to main, that adds a migration older than the base's newest", () => {
    // Runs on push too: two green PRs can merge out of order without re-running CI.
    expect(ci).toContain("BASE: ${{ github.event_name == 'pull_request' && format('origin/{0}', github.base_ref) || github.event.before }}");
    expect(ci).toMatch(/- name: Added migrations sort after the base's newest\n\s+env:/);
    expect(ci).toContain('run: bun scripts/check-migration-order.ts "$BASE"');
  });

  it("installs and runs with bun, not npm", () => {
    expect(ci).toMatch(/^ {6}- uses: oven-sh\/setup-bun@[0-9a-f]{40}(?:\s+#.*)?\s*$/m);
    expect(ci).toContain('bun-version-file: ".bun-version"');
    expect(ci).toMatch(/^ {6}- run: bun install --frozen-lockfile(?:\s+#.*)?\s*$/m);
    expect(ci).toMatch(/^ {6}- run: bun run lint(?:\s+#.*)?\s*$/m);
    expect(ci).toMatch(/^ {6}- run: bunx tsc --noEmit(?:\s+#.*)?\s*$/m);
    expect(ci).toMatch(/^ {6}- run: bun run build(?:\s+#.*)?\s*$/m);
    expect(ci).not.toMatch(/\bnpm ci\b/);
    expect(ci).not.toMatch(/\bnpx /);
    expect(ci).not.toMatch(/\bpnpm\b/);
    expect(ci).not.toMatch(/cache: npm/);
  });

  // The hook is a preflight, not a second CI. It runs what is cheap and
  // unambiguous locally; `next build` and the database shards belong to CI,
  // which runs them in parallel on a database built from scratch and is the
  // merge gate. Running them here cost ten minutes a push and reset a database
  // the other worktrees share.
  it("keeps the tracked pre-push gate to the checks worth a local minute", () => {
    expect(hook).toContain("scripts/pre-push.sh");
    // Work branches start from dev. Compared with main, every branch carries
    // dev's unreleased code and a docs-only push never skips the gate.
    expect(prePush).toContain("git diff --name-only origin/dev...HEAD");
    for (const command of ["bun run lint", "bunx tsc --noEmit"]) {
      expect(prePush).toContain(command);
    }
    expect(prePush).toContain("tests/mgr-screens.test.ts");
    // The reference must stay in sync with registered operations.
    expect(prePush).toContain("tests/api-docs.test.ts");
    // An edited migration fails here in a second instead of after the push.
    expect(prePush).toContain("tests/migrations-applied.test.ts");
  });


  it("leaves the build and the database shards to CI", () => {
    // Comments name the manual escape hatch; only what the hook runs counts.
    const runs = prePush.split("\n").filter((line) => !line.trimStart().startsWith("#")).join("\n");
    for (const command of ["bun run build", "scripts/test-db.sh", "for shard in", "supabase db reset"]) {
      expect(runs).not.toContain(command);
    }
    // Whatever the hook skips, CI still runs.
    expect(ci).toMatch(/^ {6}- run: bun run build(?:\s+#.*)?\s*$/m);
    expect(ci).toContain("supabase start");
    expect(ci).toContain("--shard=");
  });

  it("maps Supabase CLI keys into the modern application environment contract", () => {
    expect(ci).toContain("node scripts/supabase-env.mjs");
    expect(supabaseEnvMapper).toContain("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
    expect(supabaseEnvMapper).toContain("SUPABASE_SECRET_KEY");
    expect(ci).not.toContain("COMMAND_RATE_LIMIT_HMAC_SECRET");
    expect(supabaseEnvMapper).not.toContain("NEXT_PUBLIC_SUPABASE_ANON_KEY");
    expect(supabaseEnvMapper).not.toContain("SUPABASE_SERVICE_ROLE_KEY");
  });

  it("maps Supabase CLI stdin to only the modern application keys", () => {
    const cliStatus = [
      'API_URL="http://127.0.0.1:54321"',
      'ANON_KEY="test-anon-key"',
      'SERVICE_ROLE_KEY="test-service-role-key"',
    ].join("\n");
    const expectedOutput = [
      "NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321",
      "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=test-anon-key",
      "SUPABASE_SECRET_KEY=test-service-role-key",
      "",
    ].join("\n");
    const result = spawnSync(process.execPath, ["scripts/supabase-env.mjs"], {
      cwd: resolve(__dirname, ".."),
      encoding: "utf8",
      input: cliStatus,
    });

    expect({
      exitedSuccessfully: result.status === 0,
      emittedOnlyModernMappings: result.stdout === expectedOutput,
      wroteNoDiagnostics: result.stderr === "",
    }).toEqual({
      exitedSuccessfully: true,
      emittedOnlyModernMappings: true,
      wroteNoDiagnostics: true,
    });
  });

  it("gives the review only read-only tools and the comment tools", () => {
    const claudeArgs = readActionField(
      review,
      "anthropics/claude-code-action",
      "claude_args"
    );

    expect(claudeArgs).toContain("--model claude-opus-5-6 --effort high ");
    expect(claudeArgs.match(/--allowedTools "([^"]*)"/)?.[1].split(",")).toEqual([
      "Read", "Grep", "Glob",
      "Bash(gh pr diff:*)", "Bash(gh pr view:*)", "Bash(gh pr comment:*)",
      "Bash(git log:*)", "Bash(git blame:*)", "Bash(git show:*)", "Bash(git diff:*)",
      "mcp__github_inline_comment__create_inline_comment",
    ]);
  });

  it("does not enable verbose review output", () => {
    const claudeArgs = readActionField(
      review,
      "anthropics/claude-code-action",
      "claude_args"
    );

    expect(claudeArgs).not.toContain("show_full_output");
  });

  it("skips bot-authored pull requests", () => {
    expect(review).toContain("github.event.pull_request.user.type != 'Bot'");
  });

  it.each([
    ["main", "topic", "OPEN", false],
    ["dev", "main", "OPEN", false],
    ["dev", "topic", "MERGED", false],
    ["dev", "topic", "OPEN", true],
    ["other", "topic", "OPEN", false],
  ] as const)("refuses %s <- %s (%s, fork=%s) before touching a worktree", (baseRefName, headRefName, state, isCrossRepository) => {
    const result = spawnSync("bash", ["-c", `
      gh() { jq -r "\${@: -1}" <<< "$PR"; }
      git() { echo "unexpected git $*" >&2; exit 2; }
      source scripts/land-pr.sh 42 --merge
    `], { encoding: "utf8", env: { ...process.env, PR: JSON.stringify({ baseRefName, headRefName, state, isCrossRepository }) } });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("Only open, same-repository work PRs into dev");
    expect(result.stderr).toBe("");
  });

  it.each(["dev", "main"])("rechecks the base after CI and only squashes the tested head (now %s)", (baseRefName) => {
    const script = readFileSync("scripts/land-pr.sh", "utf8");
    const result = spawnSync("bash", ["-c", `
      git() { return 0; }
      gh() {
        case "$1 $2" in
          "pr view") jq -r "\${@: -1}" <<< "$PR" ;;
          "pr merge") echo "$*" ;;
        esac
      }
      ${script.slice(script.indexOf("dev_head()"), script.indexOf("b=$(dev_head)"))}
      ${script.slice(script.indexOf('if [ "$do_merge" = --merge ]'))}
    `], { encoding: "utf8", env: {
      ...process.env, n: "42", b: "topic", target: "origin/dev", head: "abc123", do_merge: "--merge",
      PR: JSON.stringify({ state: "OPEN", isCrossRepository: false, headRefName: "topic", baseRefName }),
    } });
    expect(result.status, result.stderr).toBe(baseRefName === "dev" ? 0 : 6);
    const merges = result.stdout.split("\n").filter(line => line.startsWith("pr merge "));
    expect(merges).toEqual(baseRefName === "dev" ? ["pr merge 42 --squash --match-head-commit abc123"] : []);
  });

  it.each([
    ["passed", 0], ["not registered", 8], ["lookup failed", 1], ["watch failed", 4],
    ["wrong head", 4], ["pending", 4], ["cancelled", 4], ["missing test", 4], ["skipped test", 4],
    ["other check failed", 4], ["infra retry", 0],
    ["review failed", 4], ["review cannot run", 0], ["review cannot run, other failed", 4],
  ] as const)("gates the actual merge on the pushed head's CI: %s", (scenario, exit) => {
    const script = readFileSync("scripts/land-pr.sh", "utf8");
    const result = spawnSync("bash", ["-c", `
      set -uo pipefail
      git() { return 0; }
      sleep() { :; }
      gh() {
        case "$1 $2" in
          "run list")
            [ "$scenario" != "lookup failed" ] || return 1
            [ "$scenario" = "not registered" ] || echo 123 ;;
          "run watch")
            [ "$3" = 123 ] && [ "$scenario" != "watch failed" ] && [ "$scenario" != "infra retry" ] ;;
          "run view")
            if [ "$4" = "--log-failed" ]; then
              if [ "$scenario" = "infra retry" ]; then echo "port is already allocated"; fi
            else
              jq -r "\${@: -1}" <<< "$RUN"
            fi ;;
          "run rerun") scenario=passed ;;
          "pr diff") echo "$CHANGED" ;;
          "pr view") jq -r "\${@: -1}" <<< "$PR" ;;
          "pr merge") echo "merged $*" ;;
          *) return 1 ;;
        esac
      }
      ${script.slice(script.indexOf("dev_head()"), script.indexOf("b=$(dev_head)"))}
      ${script.slice(script.indexOf("edits_review=false"), script.indexOf('if [ "$do_merge" != --sync-only ]'))}
      ${script.slice(script.indexOf('echo "pushed $head"'))}
    `], { encoding: "utf8", env: {
      ...process.env, scenario, n: "42", b: "topic", target: "origin/dev", head: "abc123", do_merge: "--merge",
      CHANGED: scenario.startsWith("review cannot run") ? ".github/workflows/claude-code-review.yml" : "scripts/land-pr.sh",
      RUN: JSON.stringify({
        headSha: scenario === "wrong head" ? "old" : "abc123",
        conclusion: scenario === "pending" ? null : scenario === "cancelled" ? "cancelled" : "success",
        jobs: scenario === "missing test" ? [] : [{ name: "test", conclusion: scenario === "skipped test" ? "skipped" : "success" }],
      }),
      PR: JSON.stringify({
        state: "OPEN", isCrossRepository: false, headRefName: "topic", baseRefName: "dev",
        statusCheckRollup: [
          { name: scenario.includes("other") ? "other" : "Vercel", conclusion: "FAILURE" },
          { name: "claude-review", conclusion: scenario.startsWith("review") ? "FAILURE" : "SUCCESS" },
        ],
      }),
    } });
    expect(result.status, result.stderr).toBe(exit);
    expect(result.stdout.includes("merged pr merge 42 --squash --match-head-commit abc123")).toBe(exit === 0);
  });

  // CI ran /simplify too until it pushed nothing for 28 PRs; developers run it locally.
  it("runs one review job, from main's checklist, and land-pr requires only it", () => {
    const landPr = readFileSync(resolve(__dirname, "..", "scripts", "land-pr.sh"), "utf8");
    const jobs = parse(review).jobs;
    expect(Object.keys(jobs)).toEqual(["claude-review"]);
    expect(jobs["claude-review"].needs).toBeUndefined();
    expect(review).not.toMatch(/plugin_marketplaces|plugins:|simplify/);
    const steps = jobs["claude-review"].steps;
    // A PR must not weaken its own review, so the checklist comes from main.
    expect(steps.map((step: { run?: string }) => step.run ?? "").join("\n"))
      .toContain('git show origin/main:.agents/skills/code-review/SKILL.md > "$RUNNER_TEMP/code-review.md"');
    const action = steps.find((step: { uses?: string }) => step.uses?.startsWith("anthropics/claude-code-action@"));
    expect(action.with.prompt).toContain("${{ runner.temp }}/code-review.md");
    // A PR not yet synced with main still runs its old workflow (simplify plus claude-review);
    // that run counts once claude-review succeeded, or land-pr could never sync it.
    expect(landPr).toContain('select(.name=="claude-review" and .conclusion=="success")');
    expect(landPr).not.toContain("simplify");
    expect(landPr).toContain("gh pr ready");
  });

  // The plugin ended silently on 18 of 35 PRs; a review that posts no summary now fails.
  it("fails the review job unless the Claude app posted a summary naming the current head", () => {
    const gate = parse(review).jobs["claude-review"].steps.at(-1);
    expect(gate.uses).toBeUndefined();
    expect(gate.run).not.toContain("${{");
    const head = "a".repeat(40);
    const runGate = (json: string) => {
      const dir = mkdtempSync(join(tmpdir(), "review-gate-"));
      writeFileSync(join(dir, "gh"), `#!/bin/sh\ncat <<'JSON'\n${json}\nJSON\n`, { mode: 0o755 });
      return spawnSync("bash", ["-e", "-c", gate.run], {
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, PR: "1", REPO: "o/r" },
        encoding: "utf8",
      }).status;
    };
    const pr = (...comments: { login: string; body: string }[]) =>
      JSON.stringify({ headRefOid: head, comments: comments.map(({ login, body }) => ({ author: { login }, body })) });
    expect(runGate(pr({ login: "claude", body: `## Code review\n\nReviewed ${head}. No findings: one-line reason.` }))).toBe(0);
    expect(runGate(pr())).not.toBe(0);
    expect(runGate(pr({ login: "claude", body: `## Code review\n\nReviewed ${"b".repeat(40)}.` }))).not.toBe(0);
    expect(runGate(pr({ login: "claude", body: `Summary\n## Code review\n\nReviewed ${head}.` }))).not.toBe(0);
    expect(runGate(pr({ login: "someone", body: `## Code review\n\nReviewed ${head}.` }))).not.toBe(0);
    expect(runGate("")).not.toBe(0);
  });

  it("treats GitHub Actions as trusted workflow context for dreaming", () => {
    expect(dreaming).toContain(
      "You are running inside GitHub Actions (GITHUB_ACTIONS=true); the CI-only guard is satisfied"
    );
  });

  it("keeps Claude read-only and publishes dream PRs as the MGR GitHub App", () => {
    expect(dreaming).toMatch(
      /^ {8}uses: actions\/create-github-app-token@[0-9a-f]{40}(?:\s+#.*)?\s*$/m
    );
    expect(dreaming).toContain("app-id: ${{ vars.MGR_APP_ID }}");
    expect(dreaming).toContain(
      "private-key: ${{ secrets.MGR_APP_PRIVATE_KEY }}"
    );
    expect(dreaming).toContain("permission-contents: write");
    expect(dreaming).toContain("permission-pull-requests: write");
    expect(dreaming).toContain("permission-issues: read");

    const githubToken = readActionField(
      dreaming,
      "anthropics/claude-code-action",
      "github_token"
    );

    expect(githubToken).toBe("${{ github.token }}");
    expect(dreaming).not.toContain("bot_id:");
    expect(dreaming).not.toContain("bot_name:");
    expect(dreaming).toContain('git config user.name "$login"');
    expect(dreaming).toContain(
      'git config user.email "${id}+${login}@users.noreply.github.com"'
    );
    expect(dreaming).toContain(
      'git -c "user.name=$DREAM_LOGIN" -c "user.email=$DREAM_EMAIL"'
    );
    expect(dreaming).not.toContain("dreaming-bot");
    expect(dreaming).toContain(
      "token: ${{ steps.mgr-app.outputs.token }}"
    );
  });

  it("ships a square MGR GitHub App icon rasterized from the app mark", () => {
    const icon = resolve(__dirname, "..", "docs/brand/mgr-github-app-icon.png");
    const png = readFileSync(icon);

    expect({
      isPng: png.subarray(1, 4).toString("ascii") === "PNG",
      width: png.readUInt32BE(16),
      height: png.readUInt32BE(20),
    }).toEqual({ isPng: true, width: 1024, height: 1024 });
  });
});
