// lib/mgr/brand-sells-view.ts — view-model for the Brand page's "Sells as"
// section. list_brands (one row: SKUs, pours, price group), packaged
// list_formats (with components) and list_channel_prices paint one switch per
// packaged format, the packages inside each switched-on format, and the
// group's pours, each with its prices. sellsAsCommand turns a switch into
// create_sku or update_sku; pours and prices are edited on /pricing.
// Open releases and expired releases of unpackaged batches stay under their SKU.
// Each row also says whether portal buyers see it (#2517), the rule portal_catalog
// applies: a price on their sale channel, and stock ordering on or an open release.
import { money } from "./money";
import { releaseRowView, unwithdrawnReleases, type ReleaseRow } from "./release-view";
import { kegPoolWarning, skuCreateCommand } from "./sku-view";
import { brandHasPriceGroup } from "./administration-workflow";

export type SellsAsRow = {
  formatId: string;
  name: string;
  /** The brand has an active SKU in this format. */
  on: boolean;
  /** Set when a SKU exists, active or not; switching on reuses it. */
  skuId?: string;
  /** "DTC $22.00 · Wholesale $18.00", or "Unpriced". */
  prices: string;
  /** Whether a portal buyer on a priced sale channel sees it; a sold-out release still shows. The row shows it only while `on`. */
  portal: "On the portal" | "Not on the portal";
  /** Set on a keg SKU with no pool. The row shows it only while `on`, which a tap on the switch changes at once. */
  warning?: string;
  /** The SKU's unwithdrawn portal releases, each a row under it; key is the release id. */
  releases: { key: string; title: string; detail: string }[];
};

export type BrandSellsModel = {
  packages: SellsAsRow[];
  /** One read-only line per child of a switched-on composed format: "Four Pack · 6 per Case". */
  contents: { key: string; label: string; prices: string }[];
  pours: { key: string; name: string; size: string; prices: string }[];
  priceGroupHref: string;
  /** The brand has no price group: nothing it sells has a price. */
  unpriced: boolean;
};

export type BrandSellsSnapshot = {
  brand: {
    id: string;
    price_group_id: string | null;
    skus: { id: string; format_id: string; active: boolean; upc: string | null; keg_pool_id?: string | null; portal_from_stock?: boolean }[];
    pours: { id: string; name: string; ounces: number | string }[];
  };
  /** list_formats({ basis: "packaged" }), alphabetical. */
  formats: { id: string; name: string; package_type?: string | null; components: { parent_format_id: string; child_format_id: string; qty: number | string }[] }[];
  /** list_channel_prices rows. */
  prices: { sale_channel_id: string; price_group_id: string; format_id: string; unit_price_cents: number }[];
  /** list_sale_channels, in display order. */
  channels: { id: string; name: string; system_code?: string | null }[];
  /** Open releases and closed releases of unpackaged batches for these SKUs; absent for a role that cannot release. */
  releases?: ReleaseRow[];
};

/** A package has a price if any channel has a saved cell for this group and format. */
export function pricesByPackage(prices: BrandSellsSnapshot["prices"]) {
  const cells = Map.groupBy(prices, p => `${p.price_group_id}:${p.format_id}`);
  return (groupId: string | null, formatId: string) => cells.get(`${groupId}:${formatId}`);
}

export function toBrandSellsModel({ brand, formats, prices, channels, releases = [] }: BrandSellsSnapshot): BrandSellsModel {
  const group = brand.price_group_id;
  const visibleReleases = unwithdrawnReleases(releases);
  const pricesFor = pricesByPackage(prices);
  function pricesOf(formatId: string) {
    const cells = pricesFor(group, formatId);
    if (!cells) return "Unpriced";
    return channels.flatMap(channel => {
      const cell = cells.find(p => p.sale_channel_id === channel.id);
      return cell ? [`${channel.name} ${money(cell.unit_price_cents)}`] : [];
    }).join(" · ") || "Unpriced";
  }
  // A Taproom price alone does not count: wholesale buyers never see it. A customer account put on
  // the Taproom channel would, but that is not a wholesale buyer.
  const buyerChannels = new Set(channels.filter((c) => c.system_code !== "taproom").map((c) => c.id));
  const pricedForBuyers = (formatId: string) => pricesFor(group, formatId)?.some(p => buyerChannels.has(p.sale_channel_id));
  const names = new Map(formats.map((f) => [f.id, f.name]));
  // A format inside another (Four Pack in Case) sells from its parent's stock,
  // so it gets no switch of its own; a SKU already made in it stays switchable.
  const children = new Set(formats.flatMap((f) => f.components.map((c) => c.child_format_id)));
  const packages = formats.flatMap((f): SellsAsRow[] => {
    const sku = brand.skus.find((s) => s.format_id === f.id);
    if (children.has(f.id) && !sku) return [];
    const skuReleases = sku ? visibleReleases.filter((r) => r.sku_id === sku.id) : [];
    // A format's first switch-on creates a SKU that is orderable from stock.
    const orderable = (sku?.portal_from_stock ?? true) || skuReleases.some(r => r.open);
    return [{
      formatId: f.id, name: f.name, on: sku?.active ?? false, skuId: sku?.id, prices: pricesOf(f.id),
      portal: orderable && pricedForBuyers(f.id) ? "On the portal" : "Not on the portal",
      warning: sku && kegPoolWarning(f.package_type, sku.keg_pool_id),
      releases: skuReleases.map(releaseRowView),
    }];
  });
  const switchedOn = new Set(packages.filter((p) => p.on).map((p) => p.formatId));
  return {
    packages,
    contents: formats.filter((f) => switchedOn.has(f.id)).flatMap((f) => f.components.map((c) => ({
      key: `${f.id}:${c.child_format_id}`,
      label: `${names.get(c.child_format_id)} · ${Number(c.qty)} per ${f.name}`,
      prices: pricesOf(c.child_format_id),
    }))),
    pours: brand.pours.map((p) => ({ key: p.id, name: p.name, size: `${Number(p.ounces)} oz`, prices: pricesOf(p.id) })),
    priceGroupHref: group ? `/pricing?group=${group}` : "/pricing",
    unpriced: !brandHasPriceGroup(brand),
  };
}

/**
 * The command one switch sends: create_sku when the format has no SKU yet,
 * else change only the active state so a stale switch cannot overwrite later edits.
 */
export function sellsAsCommand(row: SellsAsRow, on: boolean, brandId: string) {
  if (!row.skuId) {
    const { name, input } = skuCreateCommand({ brandId, formatId: row.formatId, name: "", upc: "" });
    return { name, input };
  }
  return { name: "update_sku", input: { skuId: row.skuId, active: on } };
}
