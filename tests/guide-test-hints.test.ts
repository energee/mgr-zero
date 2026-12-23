import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { guideSectionHints, testImports } from "../scripts/guide-test-hints";

type Hint = { source: string; tests: string[] };
type Query = [string, string];
const staff = "content/docs/staff-guide.mdx";
const portal = "content/docs/portal-guide.mdx";
const script = resolve("scripts/guide-test-hints.ts");
const temporary: string[] = [];
const env = { ...process.env };
for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key];

function repo(): string {
  const root = mkdtempSync(join(tmpdir(), "guide-test-hints-"));
  temporary.push(root);
  execFileSync("git", ["init", "--quiet"], { cwd: root, env });
  return root;
}

function file(root: string, path: string, text = "export {};\n"): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

function hints(root: string, tests: [string, string[]][], queries: Query[]): Hint[][] {
  const result = spawnSync("bun", ["--eval", [
    `import { guideSectionHints } from ${JSON.stringify(script)};`,
    'const { tests, queries } = JSON.parse(await Bun.stdin.text());',
    'const suggest = guideSectionHints(new Map(tests.map(([source, paths]) => [source, new Set(paths)])));',
    'console.log(JSON.stringify(queries.map(([path, anchor]) => suggest(path, anchor).testHints)));',
  ].join("\n")], { cwd: root, env, encoding: "utf8", input: JSON.stringify({ tests, queries }) });
  if (result.status !== 0) throw new Error(result.stderr || "Guide hints subprocess failed");
  return JSON.parse(result.stdout);
}

function stage(root: string): void {
  execFileSync("git", ["add", "."], { cwd: root, env });
}

afterEach(() => {
  for (const root of temporary.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("initial guide test hints", () => {
  it("follows alias, relative and index imports from mapped pages to tested renderers and owners", () => {
    const root = repo();
    file(root, "app/(app)/orders/page.tsx", [
      'import { OrderForm } from "./order-form";',
      'import { runCommand } from "@/lib/commands/registry";',
    ].join("\n"));
    file(root, "app/(app)/orders/order-form.tsx", 'import { OrdersView } from "@/components/orders";');
    file(root, "components/orders/index.tsx", 'export { orderRule } from "../../lib/order-rule";');
    file(root, "lib/order-rule.ts", 'import { OrdersView } from "../components/orders";');
    file(root, "lib/commands/registry.ts");
    for (const test of ["form", "orders", "order-rule", "registry"]) file(root, `tests/${test}.test.ts`);
    stage(root);
    const [result] = hints(root, [
      ["app/(app)/orders/order-form", ["tests/form.test.ts"]],
      ["components/orders", ["tests/orders.test.ts"]],
      ["lib/order-rule", ["tests/order-rule.test.ts"]],
      ["lib/commands/registry", ["tests/registry.test.ts"]],
    ], [[staff, "orders"]]);
    expect(result).toEqual([
      { source: "app/(app)/orders/order-form.tsx", tests: ["tests/form.test.ts"] },
      { source: "components/orders/index.tsx", tests: ["tests/orders.test.ts"] },
      { source: "lib/order-rule.ts", tests: ["tests/order-rule.test.ts"] },
    ]);
  });

  it("keeps staff and portal headings separate and recognizes grouped and parallel pages", () => {
    const root = repo();
    file(root, "app/(portal)/portal/(buyer)/@panel/account/page.tsx", 'import { Account } from "@/components/account";');
    file(root, "app/(app)/orders/[id]/page.tsx", 'import { Account } from "@/components/account";');
    file(root, "app/(app)/_draft/orders/page.tsx", 'import { Private } from "@/components/private";');
    file(root, "components/account.tsx");
    file(root, "components/private.tsx");
    file(root, "tests/account.test.ts");
    file(root, "tests/private.test.ts");
    stage(root);
    const [account, orders, ...unmatched] = hints(root, [
      ["components/account", ["tests/account.test.ts"]],
      ["components/private", ["tests/private.test.ts"]],
    ], [[portal, "account"], [staff, "orders"], [staff, "account"], [portal, "settings"], [portal, "#account"], ["content/docs/index.mdx", "account"]]);
    expect(account).toEqual([{ source: "components/account.tsx", tests: ["tests/account.test.ts"] }]);
    expect(orders).toEqual(account);
    expect(unmatched).toEqual([[], [], [], []]);
  });

  it("needs no route directories in a repository without product pages", () => {
    const root = repo();
    file(root, "tests/unused.test.ts");
    stage(root);
    expect(hints(root, [["components/unused", ["tests/unused.test.ts"]]], [[portal, "account"], [staff, "settings"]])).toEqual([[], []]);
  });

  it("uses staged imports and regular blobs even when the worktree replaces a renderer with a symlink", () => {
    const root = repo();
    const page = "app/(portal)/portal/account/page.tsx";
    file(root, page, 'import { Account } from "@/components/staged-account";');
    file(root, "components/staged-account.tsx", 'export const text = "PRIVATE_STAGED_SOURCE";');
    file(root, "components/worktree-account.tsx");
    file(root, "tests/staged-account.test.ts");
    file(root, "tests/worktree-account.test.ts");
    stage(root);
    file(root, page, 'import { Account } from "@/components/worktree-account";');
    file(root, "outside.tsx", 'export const text = "PRIVATE_WORKTREE_SOURCE";');
    rmSync(join(root, "components/staged-account.tsx"));
    symlinkSync("../outside.tsx", join(root, "components/staged-account.tsx"));
    const [result] = hints(root, [
      ["components/staged-account", ["tests/staged-account.test.ts"]],
      ["components/worktree-account", ["tests/worktree-account.test.ts"]],
    ], [[portal, "account"]]);
    expect(result).toEqual([{ source: "components/staged-account.tsx", tests: ["tests/staged-account.test.ts"] }]);
    expect(JSON.stringify(result)).not.toContain("PRIVATE_");
  });

  it("ignores staged symlink sources, pages and tests, sensitive paths and untracked suggestions", () => {
    const root = repo();
    file(root, "app/(portal)/portal/account/page.tsx", [
      'import { Safe } from "@/components/safe";',
      'import { Linked } from "@/components/linked";',
      'import { Token } from "@/lib/token-store";',
      'import { Secret } from "@/lib/secrets";',
      'import { Credential } from "@/lib/credentials";',
      'import { Environment } from "@/lib/env/private";',
    ].join("\n"));
    file(root, "components/safe.tsx");
    file(root, "components/only-linked-page.tsx");
    file(root, "outside.tsx", 'import { Private } from "@/components/only-linked-page";');
    symlinkSync("../outside.tsx", join(root, "components/linked.tsx"));
    mkdirSync(join(root, "app/(portal)/portal/account/linked"), { recursive: true });
    symlinkSync("../../../../../outside.tsx", join(root, "app/(portal)/portal/account/linked/page.tsx"));
    file(root, "tests/safe.test.ts");
    symlinkSync("../outside.tsx", join(root, "tests/linked.test.ts"));
    file(root, "tests/credential.test.ts");
    for (const source of ["token-store", "secrets", "credentials", "env/private"]) file(root, `lib/${source}.ts`);
    stage(root);
    file(root, "tests/untracked.test.ts");
    const [result] = hints(root, [
      ["components/safe", ["tests/safe.test.ts", "tests/linked.test.ts", "tests/credential.test.ts", "tests/untracked.test.ts", "../outside.tsx"]],
      ["components/linked", ["tests/safe.test.ts"]],
      ["components/only-linked-page", ["tests/safe.test.ts"]],
      ...["token-store", "secrets", "credentials", "env/private"].map(source => [`lib/${source}`, ["tests/safe.test.ts"]] as [string, string[]]),
    ], [[portal, "account"]]);
    expect(result).toEqual([{ source: "components/safe.tsx", tests: ["tests/safe.test.ts"] }]);
  });

  it("bounds suggestions while preserving another mapped page and preferring specifically named tests", () => {
    const root = repo();
    const sources = Array.from({ length: 12 }, (_, i) => `components/setting-${i.toString().padStart(2, "0")}`);
    file(root, "app/(app)/settings/pos/page.tsx", sources.map((source, i) => `import { Setting${i} } from "@/${source}";`).join("\n"));
    file(root, "app/(app)/settings/pos/locations/page.tsx", 'import { Square } from "@/components/square";');
    sources.push("components/square");
    const index: [string, string[]][] = sources.map(source => {
      file(root, `${source}.tsx`);
      const test = `tests/${source.slice("components/".length)}.test.ts`;
      file(root, test);
      return [source, ["tests/a.test.ts", "tests/b.test.ts", "tests/c.test.ts", test]];
    });
    for (const test of ["a", "b", "c"]) file(root, `tests/${test}.test.ts`);
    stage(root);
    const [result, cached] = hints(root, index, [[staff, "pos"], [staff, "pos"]]);
    expect(result).toHaveLength(8);
    expect(result).toContainEqual({ source: "components/square.tsx", tests: ["tests/square.test.ts", "tests/a.test.ts", "tests/b.test.ts"] });
    expect(result.every(row => row.tests.length === 3)).toBe(true);
    expect(cached).toEqual(result);
  });

  it("finds actual portal account and Square setup UI/model tests without generic command coverage", () => {
    const suggest = guideSectionHints(testImports());
    const account = suggest(portal, "account").testHints;
    const square = suggest(staff, "pos").testHints;
    expect(account).toEqual(expect.arrayContaining([
      { source: "components/mgr/views/portal-account.tsx", tests: expect.arrayContaining(["tests/portal-account-view.test.ts"]) },
      { source: "lib/mgr/portal-account-view.ts", tests: expect.arrayContaining(["tests/portal-account-view.test.ts"]) },
    ]));
    expect(square).toEqual(expect.arrayContaining([
      { source: "components/mgr/views/pos.tsx", tests: expect.arrayContaining(["tests/pos-ui.test.ts"]) },
      { source: "lib/mgr/pos-view.ts", tests: expect.arrayContaining(["tests/pos-ui.test.ts", "tests/integration-connect-availability.test.ts"]) },
    ]));
    expect([...account, ...square].some(row => row.source === "lib/commands/registry.ts")).toBe(false);
  });
});
