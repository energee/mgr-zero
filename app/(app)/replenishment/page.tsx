import { toParsViewProps } from "@/lib/mgr/pars-view";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import "@/lib/commands/all";
import { ReplenishForm } from "./replenish-form";
import { navTitle } from "@/lib/mgr/nav";
import type { ReplenishmentStock, ReplenishmentSuggestion, ReplenishmentViewModel } from "@/lib/mgr/replenishment-view";
import { workHrefsFor } from "@/components/mgr/work-tabs";

export const metadata = { title: navTitle("/replenishment") };

type LocationRow = { id: string; name: string; uses: ("warehouse" | "taproom" | "storage")[] };
type Shortfall = { skuId: string; skuName: string; onHand: number; onTap: number; allocated: number; atp: number; reservations: { id: string; source: string; ref: string; qty: number; orderId?: string; orderNo?: number }[] };

export default async function ReplenishmentPage({ searchParams }: { searchParams: Promise<{ location?: string; sku?: string }> }) {
  const { location, sku } = await searchParams;
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  // Only a taproom is replenished, so list_locations filters the destinations
  // in Postgres. Any other location may send the stock, whatever its uses, so
  // the sources are every location; that list also names the location a
  // standing allocation is held at.
  // The selected taproom's allocations and suggestions wait only on the taproom list, not on the other reads.
  const taproomRead = runCommand("list_locations", { use: "taproom" }, ctx) as Promise<LocationRow[]>;
  const forTaproom = async () => {
    const taprooms = await taproomRead;
    const toLocationId = taprooms.find((t) => t.id === location)?.id ?? taprooms[0]?.id;
    const [allocations, suggestions] = toLocationId ? await Promise.all([
      runCommand("list_standing_allocations", { locationId: toLocationId }, ctx) as Promise<{ id: string; sku_id: string; qty: number; skus: { name: string } | null }[]>,
      runCommand("replenishment_suggestions", { locationId: toLocationId }, ctx) as Promise<ReplenishmentSuggestion[]>,
    ]) : [[], []];
    return { taprooms, toLocationId, allocations, suggestions };
  };
  const [shortfalls, { taprooms, toLocationId, allocations, suggestions }, locationRows, skus, onHand, available] = await Promise.all([
    runCommand("get_shortfalls", sku ? { skuId: sku } : {}, ctx) as Promise<Shortfall[]>,
    forTaproom(),
    runCommand("list_locations", {}, ctx) as Promise<LocationRow[]>,
    runCommand("list_skus", {}, ctx) as Promise<{ id: string; name: string; formats: { name: string; package_type: string } | null; format_volume: { bbl_per_unit: number } | null }[]>,
    // What the form warns about before an order is created: the sender's stock, and what is still unpromised.
    runCommand("get_on_hand", {}, ctx) as Promise<ReplenishmentStock["onHand"]>,
    runCommand("get_atp", {}, ctx) as Promise<ReplenishmentStock["available"]>,
  ]);
  const suggested = new Set(suggestions.map(s => s.skuId));
  const selectedLocation = taprooms.find(t => t.id === toLocationId);
  const model: ReplenishmentViewModel = {
    backHref: "/work",
    locationId: toLocationId ?? null,
    locationName: selectedLocation?.name ?? null,
    locations: taprooms.map(t => ({
      value: t.id,
      label: t.name,
      href: `/replenishment?location=${t.id}${sku ? `&sku=${sku}` : ""}`,
    })),
    locationsHref: "/locations",
    // The form starts on the first source: a warehouse before another taproom.
    sources: locationRows.filter(l => l.id !== toLocationId)
      .sort((a, b) => Number(b.uses.includes("warehouse")) - Number(a.uses.includes("warehouse"))).map(l => ({ id: l.id, name: l.name })),
    suggestions,
    stock: {
      onHand: onHand.filter(row => suggested.has(row.sku_id) && row.location_id !== toLocationId).map(({ location_id, sku_id, qty }) => ({ location_id, sku_id, qty })),
      available: available.filter(row => suggested.has(row.sku_id)).map(({ sku_id, qty }) => ({ sku_id, qty })),
    },
    allocations: allocations.map(a => ({ id: a.id, skuId: a.sku_id, sku: a.skus?.name ?? a.sku_id, qty: Number(a.qty) })),
    shortfalls: shortfalls.map(shortfall => {
      const item = skus.find(s => s.id === shortfall.skuId);
      const unit = item?.formats?.name ?? "unit";
      const detail = toParsViewProps({
        shortfall, unit,
        bblPerUnit: item?.format_volume?.bbl_per_unit == null ? null : Number(item.format_volume.bbl_per_unit),
        orderAllocations: [], standing: [], par: null,
      });
      detail.atpDetail += " across all locations";
      detail.rows = shortfall.reservations.map(r => ({
        key: r.id,
        title: r.source === "order_line" ? `Order ${r.orderNo ?? r.ref}` : `Standing allocation · ${locationRows.find(l => l.id === r.ref)?.name ?? r.ref}`,
        detail: `${r.qty} ${unit} reserved`,
        verb: "Review",
        tone: "primary",
        href: r.orderId ? `/orders/${r.orderId}` : r.source === "taproom_standing" ? `/replenishment?location=${r.ref}&sku=${shortfall.skuId}#standing-allocations` : undefined,
      }));
      return { skuId: shortfall.skuId, onHand: shortfall.onHand, onTap: shortfall.onTap, allocated: shortfall.allocated, atp: shortfall.atp, detail };
    }),
    canEdit: ctx.roles.includes("admin") || ctx.roles.includes("sales"),
    skuFilter: sku,
    allShortfallsHref: `/replenishment${location ? `?location=${location}` : ""}#shortfalls`,
  };
  return <ReplenishForm key={toLocationId} model={model} skus={skus} workHrefs={workHrefsFor(brewery.roles)} />;
}
