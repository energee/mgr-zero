// lib/docs-sidebar.ts — the docs sidebar staff browse. The HTTP API stays
// linked from the chooser, outside the staff sidebar (#1517).
import type { Node, Root } from "fumadocs-core/page-tree";

/** The URL a sidebar node opens: a page's own, or a folder's index page (its
 *  `index`, or its first child when meta.json lists the index as a page). */
function nodeUrl(node: Node): string | undefined {
  if (node.type === "page") return node.url;
  if (node.type !== "folder") return undefined;
  const first = node.children[0];
  return node.index?.url ?? (first?.type === "page" ? first.url : undefined);
}

/** The page tree without the developer pages. */
export function staffSidebar(tree: Root): Root {
  return { ...tree, children: tree.children.filter((node) => nodeUrl(node) !== "/docs/api") };
}
