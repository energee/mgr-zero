// app/(app)/settings/chat/disconnect/page.tsx — Explicit disconnect confirmation and retryable credential cleanup.
import { ChatDisconnectView } from "@/components/mgr/views/chat";
import { PosRouteSheet as ChatRouteSheet } from "@/components/mgr/views/pos-controls";
import { requireAdminContext } from "@/lib/brewery";
import { chatConnectionDecision } from "@/lib/mgr/connections-workflow";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import type { ChatHealth } from "@/lib/commands/chat";
import "@/lib/commands/all";
import { ChatDisconnect } from "../chat-settings-client";
import { navTitle } from "@/lib/mgr/nav";

export const metadata = { title: navTitle("/settings/chat/disconnect") };

export default async function DisconnectChatPage() {
  const { ctx } = await requireAdminContext("Disconnect Slack");
  const health = await runCommand("get_chat_integration_health", {}, ctx) as ChatHealth;
  const { installation } = health;
  const { cleanupPending } = chatConnectionDecision(health);
  // A disconnected installation keeps its record. Every other state, a half-finished connection included,
  // still blocks closing the brewery, and only this sheet can clear it.
  if (installation && (installation.state !== "disconnected" || cleanupPending)) return <ChatDisconnect installationId={installation.id} cleanupPending={cleanupPending} />;
  return <ChatRouteSheet title="Disconnect Slack" backHref="/settings/chat"><ChatDisconnectView connected={false} /></ChatRouteSheet>;
}
