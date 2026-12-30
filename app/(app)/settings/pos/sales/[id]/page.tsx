import { formatDateTime } from "@/lib/date-format";
import { PosSaleDetailView } from "@/components/mgr/views/pos";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { money } from "@/lib/mgr/money";
import { canOpen } from "@/lib/mgr/nav";
import { orNotFound } from "@/lib/mgr/not-found";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import { bblExact } from "@/lib/volume";
import "@/lib/commands/all";
import { cache } from "react";

const getSaleData = cache(async function getSaleData(id: string) {
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  const data = await orNotFound(runCommand("get_pos_sale", { saleId: id }, ctx, "this Square sale")) as SaleDetail;
  return { brewery, data, title: `Square ${data.sale.factKind} ${data.sale.externalOrderId}` };
});

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { title } = await getSaleData(id);
  return { title };
}

type Sale = { id: string; factKind: "sale" | "return"; externalOrderId: string; externalLineId: string; itemName: string; variationName: string; factStatus: string; mappingLabel: string | null; mappingStatus: "mapped" | "queued" | "ignored" | "unsupported" | "removed"; grossCents: number | null; locationName: string; soldAt: string; quantity: string | null; expectedBbl: number | null; servingOunces: number | null; sourceOrderId: string | null; sourceLineId: string | null; sourceVersion: string | null; current: boolean };
type SaleDetail = { sale: Sale; revisions: Sale[] };

/** Barrels at the four decimals the weekly count shows. Two-decimal ounces hide the rounding in a package's stored barrels (a 12 oz can reads back as 11.99998592 oz). */
function expectedConsumption(sale: Sale): string {
  // Only an accepted fact can be mapped into barrels.
  if (sale.factStatus !== "accepted") return "None · this fact is not counted";
  if (sale.expectedBbl == null) return "Not available until mapped";
  const barrels = bblExact(sale.expectedBbl, 4);
  return sale.servingOunces == null ? barrels : `${barrels} · ${Number(sale.servingOunces.toFixed(2))} oz`;
}

export default async function PosSalePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { brewery, data, title } = await getSaleData(id);
  const sale = data.sale;
  // Point of sale is admin-only; Warehouse can read a sale, so its back link goes to Menu (#444).
  const back = canOpen(brewery.roles, "/settings/pos") ? { href: "/settings/pos", label: "Point of sale" } : { href: "/menu", label: "Menu" };
  return <PosSaleDetailView backHref={back.href} backLabel={back.label} title={title} sale={{
    id: sale.id, label: `${sale.itemName} · ${sale.variationName}`, detail: `${sale.factStatus} · ${sale.mappingLabel ?? sale.mappingStatus}`,
    amount: sale.grossCents == null ? "No amount" : money(sale.grossCents), status: sale.mappingStatus,
    location: sale.locationName, soldAt: formatDateTime(sale.soldAt, brewery.timeZone), quantity: sale.quantity ?? "Not supplied",
    expected: expectedConsumption(sale),
    source: `order ${sale.externalOrderId} · line ${sale.externalLineId}${sale.sourceVersion === null ? "" : ` · revision ${sale.sourceVersion}`}${sale.sourceOrderId ? ` · returns order ${sale.sourceOrderId} line ${sale.sourceLineId ?? "unknown"}` : ""}`,
  }} revisions={data.revisions.map(row => ({
    id: row.id, label: `Revision${row.sourceVersion === null ? "" : ` ${row.sourceVersion}`} · ${row.factKind} · ${row.itemName} · ${row.variationName}`,
    detail: `${row.factStatus} · ${row.quantity ?? "no quantity"} · ${row.mappingLabel ?? row.mappingStatus} · line ${row.externalLineId}`,
    current: row.current,
  }))} />;
}
