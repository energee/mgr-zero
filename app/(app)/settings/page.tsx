// app/(app)/settings/page.tsx — the Settings list: a link to each settings page
// with its current state. A connection that cannot be read says so on its row.
import { getServerEnv } from "@/lib/env/server";
import { SettingsView } from "@/components/mgr/views/settings";
import { requireAdminContext } from "@/lib/brewery";
import type { ChatHealth } from "@/lib/commands/chat";
import type { TeamMember } from "@/lib/commands/invites";
import { joinedTeamMembers } from "@/lib/mgr/team-view";
import { qboCompanyName, type QboHealth } from "@/lib/mgr/accounting-view";
import { navTitle } from "@/lib/mgr/nav";
import { optionalPageQuery, runPageQuery as runCommand } from "@/lib/mgr/page-query";
import { plural } from "@/lib/mgr/plural";
import { breweryStatus, connectionStatus, fulfillmentStatus, type BrewerySettings } from "@/lib/mgr/settings-view";
import "@/lib/commands/all";

export const metadata = { title: navTitle("/settings") };

export default async function SettingsPage() {
  const { ctx } = await requireAdminContext("Settings");
  const [row, locations, team, qbo, square, chat] = await Promise.all([
    runCommand("get_brewery", {}, ctx) as Promise<BrewerySettings & { portal_fulfillment_location_id: string | null }>,
    runCommand("list_locations", {}, ctx) as Promise<{ id: string; name: string; uses: string[] }[]>,
    runCommand("list_team_members", {}, ctx) as Promise<TeamMember[]>,
    optionalPageQuery<QboHealth>("get_qbo_connection", {}, ctx),
    optionalPageQuery<{ state: string; merchantLabel: string | null }>("get_pos_integration_health", {}, ctx),
    optionalPageQuery<ChatHealth>("get_chat_integration_health", {}, ctx),
  ]);
  const warehouse = locations.find((l) => l.id === row.portal_fulfillment_location_id && l.uses.includes("warehouse"));
  return (
    <SettingsView
      model={{
        name: row.name,
        deployment: getServerEnv().dedicated ? "dedicated" : "shared",
        team: plural(joinedTeamMembers(team).length, "member"),
        locations: locations.map((l) => l.name).join(" · ") || "none yet",
        brewery: breweryStatus({ timezone: row.timezone, ttb: row.ttb_registry_no ?? "" }),
        fulfillment: fulfillmentStatus(warehouse?.name),
        accounting: connectionStatus("QuickBooks", qbo?.state, qbo && qboCompanyName(qbo)),
        pos: connectionStatus("Square", square?.state, square?.merchantLabel),
        chat: connectionStatus("Slack", chat && (chat.installation?.state ?? "disconnected"), chat?.installation?.workspace),
      }}
    />
  );
}
