// Structural help-link coverage, not proof that a guide explains every task.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { guideHrefFor } from "../lib/mgr/guide-anchors";

export function importPath(file: string, specifier: string) {
  return specifier.startsWith("@/") ? specifier.slice(2) : join(dirname(file), specifier);
}

export function headingIds(mdx: string): Set<string> {
  const headings = new Set<string>();
  const content = mdx
    .replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "")
    .replace(/<!--[\s\S]*?-->|\{\/\*[\s\S]*?\*\/\}/g, "");
  let fence: string | undefined;
  for (const line of content.split(/\r?\n/)) {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && marker[2].trim() === "") {
        fence = undefined;
      }
      continue;
    }
    if (marker) {
      fence = marker[1];
      continue;
    }
    const heading = line.match(/^ {0,3}#{1,6}[\t ]+.+[\t ]+\[#([a-zA-Z0-9_-]+)\](?:[\t ]+#+)?[\t ]*$/);
    if (heading) headings.add(heading[1]);
  }
  return headings;
}

/** One URL can render several pages through parallel slots. Keep every source. */
export function guidePages(root = ".") {
  const routes = new Map<string, string[]>();
  function visit(directory: string, segments: string[]): void {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        // Both shells use [...missing] solely to render the 404 page.
        if (entry.name.startsWith("_") || entry.name.startsWith(".") || entry.name === "[...missing]") continue;
        const transparentSegment = /^\(.*\)$/.test(entry.name) || entry.name.startsWith("@");
        visit(join(directory, entry.name), transparentSegment ? segments : [...segments, entry.name]);
      } else if (entry.isFile() && /^page\.(tsx|ts|jsx|js|mdx)$/.test(entry.name)) {
        const route = `/${segments.join("/")}`;
        const pages = routes.get(route) ?? [];
        pages.push(relative(root, join(directory, entry.name)));
        routes.set(route, pages);
      }
    }
  }
  visit(join(root, "app/(app)"), []);
  visit(join(root, "app/(portal)"), []);
  return routes;
}

/** A parent guide link counts only when its target has that explicit heading ID. */
export function guideCoverage(root = "."): { route: string; href: string | undefined; covered: boolean }[] {
  const guides = new Map<string, Set<string>>();
  return [...guidePages(root).keys()].sort().map((route) => {
    const href = guideHrefFor(route);
    if (!href) return { route, href, covered: false };
    const [guide, anchor] = href.split("#");
    let headings = guides.get(guide);
    if (!headings) {
      const file = join(root, `content${guide}.mdx`);
      headings = existsSync(file) ? headingIds(readFileSync(file, "utf8")) : new Set<string>();
      guides.set(guide, headings);
    }
    return { route, href, covered: headings.has(anchor) };
  });
}
