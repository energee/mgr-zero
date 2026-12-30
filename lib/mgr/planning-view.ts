import { formatDate, isPastDay } from "@/lib/date-format";
import type { StaffRole } from "@/lib/commands/registry";
import type { EmptyState } from "./empty-state";
import { canOpen } from "./nav";
import { batchReleaseForms, type ReleaseBatchRow, type ReleaseDefaults, type ReleaseForm, type ReleaseRow } from "./release-view";
import { hasAnyRole } from "./roles";
import { canDraftMaterialRequirement } from "./supply-workflow";

/** A draft purchase order holding a material, and how much of it in purchase units. */
export type MaterialDraft = { poId: string; poNumber: string; qty: number };

export type MaterialRequirementSnapshot = {
  material_id: string;
  material_name: string | null;
  base_uom: string | null;
  purchase_uom: string | null;
  required: number;
  projected: number;
  on_hand: number;
  on_order: number;
  short: number;
  purchase_units_short: number;
  needed_by: string | null;
  vendor_id: string | null;
  vendor_name: string | null;
  lead_time_days: number | null;
  buy_by: string | null;
  out_of_reach: boolean;
  /** Some brand's label item: never drafted from Planning. */
  label: boolean;
  /** Draft orders already holding a short material. They never lower `short`. */
  drafts?: MaterialDraft[];
};

export type PlanningSnapshot = {
  requirements?: MaterialRequirementSnapshot[];
  horizon?: (string | number)[][];
  reviews?: { key: string; title: string; detail: string; warning?: boolean }[];
  drafts?: { key: string; title: string; detail: string; quantity: string; warning?: boolean }[];
  info?: string;
  /** The brewery's day (YYYY-MM-DD); a gap needed, or a planned batch ready, before it is overdue (#993). */
  today?: string;
  /** Where the back link goes; the live page passes "/more", the inventory leaves it "#". */
  backHref?: string;
  /** The viewer's roles, live only: the empty state links only pages they can
   *  open. The inventory omits them and draws every link row, inert. */
  roles?: readonly StaffRole[];
  /** list_release_batches: planned batches a release can draw on. */
  batches?: ReleaseBatchRow[];
  /** All releases of those unpackaged batches; withdrawal frees a package. */
  releases?: ReleaseRow[];
  /** The brewery's release defaults, which prefill each batch's form. */
  releaseDefaults?: ReleaseDefaults;
};

/** A batch with every package taken reads Released, or Ordering closed when none
 *  is open; otherwise admin and sales can release the remaining packages. */
export type PlanningReleaseView = { key: string; title: string; detail: string; released: boolean; orderingClosed: boolean; canRelease: boolean; form: ReleaseForm;
  /** Ready before the brewery's today: the detail leads with overdue. */
  warning: boolean;
  /** The batch's page, live only for a role that can open Batches. */
  href?: string };

/** The empty list's words, plus the pages where the demand it counts is set up
 *  (`href` only on the live page). */
type PlanningEmpty = EmptyState & { links: { title: string; detail: string; href?: string }[] };

/** One shortage row. orderHref is set on a row past its buy-by date that no
 *  draft holds, for a role that can order: New PO with the vendor, material
 *  and short quantity filled in (#2519). setVendorHref matters only on a row with no vendor: the
 *  Materials page searched to that material (live, a role that can open it),
 *  null (live, a role that cannot: no Set vendor), or undefined (the
 *  inventory: an inert tap). */
export type PlanningRowView = { key: string; title: string; detail: string; quantity: string; warning: boolean; orderHref?: string; setVendorHref?: string | null };

/** The rows that resolve to one vendor (vendor null: no contract and no
 *  default vendor). draftIds are the materials its purchase order would
 *  cover: the rows still in reach of their buy-by date and on no draft yet,
 *  never a label. draftOrders are the drafts already holding the group's rows,
 *  linked for a role that can open Purchase orders. */
export type PlanningGroupView = { key: string; vendor: string | null; rows: PlanningRowView[]; draftIds: string[];
  draftOrders: { key: string; title: string; detail: string; href?: string }[] };

export type PlanningViewModel = {
  /** By vendor name, A to Z, then the rows with no vendor (#1516). */
  groups: PlanningGroupView[];
  horizon?: (string | number)[][];
  reviews?: PlanningSnapshot["reviews"];
  drafts?: PlanningSnapshot["drafts"];
  info?: string;
  backHref?: string;
  empty?: PlanningEmpty;
  releaseBatches?: PlanningReleaseView[];
};

/** The live page asks only for short materials, so an empty list says nothing
 *  about whether any batch or run is planned (#1142). */
const NOTHING_SHORT: EmptyState = { title: "No material shortages" };

/** Where the demand Planning counts is set up, under their nav labels; the
 *  empty state links to them. */
const SETUP_LINKS = [
  { title: "Batches", detail: "Plan a batch so its recipe's ingredients are counted.", href: "/batches" },
  { title: "Packaging", detail: "Schedule a run so its formats' materials are counted.", href: "/packaging" },
  { title: "Materials", detail: "Give each material a default vendor so its shortage can be drafted into a purchase order.", href: "/materials" },
];

const fmt = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 1 });
/** The gap, which the row exists for: a short that rounds to 0 at one decimal still reads as short. */
const shortText = (short: number) => (fmt(short) === "0" ? "<0.1" : fmt(short));

/** New PO filled in with a late row, which Create purchase order leaves out. A label is ordered from the packaging schedule. */
const lateOrderHref = (row: MaterialRequirementSnapshot) =>
  row.out_of_reach && canDraftMaterialRequirement({ ...row, out_of_reach: false })
    ? `/purchase-orders/new?${new URLSearchParams({ vendor: row.vendor_id!, material: row.material_id, qty: String(row.purchase_units_short) })}`
    : undefined;

const leadText = (row: MaterialRequirementSnapshot) =>
  row.lead_time_days === null ? "no lead time set" : `${row.lead_time_days} business day lead${row.buy_by ? ` · buy by ${formatDate(row.buy_by)}` : ""}`;

/** One link per draft order, naming how much of each of the group's materials it holds. */
function draftOrders(rows: MaterialRequirementSnapshot[], canOpenOrders: boolean): PlanningGroupView["draftOrders"] {
  const held = rows.flatMap((row) => (row.drafts ?? []).map((draft) => ({ ...draft,
    text: [draft.qty.toLocaleString("en-US", { maximumFractionDigits: 4 }), row.purchase_uom, row.material_name ?? row.material_id].filter(Boolean).join(" ") })));
  return [...Map.groupBy(held, (draft) => draft.poId)].map(([poId, drafts]) => ({
    key: poId,
    title: drafts[0].poNumber,
    detail: `Draft, not sent · ${drafts.map((draft) => draft.text).join(", ")}`,
    href: canOpenOrders ? `/purchase-orders/${poId}` : undefined,
  }));
}

export function toPlanningViewProps(snapshot: PlanningSnapshot): PlanningViewModel {
  const { roles } = snapshot;
  // Whoever can open Purchase orders can also create one (Admin and Warehouse).
  const canOpenOrders = roles !== undefined && canOpen(roles, "/purchase-orders");
  const shortages = (snapshot.requirements ?? []).filter((row) => row.short > 0);
  const byVendor = Map.groupBy(shortages, (row) => row.vendor_id);
  const groups = [...byVendor].map(([vendorId, rows]) => ({
    key: vendorId ?? "no-vendor",
    vendor: vendorId ? (rows[0].vendor_name ?? vendorId) : null,
    draftIds: rows.filter(canDraftMaterialRequirement).map((row) => row.material_id),
    draftOrders: draftOrders(rows, canOpenOrders),
    rows: rows.map((row): PlanningRowView => {
      const overdue = Boolean(snapshot.today && row.needed_by && row.needed_by < snapshot.today);
      const title = row.material_name ?? row.material_id;
      // Every figure carries the base unit ("44 lb"), or stands bare without one.
      const unit = (value: string) => (row.base_uom ? `${value} ${row.base_uom}` : value);
      return {
        key: row.material_id,
        title,
        detail: [
          overdue ? "overdue" : undefined,
          row.out_of_reach ? "past the buy-by date" : undefined,
          row.out_of_reach && !row.drafts?.length ? "left off the purchase order" : undefined,
          row.needed_by ? `needed by ${formatDate(row.needed_by)}` : undefined,
          `need ${unit(fmt(row.required))} · on hand ${unit(fmt(row.on_hand))} · on order ${unit(fmt(row.on_order))} · short ${unit(shortText(row.short))}`,
          row.projected > 0 ? `includes ${fmt(row.projected)} projected` : undefined,
          // The group heading names the vendor; a row keeps only its timing.
          vendorId ? leadText(row) : undefined,
          row.label ? "order from the packaging schedule" : undefined,
        ].filter(Boolean).join(" · "),
        quantity: `${fmt(row.purchase_units_short)} ${row.purchase_uom ?? ""}`.trim(),
        warning: !vendorId || row.out_of_reach || overdue,
        orderHref: canOpenOrders ? lateOrderHref(row) : undefined,
        // A material's default vendor is set in its Edit sheet on Materials.
        setVendorHref: vendorId || !roles ? undefined : canOpen(roles, "/materials") ? `/materials?q=${encodeURIComponent(title)}` : null,
      };
    }),
  }));
  // A to Z by vendor; the rows no vendor can draft come last.
  groups.sort((a, b) => (a.vendor === null ? 1 : b.vendor === null ? -1 : a.vendor.localeCompare(b.vendor)));
  // Live, drop the links a role's nav hides (Batches is Brewer's). No roles is
  // the inventory: every row, without hrefs, as fixtures draw links.
  const links = roles
    ? SETUP_LINKS.filter((link) => canOpen(roles, link.href))
    : SETUP_LINKS.map((link) => ({ title: link.title, detail: link.detail }));
  // The inventory (no roles) draws the verb, inert; live, only admin and sales release.
  const canRelease = !roles || hasAnyRole(roles, ["admin", "sales"]);
  // Batches is Brewer's: a role that cannot open it gets the title as plain text.
  const linkBatches = roles !== undefined && canOpen(roles, "/batches");
  const releaseBatches = snapshot.batches && batchReleaseForms(snapshot.batches, snapshot.today, snapshot.releases, snapshot.releaseDefaults).map(({ title, detail, released, orderingClosed, ...form }) => {
    const overdue = isPastDay(form.shipsFrom, snapshot.today);
    return {
      key: form.key, title, detail: overdue ? `overdue · ${detail}` : detail, released, orderingClosed, canRelease, form, warning: overdue,
      href: linkBatches ? `/batches/${form.batchId}` : undefined,
    };
  });
  return {
    groups,
    releaseBatches,
    horizon: snapshot.horizon,
    reviews: snapshot.reviews,
    drafts: snapshot.drafts,
    info: snapshot.info,
    backHref: snapshot.backHref,
    empty: groups.length === 0 && !snapshot.horizon ? { ...NOTHING_SHORT, links } : undefined,
  };
}
