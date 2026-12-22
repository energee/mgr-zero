import { notFound } from "next/navigation";
import { getActiveBrewery } from "@/lib/brewery";
import { E } from "@/components/mgr/e";
import { buildContext } from "@/lib/commands/context";
import { dollarsInput, money } from "@/lib/mgr/money";
import { orNotFound } from "@/lib/mgr/not-found";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import "@/lib/commands/all";
import { PosItemControl, PosRouteSheet } from "@/components/mgr/views/pos-controls";
import { navTitle } from "@/lib/mgr/nav";
import { cache } from "react";

const getItemData = cache(async function getItemData(formatId: string, locationId?: string, brandId?: string) {
  const brewery = await getActiveBrewery(), ctx = await buildContext(brewery.id);
  const observed = await runCommand("list_pos_locations", {}, ctx) as ObservedLocation[];
  const location = locationId === undefined
    ? observed.find(row => row.mgrLocationId)
    : observed.find(row => row.mgrLocationId && row.externalLocationId === locationId);
  if (!location) notFound();
  if (!brandId) notFound();
  const row = await orNotFound(runCommand("get_pos_menu_item", { posLocationId: location.externalLocationId, formatId, brandId }, ctx)) as MenuItem;
  return { location, row };
});

type Props = { params: Promise<{ formatId: string }>; searchParams: Promise<{ location?: string; brand?: string }> };

export async function generateMetadata({ params, searchParams }: Props) {
  const [{ formatId }, selected] = await Promise.all([params, searchParams]);
  await getItemData(formatId, selected.location, selected.brand);
  return { title: navTitle("/menu/item") };
}

type ObservedLocation = { externalLocationId: string; mgrLocationId: string | null };
type MenuItem = { brandId: string; formatId: string; brand: string; format: string; sources: { name: string; qty: number }[]; ounces: number | null; formatPriceCents: number | null; priceCents: number | null; priceOverrideCents: number | null; websitePublished: boolean; available: boolean };

export default async function PosItemPage({ params, searchParams }: Props) {
  const [{ formatId }, selected] = await Promise.all([params, searchParams]);
  const { location, row } = await getItemData(formatId, selected.location, selected.brand);
  const backHref = `/menu?location=${encodeURIComponent(location.externalLocationId)}`;
  return <>{E.back("Menu", `${row.brand} · ${row.format}`, undefined, backHref)}<PosRouteSheet title={`${row.brand} · ${row.format}`} backHref={backHref}><PosItemControl posLocationId={location.externalLocationId} brandId={row.brandId} formatId={row.formatId} item={{
    brand: row.brand, format: row.format, sources: row.sources.map(source => `${source.name} · ${source.qty}`).join(" · "),
    serving: row.ounces == null ? "Defined by format" : `${row.ounces} oz`, price: row.formatPriceCents == null ? "No format price" : money(row.formatPriceCents),
    priceCents: row.priceCents, override: dollarsInput(row.priceOverrideCents), websitePublished: Boolean(row.websitePublished), available: Boolean(row.available),
  }} /></PosRouteSheet></>;
}
