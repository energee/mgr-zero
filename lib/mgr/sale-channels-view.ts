// lib/mgr/sale-channels-view.ts — view-model for Sale channels.
// list_sale_channels paints the domain; optional movements are inventory copy.
// A row is deletable only where delete_sale_channel would succeed (#1207).
// CHANNEL_IN_USE_RULE is the one wording of the delete refusal; only the
// delete confirm states it, never the list (#1518).
import type { EmptyState } from "./empty-state";
import { plural } from "./plural";
import { sentenceCase } from "./labels";
import { money } from "./money";

/** New wholesale accounts and the price grid start on the same sale channel. */
export const defaultChannel = (channels: { id: string; name: string }[]) =>
  channels.find(c => c.name === "Wholesale")?.id ?? channels[0]?.id ?? "";

export type SaleChannelsRowView = {
  key: string;
  title: string;
  detail: string;
  href?: string;
  /** Delete is offered: the role may delete, nothing uses the channel, and it
   *  is not the system Taproom channel. */
  deletable: boolean;
};

/** Why a delete is refused: inventory_movements, customers, orders,
 *  channel_prices and pos_menus all reference the channel, and each foreign
 *  key blocks the delete; delete_sale_channel also refuses the system Taproom
 *  channel (lib/commands/catalog.ts). */
export const CHANNEL_IN_USE_RULE = "A channel in use cannot be deleted, nor can the system Taproom channel.";

export type SaleChannelsViewModel = {
  backHref?: string;
  rows: SaleChannelsRowView[];
  empty?: EmptyState;
};

export type SaleChannelsSnapshot = {
  backHref?: string;
  /** Set by canRun for delete_sale_channel. */
  canDelete?: boolean;
  channels: {
    id: string;
    name: string;
    tax_treatment: string;
    /** A record references the channel, so a foreign key refuses its delete. */
    in_use: boolean;
    /** 'taproom' marks the system Taproom channel, which is never deleted. */
    system_code: string | null;
    /** Fee per one-way keg on the channel's wholesale orders; 0 bills none. */
    one_way_keg_fee_cents: number;
    /** Whether the channel's orders ship on pallets; absent reads as true. */
    pallets?: boolean;
    /** Inventory: movement count on the nav. Live omits this. */
    movements?: number;
  }[];
};

function detail(c: SaleChannelsSnapshot["channels"][number]): string {
  const fee = c.one_way_keg_fee_cents > 0 ? ` · One-way keg fee ${money(c.one_way_keg_fee_cents)}` : "";
  const label = `Tax treatment: ${sentenceCase(c.tax_treatment)}${fee}`;
  return c.movements != null ? `${label} · ${plural(c.movements, "movement")}` : label;
}

/** Map a list_sale_channels payload onto SaleChannelsView. */
export function toSaleChannelsViewProps({ channels, backHref, canDelete = false }: SaleChannelsSnapshot): SaleChannelsViewModel {
  const rows = channels.map((c) => ({
    key: c.id,
    title: c.name,
    detail: detail(c),
    deletable: canDelete && !c.in_use && c.system_code === null,
  }));
  return {
    backHref,
    empty: channels.length === 0 ? { title: "No sale channels yet" } : undefined,
    rows,
  };
}
