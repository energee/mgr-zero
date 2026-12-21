import { execFileSync, spawnSync } from "node:child_process";
import { basename } from "node:path";
import { guideHrefFor } from "../lib/mgr/guide-anchors";
import { importPath } from "./guide-coverage";

type Hint = { source: string; tests: string[] };
type Section = { testHints: Hint[]; sources: string[] };

function* trackedImports(paths: string[]) {
  const result = spawnSync("git", [
    "grep", "--cached", "--no-textconv", "-zIoE", `from[[:space:]]+["'](@/|\\.\\.?/)[^"']+["']`,
    "--", ...paths,
  ], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0 && result.status !== 1) throw new Error("Cannot inspect tracked guide imports");
  for (const line of result.stdout.split("\n")) {
    const [file, match] = line.split("\0");
    if (match) yield [file, importPath(file, match.split(/["']/)[1])] as const;
  }
}

// Commands invoked by name don't import the handler. Find their test call
// sites and latest public RPC definitions without copying source into prompts.
export function dispatchLocations(blobs: Map<string, string>, migrations: Set<string>) {
  type Location = { path: string; line: number };
  const queries = new Map<string, Location>();
  const cases = new Map<string, Location[]>();
  const result = spawnSync("git", [
    "grep", "--cached", "--no-textconv", "-znIioE",
    String.raw`^[[:space:]]*create[[:space:]]+(or[[:space:]]+replace[[:space:]]+)?function[[:space:]]+("?(public|private)"?\.)?"?[a-z_0-9]+"?[[:space:]]*\(|runCommand\([[:space:]]*["'][a-z_0-9]+["']`,
    "--", "supabase/migrations/*.sql", "tests/*.test.ts", "tests/*.test.tsx",
  ], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0 && result.status !== 1) throw new Error("Cannot inspect staged guide dispatches");
  for (const row of result.stdout.split("\n")) {
    const [path, number, match] = row.split("\0");
    if (!match) continue;
    const line = Number(number);
    if (migrations.has(path)) {
      const name = match.replaceAll('"', "").match(/\bfunction\s+(?:public\.)?((?:private\.)?[a-z_0-9]+)\s*\($/i)?.[1];
      if (name) queries.set(name.toLowerCase(), { path, line });
    } else if (blobs.has(path) && safePath(path)) {
      const name = match.match(/["']([a-z_0-9]+)["']$/)?.[1];
      if (!name) continue;
      const hits = cases.get(name) ?? [];
      if (hits.length < 2 && !hits.some(hit => hit.path === path)) hits.push({ path, line });
      cases.set(name, hits);
    }
  }
  // Only inspect selected wrappers from the regular staged migration index.
  // A location points the reviewer to a definition, never proves the claim.
  const sql = new Map<string, string[]>();
  function delegates(rpc: Location) {
    let lines = sql.get(rpc.path);
    if (!lines) {
      lines = execFileSync("git", ["cat-file", "blob", `:${rpc.path}`], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 }).split("\n");
      sql.set(rpc.path, lines);
    }
    const calls = new Set<string>();
    let tag: string | undefined;
    for (let i = rpc.line - 1; i < lines.length; i++) {
      let text = lines[i].split("--", 1)[0];
      if (!tag) {
        if (i >= rpc.line && /^\s*create\b/i.test(text)) break;
        const open = text.match(/\$\w*\$/);
        if (!open) continue;
        tag = open[0];
        text = text.slice(open.index! + tag.length);
      }
      const end = text.indexOf(tag);
      if (end >= 0) text = text.slice(0, end);
      for (const match of text.matchAll(/\b(private\.[a-z_0-9]+)\s*\(/gi)) {
        const name = match[1].toLowerCase();
        if (queries.has(name) && !/secret|token|credential|_command_request(?:_for)?$/.test(name)) calls.add(name);
      }
      if (end >= 0) break;
    }
    return [...calls].sort((a, b) => Number(b.endsWith("_impl")) - Number(a.endsWith("_impl")))
      .slice(0, 3).map(name => ({ name, ...queries.get(name)! }));
  }
  return { queries, cases, delegates };
}

// The evidence gate checks every direct match, not just the suggested tests.
export function testImports() {
  const index = new Map<string, Set<string>>();
  for (const [file, target] of trackedImports(["tests/*.test.ts", "tests/*.test.tsx"])) {
    if (/token|secret|credential|\/\.env/i.test(file)) continue;
    const path = target.replace(/\.tsx?$/, "");
    const tests = index.get(path) ?? new Set<string>();
    tests.add(file);
    index.set(path, tests);
  }
  return index;
}

// Hints are leads, not evidence. Keep shared transport and UI primitives from
// crowding out the renderer and the rules that supply its model.
function plumbing(path: string): boolean {
  return /^(?:components\/(?:ui\/|mgr\/(?:e|icon|brand-icons|app-shell|command-form)\.)|lib\/(?:supabase\/|env\/|commands\/(?:all|registry|client)\.|mgr\/(?:page-query|nav|labels|enums|money|roles|not-found)\.))/.test(path);
}

function safePath(path: string): boolean {
  return /^[\w@./()[\]-]+$/.test(path)
    && !path.split("/").some(part => part.startsWith("."))
    && !/token|secret|credential|(?:^|\/)env(?:\/|\.)|\.d\.ts$/i.test(path);
}

/** Find staged tests and implementation paths behind the pages mapped to a heading. */
export function guideSectionHints(tests: Map<string, Set<string>>): (path: string, anchor: string) => Section {
  let files: Set<string> | undefined;
  const pages = new Map<string, string[]>();
  const subpages = new Map<string, string[]>();
  const imports = new Map<string, string[]>();
  const hints = new Map<string, Section>();

  function index(): Set<string> {
    if (files) return files;
    files = new Set<string>();
    const tracked = execFileSync("git", ["ls-files", "--stage", "-z", "--", "app", "components", "lib", "tests"], {
      encoding: "utf8", maxBuffer: 8 * 1024 * 1024,
    });
    for (const entry of tracked.split("\0")) {
      const match = entry.match(/^100(?:644|755) [a-f0-9]+ 0\t(.+)$/);
      if (match && safePath(match[1])) files.add(match[1]);
    }
    for (const file of files) {
      const match = file.match(/^app\/\((?:app|portal)\)\/(.*\/)?page\.(?:tsx?|jsx?|mdx)$/);
      if (!match) continue;
      const segments = (match[1] ?? "").split("/").filter(Boolean);
      if (segments.some(segment => segment.startsWith("_") || segment === "[...missing]")) continue;
      const route = "/" + segments.filter(segment => !/^\(.*\)$/.test(segment) && !segment.startsWith("@")).join("/");
      const href = guideHrefFor(route);
      if (!href) continue;
      const mapped = pages.get(href) ?? [];
      mapped.push(file);
      pages.set(href, mapped);
      // A subpage can inherit a broad help link but have its own guide
      // heading, e.g. /settings/pos inherits #settings and also has #pos.
      const subpage = `${href.split("#")[0]}#${basename(route)}`;
      const matches = subpages.get(subpage) ?? [];
      matches.push(file);
      subpages.set(subpage, matches);
    }
    return files;
  }

  function loadImports(paths: string[]): void {
    const pending = paths.filter(path => !imports.has(path));
    if (!pending.length) return;
    for (const path of pending) imports.set(path, []);
    // One grep for each graph level, rather than one subprocess per page or
    // imported file. Only allowlisted regular index paths reach git grep.
    for (const [file, target] of trackedImports(pending.map(path => `:(literal)${path}`))) {
      const resolved = [target, ...[".ts", ".tsx", ".js", ".jsx", "/index.ts", "/index.tsx", "/index.js", "/index.jsx"].map(extension => target + extension)]
        .find(path => files!.has(path) && /\.[jt]sx?$/.test(path));
      if (resolved && !plumbing(resolved)) imports.get(file)!.push(resolved);
    }
  }

  function related(source: string): string[] {
    const key = source.replace(/\.[jt]sx?$/, "");
    const stem = basename(key).replace(/-(?:view|controls)$/, "");
    const matches = new Set(tests.get(key));
    if (key.endsWith("/index")) {
      const directory = key.slice(0, -"/index".length);
      // A directory import targets index only when no sibling module wins.
      if (![".ts", ".tsx", ".js", ".jsx"].some(extension => files!.has(directory + extension))) {
        for (const test of tests.get(directory) ?? []) matches.add(test);
      }
    }
    return [...matches]
      .filter(test => files!.has(test) && /^tests\/.+\.test\.tsx?$/.test(test))
      .sort((a, b) => Number(!basename(a).startsWith(stem)) - Number(!basename(b).startsWith(stem)) || a.localeCompare(b))
      .slice(0, 3);
  }

  return (path, anchor) => {
    if (!/^content\/docs\/(?:staff|portal)-guide\.mdx$/.test(path) || !/^[\w-]+$/.test(anchor)) return { testHints: [], sources: [] };
    const href = `${path.slice("content".length, -4)}#${anchor}`;
    const cached = hints.get(href);
    if (cached) return cached;
    index();
    const mapped = pages.get(href) ?? subpages.get(href) ?? [];
    const reachable = mapped.map(page => new Map([[page, 0]]));
    // Three local import edges cover page -> form/view -> model -> owner.
    for (let depth = 0; depth < 3; depth++) {
      const frontier = [...new Set(reachable.flatMap(sources => [...sources].filter(([, distance]) => distance === depth).map(([source]) => source)))];
      loadImports(frontier);
      for (const sources of reachable) {
        for (const [source, distance] of sources) {
          if (distance !== depth) continue;
          for (const target of imports.get(source) ?? []) {
            if (!sources.has(target)) sources.set(target, depth + 1);
          }
        }
      }
    }
    const candidates = reachable.map(sources => [...sources]
      .map(([source, distance]) => ({ source, distance, tests: related(source) }))
      .filter(hint => hint.tests.length)
      .sort((a, b) => Number(!basename(a.source).includes(anchor)) - Number(!basename(b.source).includes(anchor))
        || a.distance - b.distance || a.source.localeCompare(b.source)));
    const selected = new Map<string, Hint>();
    // Share the bound across mapped pages so a broad Settings heading still
    // includes Square instead of spending every slot on the first subpage.
    for (let offset = 0; selected.size < 8 && candidates.some(list => offset < list.length); offset++) {
      for (const list of candidates) {
        const hint = list[offset];
        if (hint && !selected.has(hint.source)) selected.set(hint.source, { source: hint.source, tests: hint.tests });
        if (selected.size === 8) break;
      }
    }
    // A rule can govern a screen without having its own direct test.
    const sources = new Set<string>();
    for (const pageImports of reachable) {
      for (const source of pageImports.keys()) {
        if (/^(?:(?:app|components)\/.+\.tsx?|lib\/.+\.ts)$/.test(source)) sources.add(source);
      }
    }
    const result = { testHints: [...selected.values()], sources: [...sources] };
    hints.set(href, result);
    return result;
  };
}
