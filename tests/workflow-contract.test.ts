// tests/workflow-contract.test.ts — preserves the production-readiness workflow fixes merged in PRs #21 and #22.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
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
    for (const command of ["bun run lint", "bunx tsc --noEmit"]) {
      expect(prePush).toContain(command);
    }
    expect(prePush).toContain("tests/mgr-screens.test.ts");
    // The AGENTS.md screen proof names it; a new screen read fails it in CI otherwise.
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

  it("permits the review plugin to invoke Skill", () => {
    const claudeArgs = readActionField(
      review,
      "anthropics/claude-code-action",
      "claude_args"
    );

    expect(claudeArgs).toContain('--allowedTools "Skill,');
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

  it("waits for this commit's CI run before reading the checks", () => {
    const landPr = readFileSync(resolve(__dirname, "..", "scripts", "land-pr.sh"), "utf8");
    const wait = landPr.indexOf("--workflow ci.yml --branch");
    expect(wait).toBeGreaterThan(landPr.indexOf('echo "pushed $head"'));
    expect(wait).toBeLessThan(landPr.indexOf('gh pr checks "$n" --watch'));
    expect(landPr).toContain('{ echo "no CI run for $head"; exit 8; }');
  });

  it("runs /simplify before the code review, and land-pr requires both", () => {
    const landPr = readFileSync(resolve(__dirname, "..", "scripts", "land-pr.sh"), "utf8");
    const jobs = parse(review).jobs;
    const simplify = jobs.simplify.steps.find((step: { name?: string }) => step.name === "Run Claude /simplify");
    expect(simplify.with.prompt).toMatch(/^\/simplify /);
    expect(simplify.with.claude_args).toContain('--disallowedTools "Edit(.git/**),Edit(.github/**)"');
    expect(jobs.simplify.permissions.contents).toBe("write");
    expect(jobs["claude-review"].needs).toBe("simplify");
    expect(jobs["claude-review"].steps.at(-1).with.claude_args).toContain("## Code review");
    expect(landPr).toContain("= claude-review,simplify ]");
    expect(landPr).toContain("gh pr ready");
  });

  // The owner allows no co-author attribution in commits, and Claude Code adds a
  // Co-Authored-By trailer by default; the simplify job's commits land on main.
  it("the simplify commit carries no co-author trailer", () => {
    const simplify = parse(review).jobs.simplify.steps.find((step: { name?: string }) => step.name === "Run Claude /simplify");
    expect(JSON.parse(simplify.with.settings)).toEqual({ attribution: { commit: "", pr: "" }, includeCoAuthoredBy: false });
    expect(simplify.with.prompt).toContain("no Co-Authored-By");
  });

  // #1930: claude-code-action restored main's AGENTS.md over the PR's own edit
  // before the agent ran, and the guard read that as an uncommitted simplify edit.
  it("the simplify guard ignores the config files the action restores from main, and nothing else", () => {
    const guard = parse(review).jobs.simplify.steps.find((step: { name?: string }) => step.name === "Simplify edits reached the PR branch").run.split("\n")[0];
    const dir = mkdtempSync(join(tmpdir(), "simplify-guard-"));
    // A hook-run test inherits GIT_DIR; strip it so git acts on the temp repo.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))) as NodeJS.ProcessEnv;
    const git = (...args: string[]) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], { cwd: dir, env });
    const files = ["AGENTS.md", "CLAUDE.md", ".claude/settings.json", ".mcp.json", "lib/a.ts"];
    mkdirSync(join(dir, ".claude")); mkdirSync(join(dir, "lib"));
    for (const file of files) writeFileSync(join(dir, file), "base\n");
    git("init", "-q"); git("add", "-A"); git("commit", "-qm", "base");
    const runGuard = () => spawnSync("bash", ["-e", "-c", guard], { cwd: dir, env, encoding: "utf8" });
    for (const file of files.slice(0, -1)) writeFileSync(join(dir, file), "restored from main\n");
    expect(runGuard().status).toBe(0);
    writeFileSync(join(dir, "lib/a.ts"), "simplified\n");
    expect(runGuard().status).toBe(1);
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
