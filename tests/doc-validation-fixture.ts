import { cpSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

// Exercise real Git, MDX safety and Vitest without recursively running the
// workflow fixtures inside their own test suite. Only the tiny repo's prose
// contract and generated block differ from the application checkout.
export function installMdxValidation(repo: string, writer: "api" | "guides" = "api") {
  const put = (path: string, text: string) => writeFileSync(join(repo, path), text);
  for (const dir of ["tests", "scripts"]) mkdirSync(join(repo, dir), { recursive: true });
  for (const path of ["scripts/validate-docs.sh", "tests/mdx-safety.test.ts", "vitest.mdx.config.mts"]) {
    cpSync(resolve(path), join(repo, path));
  }
  symlinkSync(resolve("node_modules"), join(repo, "node_modules"), "dir");
  put(".gitignore", "node_modules/\ngenerator-ran\n");
  const api = writer === "api";
  if (!api) {
    symlinkSync(resolve("scripts/guide-accuracy.ts"), join(repo, "scripts/guide-accuracy.ts"));
    mkdirSync(join(repo, "components/mgr/views"), { recursive: true });
    put("components/mgr/views/settings.tsx", '<h2>Sales and fulfillment</h2>\n{E.nav("Sale channels")}\n');
  }
  const suite = api ? "tests/api-docs.test.ts" : "tests/docs.test.ts";
  const page = api ? "content/docs/api/orders.mdx" : "content/docs/staff-guide.mdx";
  put("vitest.config.mts", `export default { test: { projects: [{ test: { name: 'pure', include: ['${suite}'] } }] } };`);
  put(suite, `
    import { readFileSync } from 'node:fs';
    import { expect, it } from 'vitest';
    it('keeps the endpoint in the overview', () => {
      expect(readFileSync('${page}', 'utf8')).not.toContain('POST /api/command');
    });
  `);
  if (api) {
    mkdirSync(join(repo, "content/docs/api"), { recursive: true });
    put("content/docs/api/catalog.mdx", "Old catalog reference\n");
    put("package.json", JSON.stringify({ scripts: { "docs:api": "bun scripts/write-api-docs.ts" } }));
    put("scripts/write-api-docs.ts", `
      import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
      appendFileSync('generator-ran', 'yes');
      writeFileSync('content/docs/api/catalog.mdx', 'Updated catalog reference\\n');
      const page = '${page}';
      if (readFileSync(page, 'utf8').includes('missing markers')) throw new Error('Missing order markers');
      writeFileSync(page, readFileSync(page, 'utf8').replace(/Generated reference\\n$/, '') + 'Generated reference\\n');
    `);
  }
}
