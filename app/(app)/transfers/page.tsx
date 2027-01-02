// app/(app)/transfers/page.tsx — Work › Transfers: stock transfers between
// two locations (list_stock_transfers), newest first, each opening its own
// page; New transfer is new-transfer-form.tsx → create_stock_transfer, which
// starts From bin on stock read by get_bin_on_hand and offers the empty kegs
// read by get_keg_fleet. Its empty SKU picker links Catalog only for a user who may create a SKU.
import { TransfersView } from "@/components/mgr/views/transfers";
import { workHrefsFor } from "@/components/mgr/work-tabs";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { canRun } from "@/lib/commands/registry";
import type { EmptyKegStock } from "@/lib/mgr/new-transfer-view";
import { skuLabel } from "@/lib/mgr/finished-goods-view";
import { requirePagePermission, runPageQuery as runCommand } from "@/lib/mgr/page-query";
import { singleTransferSku, toTransfersViewProps } from "@/lib/mgr/transfers-view";
import "@/lib/commands/all";
import { NewTransferForm } from "./new-transfer-form";
import { navTitle } from "@/lib/mgr/nav";

export const metadata = { title: navTitle("/transfers") };

type Transfer = { id: string; transfer_no: number | null; status: string; created_at: string; received_at: string | null; from_location_id: string; to_location_id: string; stock_transfer_lines: { sku_id: string | null }[] };
type Location = { id: string; name: string; uses: string[] };
type Bin = { id: string; location_id: string; name: string };
type Fleet = { pools: { id: string; name: string }[]; rows: Omit<EmptyKegStock, "pool_name">[] };
type Sku = { id: string; name: string; brands: { name: string } | null; formats: { package_type: string } | null };

export default async function TransfersPage({ searchParams }: { searchParams: Promise<{ newTransfer?: string }> }) {
  const { newTransfer } = await searchParams;
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  requirePagePermission(ctx, "list_stock_transfers", "Transfers");
  const [transfers, locations, bins, skus, onHand, fleet] = (await Promise.all([
    runCommand("list_stock_transfers", {}, ctx), runCommand("list_locations", {}, ctx), runCommand("list_bins", {}, ctx), runCommand("list_skus", {}, ctx),
    runCommand("get_bin_on_hand", {}, ctx), canRun(ctx, "create_stock_transfer") ? runCommand("get_keg_fleet", {}, ctx) : null,
  ])) as [Transfer[], Location[], Bin[], Sku[], { location_id: string; bin_id: string; sku_id: string; qty: string }[], Fleet | null];
  const poolName = new Map(fleet?.pools.map((pool) => [pool.id, pool.name]));
  const skuOptions = skus.map(s => ({ id: s.id, label: skuLabel(s), whole: s.formats?.package_type === "keg" ? "kegs" as const : undefined }));
  const skuById = new Map(skuOptions.map(s => [s.id, s.label]));
  const locationById = new Map(locations.map((l) => [l.id, l.name]));
  const locName = (id: string) => locationById.get(id) ?? "—";
  return (
    <TransfersView
      model={toTransfersViewProps({
        roles: ctx.roles,
        timeZone: brewery.timeZone,
        transfers: transfers.map((t) => ({
          id: t.id,
          transfer_no: t.transfer_no,
          status: t.status,
          created_at: t.created_at,
          received_at: t.received_at,
          sku: singleTransferSku(t.stock_transfer_lines, skuById),
          from_name: locName(t.from_location_id),
          to_name: locName(t.to_location_id),
          line_count: t.stock_transfer_lines.length,
        })),
      })}
      createAction={fleet ? <NewTransferForm autoOpen={newTransfer === "1"} locations={locations} bins={bins} skus={skuOptions} kegs={fleet.rows.map((r) => ({ ...r, pool_name: poolName.get(r.pool_id) ?? "" }))} onHand={onHand} skusHref={canRun(ctx, "create_sku") ? "/catalog" : null} /> : null}
      workHrefs={workHrefsFor(brewery.roles)}
      linkRows
    />
  );
}
