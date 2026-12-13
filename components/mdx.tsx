// components/mdx.tsx — Fumadocs' guide components and the chooser's named icons.
import defaultMdxComponents from "fumadocs-ui/mdx";
import type { MDXComponents } from "mdx/types";
import { docIcon, type DocIconName } from "@/lib/mgr/doc-icons";

/** A named docs icon for MDX (`<Card icon={<DocIcon name="staff" />}>`). */
const DocIcon = ({ name }: { name: DocIconName }) => docIcon(name, 20);

export function getMDXComponents(components?: MDXComponents) {
  return { ...defaultMdxComponents, DocIcon, ...components } satisfies MDXComponents;
}
