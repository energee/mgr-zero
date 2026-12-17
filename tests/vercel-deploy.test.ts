// Production builds must migrate the hosted database before compiling the app.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, matchesGlob } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

describe("Vercel deployment", () => {
  const config = JSON.parse(readFileSync("vercel.json", "utf8"));

  it.each([
    ["main", true],
    ["dev", false],
    ["feat/orders", false],
    ["dreaming/main", false],
  ] as const)("automatic Git deployment for %s: %s", (branch, expected) => {
    const rules = Object.entries(config.git?.deploymentEnabled ?? {});
    const matches = rules.filter(([pattern]) => matchesGlob(branch, pattern));
    // Vercel enables unmatched branches and gives any matching true rule priority.
    expect(matches.length === 0 || matches.some(([, enabled]) => enabled === true)).toBe(expected);
  });

  it("pushes migrations before the production build only", () => {
    const script = readFileSync("scripts/vercel-build.sh", "utf8");
    expect(config.buildCommand).toBe("bash scripts/vercel-build.sh");
    expect(script).toMatch(/VERCEL_ENV.*production/);
    expect(script.indexOf("supabase db push")).toBeLessThan(script.indexOf("bun run build"));
    expect(script).toContain("POSTGRES_URL_NON_POOLING");
  });

  // Supabase CLI 3 names the target with --remote; --db-url is deprecated and goes in CLI 4.
  // A hosted change is only accepted non-interactively with --yes.
  it("pushes with the CLI 3 target flag and without a prompt", () => {
    const script = readFileSync("scripts/vercel-build.sh", "utf8");
    expect(script).toContain('supabase db push --remote="$POSTGRES_URL_NON_POOLING" --yes');
    expect(script).not.toContain("--db-url");
  });

  // CI starts the test stack with the CLI that setup-cli installs, and the scripts call `bunx supabase`.
  // Two versions once hid a CLI major's type changes: the stack ran on one, the types on the other.
  // CI reads the version from package.json, so a Dependabot CLI bump cannot leave ci.yml behind.
  it("installs in CI the Supabase CLI version the scripts run", () => {
    const ci = readFileSync(".github/workflows/ci.yml", "utf8");
    const setups = [...ci.matchAll(/supabase\/setup-cli@[^\n]*\n\s*with:\n\s*version: ([^\n]+)/g)].map(match => match[1].trim());
    expect(setups.length).toBeGreaterThan(0);
    expect(new Set(setups)).toEqual(new Set(["${{ steps.supabase-cli.outputs.version }}"]));
  });

  it("refuses a Supabase CLI range it cannot turn into one version, rather than installing the default", () => {
    const ci = readFileSync(".github/workflows/ci.yml", "utf8");
    const step = (parse(ci).jobs.test_shard.steps as { id?: string; run?: string }[]).find((s) => s.id === "supabase-cli")!.run!;
    const run = (devDependencies: object) => {
      const dir = mkdtempSync(join(tmpdir(), "supabase-cli-"));
      writeFileSync(join(dir, "package.json"), JSON.stringify({ devDependencies }));
      const output = join(dir, "output");
      const result = spawnSync("bash", ["-e", "-c", step], { cwd: dir, encoding: "utf8", env: { ...process.env, GITHUB_OUTPUT: output } });
      return { status: result.status, output: result.status === 0 ? readFileSync(output, "utf8") : "" };
    };
    expect(run({ supabase: "^3.2.0" })).toEqual({ status: 0, output: "version=3.2.0\n" });
    expect(run({ supabase: "3.2.0" })).toEqual({ status: 0, output: "version=3.2.0\n" });
    expect(run({ supabase: "~3.2.0" }).status).not.toBe(0);
    expect(run({}).status).not.toBe(0);
  });
});
