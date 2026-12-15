// lib/source.ts — Fumadocs content source for the customer guides. The MDX
// files in content/docs are compiled by fumadocs-mdx (see next.config.ts) into
// a typed collection; `source` exposes the page tree that app/(docs)/docs
// renders. The documentation maintainer edits content/docs/*.mdx.
import { loader } from "fumadocs-core/source";
import { defineDocs } from "fumadocs-mdx/macro";
import { docIcon } from "@/lib/mgr/doc-icons";

// fumadocs-mdx 16 defaults to lazy pages (`async: true`), which drops
// `page.data.toc`; the docs page reads it directly, so pages load eagerly.
const docs = defineDocs({ dir: "content/docs", docs: { async: false } });

export const source = loader({
  baseUrl: "/docs",
  source: docs.toFumadocsSource(),
  // Frontmatter `icon: staff` → the sidebar glyph (lib/mgr/doc-icons.ts).
  icon: docIcon,
});
