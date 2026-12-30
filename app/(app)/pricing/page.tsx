// app/(app)/pricing/page.tsx — Price groups (screen record): the price grid,
// one sale channel at a time (?channel=<id>, Wholesale when available), price
// groups down and formats across. Reads list_sale_channels, list_price_groups,
// list_formats, list_channel_prices (the whole grid in one read) and
// list_price_group_barcodes; Catalog's and Brand's pricing links check the same reads
// (PRICING_READS in app/(app)/catalog/brands/[id]/brand-detail.tsx). PriceGroupsView draws the
// tabs and table; this page fills its slots: every cell edits in place through set_channel_price /
// clear_channel_price (PriceCellForm keeps its feedback across a refresh),
// a pour column on a group without that pour opens PourForm
// with the name filled in, and each group name opens GroupForm, which also
// creates. ?from=catalog sends the back link to Catalog (pricingBack), and the
// channel tabs keep it. ?group=<id> opens that group's editor for Edit pours.
import { PriceGroupsView, addPourTrigger } from "@/components/mgr/views/price-groups";
import { pricingBack, toPriceGroupsViewProps } from "@/lib/mgr/price-groups-view";
import { toPriceGroupViewProps } from "@/lib/mgr/price-group-view";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import "@/lib/commands/all";
import { PourForm } from "@/app/(app)/catalog/pour-form";
import { PriceCellForm } from "./price-cell-form";
import { GroupForm } from "./group-form";
import type { PriceGroupBarcode, PriceGroupRow, PriceGroupsSnapshot } from "@/lib/mgr/price-groups-view";
import { navTitle } from "@/lib/mgr/nav";
import { canRun } from "@/lib/commands/registry";
import { BrandPriceGroupAssignment } from "@/app/(app)/catalog/brand-price-group-assignment";

export const metadata = { title: navTitle("/pricing") };

export default async function PricingPage({ searchParams }: { searchParams?: Promise<{ channel?: string; from?: string; group?: string }> } = {}) {
  const { channel: channelId, from, group } = (await searchParams) ?? {};
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  const canManagePrices = canRun(ctx, "upsert_price_group");
  const canManagePours = canManagePrices && canRun(ctx, "upsert_format");
  const [channels, groups, formats, cells, barcodes, brands] = (await Promise.all([
    runCommand("list_sale_channels", {}, ctx), runCommand("list_price_groups", {}, ctx), runCommand("list_formats", {}, ctx), runCommand("list_channel_prices", {}, ctx),
    runCommand("list_price_group_barcodes", {}, ctx),
    canManagePrices ? runCommand("list_brands", {}, ctx) : Promise.resolve([]),
  ])) as [PriceGroupsSnapshot["channels"], PriceGroupRow[], PriceGroupsSnapshot["formats"], PriceGroupsSnapshot["cells"], PriceGroupBarcode[], { id: string; name: string; price_group_id: string | null }[]];
  const snapshot = { channels, groups, formats, cells, barcodes };
  const model = toPriceGroupsViewProps({ ...snapshot, channelId, channelHref: (id) => `/pricing?channel=${id}${from === "catalog" ? "&from=catalog" : ""}` });
  // One editor model per group, not per group per channel.
  const groupModel = new Map(groups.map((g) => [g.id, toPriceGroupViewProps({ ...snapshot, groupId: g.id })]));
  return (
    <PriceGroupsView
      model={model}
      back={pricingBack(from)}
      createAction={canManagePrices ? <div className="flex flex-wrap gap-2">
        <BrandPriceGroupAssignment brands={brands} groups={groups} />
        <GroupForm model={toPriceGroupViewProps(snapshot)} canManagePours={canManagePours} />
      </div> : null}
      renderGroup={(row) => <GroupForm groupId={row.id} model={groupModel.get(row.id)!} defaultOpen={row.id === group} readOnly={!canManagePrices} canManagePours={canManagePours} />}
      // PriceGroupsView asks for a cell only where the row has a format.
      renderCell={(channel, row, col, value) => canManagePrices
        ? <PriceCellForm key={`${channel.id}:${row.id}:${row.formatIds[col]}`} saleChannelId={channel.id} priceGroupId={row.id} formatId={row.formatIds[col]!} value={value} groupName={row.name} formatName={model.formats[col]!} channelName={channel.name} />
        : <span className="tabular-nums">{value === null ? "—" : `$${value}`}</span>}
      renderAddPour={(row, pour) => canManagePours ? <PourForm priceGroupId={row.id} groupName={row.name} name={pour} trigger={addPourTrigger(pour, row.name)} /> : "—"}
    />
  );
}
