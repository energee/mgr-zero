// app/(app)/settings/releases/page.tsx — the release defaults and each
// customer's limit today.
import { SettingsPageView } from "@/components/mgr/views/settings";
import { requireAdminContext } from "@/lib/brewery";
import { navTitle } from "@/lib/mgr/nav";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import type { ReleaseSettings, ReleaseShareRow } from "@/lib/mgr/release-settings-view";
import { ReleaseSettingsForm } from "../release-settings-form";
import "@/lib/commands/all";

export const metadata = { title: navTitle("/settings/releases") };

export default async function ReleasesPage() {
  const { ctx } = await requireAdminContext("Releases");
  const [row, shares] = await Promise.all([
    runCommand("get_brewery", {}, ctx) as Promise<ReleaseSettings>,
    runCommand("list_release_shares", {}, ctx) as Promise<ReleaseShareRow[]>,
  ]);
  return <SettingsPageView path="/settings/releases">
    <ReleaseSettingsForm key={JSON.stringify([row.release_open_pct, row.release_order_by_days, row.release_cap_lift_days, row.release_digest_dow, row.release_share_window_days, row.release_stock_multiplier, row.release_max_share_pct])} brewery={row} shares={shares} />
  </SettingsPageView>;
}
