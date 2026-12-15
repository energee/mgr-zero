// lib/mgr/similar-names.ts — the near-duplicate name warning's shared types and links
// (docs/plans/near-duplicate-names.md). find_similar_names answers with these rows.

export type SimilarKind = "customer" | "vendor" | "material" | "brand";
export type SimilarName = { id: string; name: string };

/** Where a close name's record opens.
 *  A material has no page of its own, so its name is plain text. */
export function similarNamePage(kind: SimilarKind, id: string): { href: string } | undefined {
  if (kind === "customer") return { href: `/customers/${id}` };
  if (kind === "vendor") return { href: `/vendors/${id}` };
  if (kind === "brand") return { href: `/catalog/brands/${id}` };
  return undefined;
}
