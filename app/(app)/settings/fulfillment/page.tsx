// app/(app)/settings/fulfillment/page.tsx — whether orders take part cases, the
// warehouse portal orders ship from, and how the brewery stacks a pallet.
import { SettingsPageView } from "@/components/mgr/views/settings";
import { requireAdminContext } from "@/lib/brewery";
import { navTitle } from "@/lib/mgr/nav";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import { KEG_SIZES } from "@/lib/mgr/enums";
import type { PalletRules } from "@/lib/mgr/pallet-fit";
import { FractionalQuantitiesForm } from "../fractional-quantities-form";
import { PalletRulesForm } from "../pallet-rules-form";
import { PortalFulfillmentForm } from "../portal-fulfillment-form";
import "@/lib/commands/all";

export const metadata = { title: navTitle("/settings/fulfillment") };

export default async function FulfillmentAndPalletsPage() {
  const { ctx } = await requireAdminContext("Fulfillment and pallets");
  const [row, warehouses, formats] = await Promise.all([
    runCommand("get_brewery", {}, ctx) as Promise<{ portal_fulfillment_location_id: string | null; fractional_order_quantities: boolean; pallet_rules: PalletRules }>,
    runCommand("list_locations", { use: "warehouse" }, ctx) as Promise<{ id: string; name: string }[]>,
    // Pallets has one column per keg size the brewery packages.
    runCommand("list_formats", { basis: "packaged" }, ctx) as Promise<{ keg_size: string | null }[]>,
  ]);
  return <SettingsPageView path="/settings/fulfillment">
    <FractionalQuantitiesForm current={row.fractional_order_quantities} />
    <PortalFulfillmentForm key={row.portal_fulfillment_location_id ?? "unconfigured"} locations={warehouses} currentId={row.portal_fulfillment_location_id} />
    <PalletRulesForm key={JSON.stringify(row.pallet_rules)} rules={row.pallet_rules} sizes={KEG_SIZES.filter((size) => formats.some((f) => f.keg_size === size))} />
  </SettingsPageView>;
}
