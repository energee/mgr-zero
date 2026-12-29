// lib/mgr/materials-on-hand-view.ts — view-model for Materials on hand, and
// its Type pick (?category= narrows list_materials). Each material from
// list_materials, with on hand summed across bins, becomes one RecordTable
// row: name, type, on hand in its base unit, lot tracking and status.
import type { ListScope } from "@/components/mgr/list-controls";
import type { EmptyState } from "./empty-state";
import { MATERIAL_CATEGORIES, type PackName } from "./enums";
import { sentenceCase } from "./labels";
import { unitWord } from "./pack-qty";
import { formatDate } from "@/lib/date-format";
import type { StaffRole } from "@/lib/commands/registry";
import { canOpen } from "./nav";

export type MaterialStockLot = { material_id: string; lot_id: string; lot_code: string; received_on: string | null; qty: number };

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
  /** Lot count when stock remains, "Yes" when tracked without stock, else an empty cell. */
  lots: string | null;
  lotDetails?: { id: string; code: string; detail: string; href?: string }[];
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
  lots?: MaterialStockLot[];
  roles?: readonly StaffRole[];
  /** A search or type is on, so an empty list means no match, not no materials. */
  filtered?: boolean;
};

function toRow(m: MaterialsOnHandMaterial, lots: MaterialStockLot[], roles: readonly StaffRole[], live: boolean): MaterialsOnHandRowView {
  const unit = unitWord(m.unit, m.packName);
  let lotLabel: string | null = m.lotTracked ? "Yes" : null;
  if (lots.length) lotLabel = `${lots.length} ${lots.length === 1 ? "lot" : "lots"}`;
  return {
    key: m.key,
    name: m.name,
    type: sentenceCase(m.category),
    onHand: `${m.onHand.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${unit}`,
    onHandSort: `${unit} ${m.onHand.toFixed(4)}`,
    lots: lotLabel,
    ...(lots.length ? { lotDetails: lots.map(lot => {
      const href = `/compliance/material-lots/${lot.lot_id}`;
      return {
        id: lot.lot_id, code: lot.lot_code,
        detail: [`${lot.qty.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${unit} left`, lot.received_on ? `received ${formatDate(lot.received_on)}` : "Received date not recorded"].join(" · "),
        href: live && canOpen(roles, href) ? href : undefined,
      };
    }) } : {}),
    status: m.active ? "Active" : "Inactive",
  };
}

export function toMaterialsOnHandViewProps(s: MaterialsOnHandSnapshot): MaterialsOnHandViewModel {
  const lotsByMaterial = Map.groupBy(s.lots ?? [], lot => lot.material_id);
  const rows = (s.rows ?? []).map(material => toRow(material, lotsByMaterial.get(material.key) ?? [], s.roles ?? [], Boolean(s.backHref)));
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
