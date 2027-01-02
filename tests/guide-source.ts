// tests/guide-source.ts — a stand-in for lib/source built from the real guides, for tests of
// read_guide. Use it as vi.mock("@/lib/source", () => import("./guide-source")).
import { readFileSync } from "node:fs";
import { remarkHeading } from "fumadocs-core/mdx-plugins/remark-heading";
import { structure } from "fumadocs-core/mdx-plugins/remark-structure";

const pages = Object.fromEntries(["staff-guide", "how-mgr-works"].map(slug =>
  [slug, { data: { structuredData: structure(readFileSync(`content/docs/${slug}.mdx`, "utf8"), [remarkHeading]) } }]));

export const source = { getPage: ([slug]: string[]) => pages[slug] };
