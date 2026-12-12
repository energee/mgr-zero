// lib/mgr/materials-on-hand-view.ts — view-model for Materials on hand, and
// its Type pick (?category= narrows list_materials). Each material from
// list_materials, with on hand summed across bins, becomes one RecordTable
// row: name, type, on hand in its base unit, lot tracking and status.
import type { ListScope } from "@/components/mgr/list-controls";
import type { EmptyState } from "./empty-state";
import { MATERIAL_CATEGORIES, type PackName } from "./enums";
import { sentenceCase } from "./labels";
import { unitWord } from "./pack-qty";

/** One material as the page reads it: its definition and its summed on hand. */
export type MaterialsOnHandMaterial = {
  key: string;
  name: string;
  category: string;
  /** The base unit on hand is counted in. */
  unit: string;
  /** The word one purchase unit is sold by (materials.pack_name); it names an "each" unit (unitWord). */
  packName?: PackName | null;
  onHand: number;
  lotTracked: boolean;
  active: boolean;
};

export type MaterialsOnHandRowView = {
  key: string;
  name: string;
  type: string;
  /** "1,262.5 lb": thousands separated, at most two decimals, then the unit word. */
  onHand: string;
  /** What On hand sorts by: the unit word, then the figure to four fixed decimals ("lb 1262.5000"),
   *  so the table's natural-text sort groups each unit and orders its figures. */
  onHandSort: string;
  /** "Yes" for a lot-tracked material, else null (an empty cell). */
  lots: string | null;
  status: "Active" | "Inactive";
};

export type MaterialsOnHandViewModel = {
  backHref?: string;
  purchaseOrdersHref?: string | null;
  rows: MaterialsOnHandRowView[];
  empty?: EmptyState;
};

export type MaterialsOnHandSnapshot = {
  backHref?: string;
  /** Undefined keeps inventory navigation inert; null means the caller cannot open Purchase orders. */
  purchaseOrdersHref?: string | null;
  rows?: MaterialsOnHandMaterial[];
  /** A search or type is on, so an empty list means no match, not no materials. */
  filtered?: boolean;
};

function toRow(m: MaterialsOnHandMaterial): MaterialsOnHandRowView {
  const unit = unitWord(m.unit, m.packName);
  return {
    key: m.key,
    name: m.name,
    type: sentenceCase(m.category),
    onHand: `${m.onHand.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${unit}`,
    onHandSort: `${unit} ${m.onHand.toFixed(4)}`,
    lots: m.lotTracked ? "Yes" : null,
    status: m.active ? "Active" : "Inactive",
  };
}

export function toMaterialsOnHandViewProps(s: MaterialsOnHandSnapshot): MaterialsOnHandViewModel {
  const rows = (s.rows ?? []).map(toRow);
  const empty = rows.length > 0 ? undefined : { title: s.filtered ? "No materials match" : "No materials yet" };
  const purchaseOrdersHref = s.purchaseOrdersHref === undefined ? "#" : s.purchaseOrdersHref;
  return { backHref: s.backHref, purchaseOrdersHref: s.filtered || rows.length ? undefined : purchaseOrdersHref, rows, empty };
}

/** The Type pick over the list: All types, then each material kind. Live,
 *  `href` links each option; the inventory leaves it out and the pick stays inert. */
export function toMaterialsScopes({ category, href }: { category: string; href?: (patch: { category: "" | (typeof MATERIAL_CATEGORIES)[number] }) => string }): ListScope[] {
  return [{
    label: "Type",
    value: category,
    options: (["", ...MATERIAL_CATEGORIES] as const).map((value) => ({ value, label: value ? sentenceCase(value) : "All types", href: href?.({ category: value }) })),
  }];
}
