import { cache } from "react";
import { E } from "@/components/mgr/e";
import { InventoryDetailView } from "@/components/mgr/views/inventory-detail";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { canRun } from "@/lib/commands/registry";
import { runPageQuery, requirePagePermission } from "@/lib/mgr/page-query";
import { orNotFound } from "@/lib/mgr/not-found";
import { canReverseMovement, movementCountHref, movementSourceHref, opensSource, toInventoryDetailViewProps, type InventoryMovement } from "@/lib/mgr/inventory-detail-view";
import "@/lib/commands/all";
import { ReversalForm } from "../reversal-form";
import { numberedHistoryPage, pageNumber, pageSize, type NumberedHistoryPage } from "@/lib/mgr/history-page";

type Props = {
  params: Promise<{ id: string }>; searchParams: Promise<{ page?: string | string[]; limit?: string | string[]; movement?: string }>;
};

export async function generateMetadata({ params, searchParams }: Props) {
  const { id } = await params;
  const { page, limit, movement } = await searchParams;
  const { sku } = await getInventoryDetailPageData(id, pageNumber(page), pageSize(limit), movement);
  return { title: sku.name };
}

const getInventoryDetailPageData = cache(async function getInventoryDetailPageData(id: string, page: number, limit: number, movement?: string) {
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  requirePagePermission(ctx, "get_inventory_sku", "this SKU");
  const sku = await orNotFound(runPageQuery("get_inventory_sku", { skuId: id }, ctx)) as { id: string; name: string; active: boolean };
  const [onHand, atp, movements, binOnHand, bins] = await Promise.all([
    runPageQuery("get_on_hand", { skuId: id }, ctx), runPageQuery("get_atp", { skuId: id }, ctx),
    orNotFound(runPageQuery("list_movements", { skuId: id, movementId: movement, page, limit }, ctx)),
    runPageQuery("get_bin_on_hand", { skuId: id }, ctx),
    runPageQuery("list_bins", {}, ctx),
  ]) as [{ location_id: string; qty: number; locations: { name: string } | null }[], { qty: number; on_tap: number }[], NumberedHistoryPage<InventoryMovement>, { location_id: string; bin_id: string; qty: number }[], { id: string; name: string }[]];
  return { brewery, ctx, sku, onHand, atp, movements, binOnHand, bins };
});

export default async function InventoryDetailPage({ params, searchParams }: Props) {
  const { id } = await params;
  const { page: rawPage, limit: rawLimit, movement } = await searchParams;
  const currentPage = pageNumber(rawPage), limit = pageSize(rawLimit);
  const { brewery, ctx, sku, onHand, atp, movements, binOnHand, bins } = await getInventoryDetailPageData(id, currentPage, limit, movement);
  const href = `/inventory/${id}`;
  const page = numberedHistoryPage(movements, href, currentPage, limit, { movement });
  const canOpenCounts = canRun(ctx, "get_taproom_count_snapshot");
  const canOpenRuns = canRun(ctx, "get_packaging_run");
  const canMove = brewery.roles.includes("admin") || brewery.roles.includes("warehouse");
  return <InventoryDetailView roles={brewery.roles} model={toInventoryDetailViewProps({ sku, onHand, atp, binOnHand, bins, movements: page.rows, backHref: "/inventory", timeZone: brewery.timeZone, canOpenRuns })}
    // Finished goods' Record movement, opened on this SKU (#1507).
    headerAction={canMove && sku.active ? E.btn("Record movement", "p", `/inventory?recordMovement=1&skuId=${id}`) : null}
    // A correction pair links each entry to the pair (?movement= selects both).
    movementAction={(m, name) => {
      if (m.compensates_id) return E.act(E.verb("Open original", name), "primary", `${href}?movement=${m.compensates_id}`);
      if (m.reversed_by) return E.act(E.verb("Open correction", name), "primary", `${href}?movement=${m.id}`);
      if (canReverseMovement(m)) return canMove ? <ReversalForm movement={m} name={name} /> : "Read only";
      if (m.type === "sale_removal" && m.ref) return E.act(E.verb("Return shipment", name), "primary", `/orders/${m.ref}`);
      // Corrected where it was made: open the document it came from.
      if (opensSource(m, canOpenRuns)) return E.act(E.verb(m.ref_label, name), "primary", movementSourceHref(m, canOpenRuns));
      const count = canOpenCounts && movementCountHref(m);
      if (count) return E.act(E.verb("Open count", name), "primary", count);
      return <span className="max-w-40 text-xs text-muted-foreground">Not reversible here</span>;
    }}
    pagination={page.pagination}
    footer={movement && E.btn("All movements", "g", href)} />;
}
