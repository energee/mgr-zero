// lib/mgr/materials-view.ts — shared material picker labels, ordering and empty recovery.
import type { PickEmpty } from "@/components/mgr/e";

/** The note under an empty Material picker (New PO, Add contract, recipe
 *  ingredient). Every role that opens those forms may add a material, so it
 *  always links Materials; with no `href` the link is inert. */
export const noMaterialsPick = (href?: string): PickEmpty => ({ text: "No materials yet.", label: "Add a material", href });

const INGREDIENT_ORDER = ["malt", "hop", "yeast", "adjunct", "chemical", "other"];
const MATERIAL_ORDER = {
  ingredient: INGREDIENT_ORDER,
  water: ["chemical", "malt", "hop", "yeast", "adjunct", "other"],
  dry_hop: ["hop", "malt", "yeast", "adjunct", "chemical", "other"],
  fermentation: ["yeast", "adjunct", "malt", "hop", "chemical", "other"],
  other: INGREDIENT_ORDER,
};

/** Likely kinds first, names within each kind, packaging last. Never removes an offered material. */
export function materialPickOptions(materials: readonly { id: string; name: string; category?: string }[], use: keyof typeof MATERIAL_ORDER) {
  const order = MATERIAL_ORDER[use];
  const rank = (category?: string) => {
    if (category === "packaging") return order.length + 1;
    const at = order.indexOf(category ?? "");
    return at < 0 ? order.length : at;
  };
  return materials.toSorted((a, b) => rank(a.category) - rank(b.category) || a.name.localeCompare(b.name))
    .map(material => ({ value: material.id, label: material.category ? `${material.name} · ${material.category}` : material.name }));
}
