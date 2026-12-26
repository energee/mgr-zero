// app/(app)/settings/production/page.tsx — reading and packaging
// times, label pricing and the brewery's gravity unit.
import { SettingsPageView } from "@/components/mgr/views/settings";
import { requireAdminContext } from "@/lib/brewery";
import { navTitle } from "@/lib/mgr/nav";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import type { GravityUnit } from "@/lib/mgr/gravity-unit";
import type { BrewerySettings } from "@/lib/mgr/settings-view";
import { GravityUnitForm } from "../gravity-unit-form";
import { ProductionDefaultsForm } from "../production-defaults-form";
import "@/lib/commands/all";

export const metadata = { title: navTitle("/settings/production") };

export default async function ProductionDefaultsPage() {
  const { ctx } = await requireAdminContext("Production defaults");
  const [row, vendors] = await Promise.all([
    runCommand("get_brewery", {}, ctx) as Promise<BrewerySettings & { gravity_unit: GravityUnit }>,
    runCommand("list_vendors", { active: true }, ctx) as Promise<{ id: string; name: string }[]>,
  ]);
  return <SettingsPageView path="/settings/production">
    <ProductionDefaultsForm brewery={row} vendors={vendors} />
    <GravityUnitForm part="brewery" brewery={row.gravity_unit} mine={null} />
  </SettingsPageView>;
}
