import type { ChatHealth, ChatLinkIntent, ChatPreferences } from "@/lib/commands/chat";
import type { QboSyncStatus } from "@/lib/mgr/accounting-view";
import { disconnectStatus, type DisconnectHealth } from "@/lib/mgr/integration-disconnect";
import type { WorkflowDecision } from "@/lib/mgr/workflow";

type ConnectionHealth = DisconnectHealth & { connected: boolean };
/** Credential expiry alone is not a fault: the existing transport refreshes it. */
export function providerConnectionDecision(provider: "qbo" | "square", health: ConnectionHealth) {
  const connected = health.connected && health.state === "connected";
  const disconnect = disconnectStatus(health);
  const name = provider === "qbo" ? "QuickBooks" : "Square";
  let state: string = health.state;
  let recovery: string | undefined;
  if (connected) state = "connected";
  else if (disconnect === "pending") {
    state = "revocation_pending";
    recovery = "Local access has stopped. Remote revocation has not completed; check connection health before reconnecting.";
  } else if (disconnect === "unresolved") {
    state = "revocation_unresolved";
    recovery = provider === "square"
      ? "Local access is disconnected. Retry revocation to confirm remote access was removed, or reconnect to continue."
      : "Local access is disconnected. Remove MGR’s access in your QuickBooks company, or reconnect to continue.";
  } else recovery = `Connect or reconnect ${name} before syncing.`;
  return {
    connected, disconnect, state, recovery, reconnect: Boolean(health.connectionId),
    canDisconnect: disconnect === "available" || (provider === "square" && disconnect === "unresolved"),
    connectBlocked: !connected && disconnect === "pending",
  };
}

export function providerConnectionWorkflow(provider: "qbo" | "square", health: ConnectionHealth): WorkflowDecision {
  const decision = providerConnectionDecision(provider, health);
  const { connected, disconnect } = decision;
  const name = provider === "qbo" ? "QuickBooks" : "Square";
  const actions: NonNullable<WorkflowDecision["actions"]> = [{
    command: provider === "qbo" ? "sync_qbo_payments" : "sync_square_catalog",
    label: provider === "qbo" ? "Sync QuickBooks" : "Sync Square catalog",
    ...(!connected && { blockedBy: "connection_required" }),
  }];
  if (provider === "square") actions.push({ command: "sync_square_sales", label: "Sync Square sales", ...(!connected && { blockedBy: "connection_required" }) });
  if (decision.canDisconnect) {
    actions.push({ command: `disconnect_${provider}`, label: disconnect === "unresolved" ? "Retry revocation" : `Disconnect ${name}` });
  }
  if (connected) return { state: decision.state, actions };
  actions.push({ command: `connect_${provider}`, label: `${decision.reconnect ? "Reconnect" : "Connect"} ${name}`, ...(decision.connectBlocked && { blockedBy: "revocation_pending" }) });
  const attention = disconnect === "pending" || disconnect === "unresolved" ? decision.state : "connection_required";
  return { state: decision.state, attention: [attention], actions, recovery: decision.recovery };
}

/** The saved retry belongs to this operator; global latest activity can belong to someone else.
 *  `note` explains a saved retry or a superseded batch; `recovery` is why the action is refused, or the note. */
export function qboSyncDecision(status: QboSyncStatus | undefined, connected?: boolean) {
  const retry = Boolean(status?.retryRequestId);
  let state = "never_synced";
  if (retry) state = "retry_pending";
  else if (status?.latest?.superseded) state = "superseded";
  else if (status?.latest && !status.latest.completed) state = "unfinished";
  else if (status?.lastSuccess) state = "synced";

  let note: string | undefined;
  if (retry) note = connected === false ? "QuickBooks must be reconnected before you retry the saved batch." : "Retry saved sync keeps your original invoice set and request identity.";
  else if (state === "superseded") note = "The saved batch was superseded. Start a new manual sync to read current payment status.";

  let recovery = note ?? "Payment status may be stale until you complete a manual sync.";
  if (connected === false) recovery = "Connect or reconnect QuickBooks before syncing payments.";
  else if (connected === undefined) recovery = "Check the QuickBooks connection before syncing. A saved retry must keep its original request identity.";

  return { state, note, recovery, label: retry ? "Retry saved sync" : "Sync QuickBooks" };
}

export function qboSyncWorkflow(status: QboSyncStatus | undefined, connected?: boolean): WorkflowDecision & { actions: NonNullable<WorkflowDecision["actions"]>; recovery: string } {
  const decision = qboSyncDecision(status, connected);
  return {
    state: decision.state,
    ...(decision.state !== "synced" && { attention: [decision.state === "retry_pending" ? "saved_retry_available" : "payment_status_may_be_stale"] }),
    actions: [{ command: "sync_qbo_payments", label: decision.label, ...(connected !== true && { blockedBy: connected === false ? "connection_required" : "connection_status_unknown" }) }],
    recovery: decision.recovery,
  };
}

/** Disabled and recovery installations still have settings and linked people to manage. */
export function chatInstallationAvailable(installation: ChatHealth["installation"]): installation is NonNullable<ChatHealth["installation"]> & { state: "active" | "disabled" | "needs_reauthorization" } {
  return installation !== null && (installation.state === "active" || installation.state === "disabled" || installation.state === "needs_reauthorization");
}

export function chatConnectionDecision(health: ChatHealth) {
  const installation = health.installation;
  const managed = chatInstallationAvailable(installation);
  const active = installation?.state === "active";
  const cleanupPending = installation?.state === "disconnected" && installation.lastError === "credential_delete_failed";
  const canConnect = !installation || (!cleanupPending && (installation.state === "disconnected" || installation.state === "pending"));
  const canDisable = active || installation?.state === "needs_reauthorization";
  let channelIssue: "operations_channel_required" | "operations_channel_blocked" | undefined;
  if (active) {
    if (!health.destinations.length) channelIssue = "operations_channel_required";
    else if (health.destinations.some(destination => destination.state !== "active")) channelIssue = "operations_channel_blocked";
  }
  const retryPending = active && (health.queue.retrying ?? 0) > 0;
  let recovery = "Slack delivery is enabled. Blocked channels do not receive team digests; eligible personal sends continue.";
  if (!installation) recovery = "Slack is not connected yet. Your MGR work remains available.";
  else if (cleanupPending) recovery = "Slack delivery has stopped. Retry credential cleanup to finish disconnecting.";
  else if (installation.state === "pending") recovery = "Slack authorization is not complete. Finish connecting before enabling delivery.";
  else if (!active) recovery = "Slack delivery is stopped. Your MGR work remains available.";
  else if (channelIssue === "operations_channel_blocked") recovery = "The operations channel is blocked. Choose an eligible private channel; eligible personal reminders can still be delivered.";
  else if (channelIssue === "operations_channel_required") recovery = "No operations channel selected. Eligible personal reminders can still be delivered.";
  else if (retryPending) recovery = "Some Slack deliveries are waiting for an automatic retry. Do not reconnect or resend solely because a delivery is retrying.";
  return {
    state: cleanupPending ? "cleanup_pending" : installation?.state ?? "disconnected",
    cleanupPending, canConnect, canReauthorize: managed, canDisable, canDisconnect: managed || cleanupPending,
    channelIssue, retryPending, recovery,
  };
}

function chatConnectionWorkflow(health: ChatHealth): WorkflowDecision {
  const decision = chatConnectionDecision(health);
  const actions: NonNullable<WorkflowDecision["actions"]> = [];
  const attention: string[] = [];
  if (decision.canReauthorize) actions.push({ command: "begin_chat_reauthorization", label: "Reauthorize Slack" });
  if (decision.canDisable) actions.push({ command: "disable_chat_installation", label: "Disable integration" });
  if (decision.canDisconnect) actions.push({ command: "disconnect_chat_installation", label: decision.cleanupPending ? "Retry credential cleanup" : "Disconnect Slack" });
  if (decision.canConnect) actions.push({ command: "begin_chat_installation", label: "Connect Slack" });
  if (!health.installation) attention.push("connection_required");
  if (decision.cleanupPending) attention.push("credential_cleanup_pending");
  if (health.installation?.state === "needs_reauthorization") attention.push("reauthorization_required");
  if (decision.channelIssue) attention.push(decision.channelIssue);
  if (decision.retryPending) attention.push("delivery_retry_pending");
  if (health.installation?.state === "active") actions.push({ command: "list_chat_channels", label: "Review private operations channels" });
  return { state: decision.state, ...(attention.length > 0 && { attention }), actions, recovery: decision.recovery };
}

export function notificationWorkflow(preferences: Pick<ChatPreferences, "installationActive" | "link">): WorkflowDecision {
  const actions = [{ command: "set_notification_preference", label: "Change personal reminders" }, { command: "set_personal_quiet_hours", label: "Change personal quiet hours" }];
  if (!preferences.installationActive) return { state: "delivery_paused", attention: ["connection_required"], actions, recovery: "Slack isn’t connected for your brewery yet. Your preferences are saved, but delivery needs an active brewery connection." };
  if (!preferences.link) return { state: "link_required", attention: ["account_link_required"], actions, recovery: "To link your Slack, open the MGR app in Slack, go to its Home tab and choose Link MGR account. Then follow that link back here." };
  return { state: "linked", actions };
}

export function chatLinkConsentWorkflow(intent: ChatLinkIntent | null | undefined): WorkflowDecision & { recovery: string } {
  if (!intent) return { state: "link_unavailable", attention: ["fresh_link_required"], recovery: "This link is missing, expired, already used, or belongs to another brewery. Select the right brewery, then open the MGR app in Slack, go to its Home tab and choose Link MGR account for a fresh link." };
  return { state: "consent_required", actions: [{ command: "consume_chat_link_proof", label: "Link accounts" }], recovery: "This enables personal reminders and App Home. It does not change your MGR permissions." };
}

export function chatChannelsWorkflow(channels: readonly unknown[]): WorkflowDecision {
  return channels.length ? { state: "available" } : { state: "no_eligible_channels", attention: ["eligible_private_channel_required"], recovery: "No eligible private channels. Add MGR to a private channel with sharing turned off, then load again." };
}

type EmailStatus = { state: "pending" | "sending" | "accepted" | "blocked" | "suppressed"; last_error: string | null };
/** Only known diagnostic codes become guidance; never echo recipients or provider errors. */
export function emailDeliveryWorkflow(statuses: readonly EmailStatus[]): WorkflowDecision & { recovery: string } {
  if (!statuses.length) return { state: "not_recorded", recovery: "No confirmation email recorded" };
  const labels = { pending: "Queued", sending: "Sending", accepted: "Accepted by provider (not proof of inbox delivery)", blocked: "Blocked", suppressed: "Suppressed" };
  const reasons: Record<string, string> = {
    provider_uncertain: "provider outcome uncertain", provider_rejected: "provider rejected the email",
    retry_window_expired: "retry window expired; investigate before resending", no_recipient: "no linked portal buyer",
    recipient_changed: "buyer removed or email changed", order_cancelled: "order was cancelled first",
  };
  const counts = new Map<string, number>();
  const states = new Set<string>();
  const attention = new Set<string>();
  for (const status of statuses) {
    states.add(status.state);
    const reason = status.last_error && reasons[status.last_error];
    if (reason) attention.add(status.last_error!);
    const label = status.state === "pending" && status.last_error === "provider_uncertain" ? "Retry pending" : labels[status.state];
    const text = reason ? `${label}: ${reason}` : label;
    counts.set(text, (counts.get(text) ?? 0) + 1);
  }
  const state = ["blocked", "pending", "sending", "suppressed", "accepted"].find(state => states.has(state))!;
  return { state, ...(attention.size > 0 && { attention: [...attention] }), recovery: [...counts].map(([text, count]) => `${count} × ${text}`).join(" · ") };
}

type PosLocation = { mgrLocationId: string | null };
export function posLocationsWorkflow(rows: readonly PosLocation[]): WorkflowDecision {
  if (!rows.length) return { state: "not_observed", attention: ["locations_not_observed"], actions: [{ command: "get_square_connected", label: "Check Square connection" }], recovery: "Connect and sync Square on Point of sale to load locations" };
  return rows.some(row => !row.mgrLocationId)
    ? { state: "mapping_required", attention: ["location_mapping_required"], recovery: "Choose an MGR location for each Square location that should contribute sales. Retire an observed mapping before replacing it; historical sales keep their saved location." }
    : { state: "mapped" };
}

type PosSale = { mappingStatus: "mapped" | "queued" | "ignored" | "unsupported" | "removed" };
export function posSaleWorkflow(sale: PosSale): WorkflowDecision {
  switch (sale.mappingStatus) {
    case "queued": return { state: "mapping_required", attention: ["sale_interpretation_required"], actions: [{ command: "list_pos_locations", label: "Review Square location mappings" }, { command: "list_pos_variations", label: "Review Square variation mappings" }], recovery: "Check the Square location mapping, then map or ignore the variation in Menu. An accepted sale needs both mappings before it can be interpreted. No inventory movement is posted by a Square sale or return." };
    case "unsupported": return { state: "unsupported", attention: ["unsupported_sale_fact"], recovery: "This Square fact cannot be interpreted as consumption. Review its source details; retrying does not fix unsupported source data." };
    case "removed": return { state: "removed", recovery: "Square removed this source line. Retained revisions remain available as history; no inventory movement was posted." };
    default: return { state: sale.mappingStatus };
  }
}

type PosMenuItemFacts = { available: boolean; priceCents: number | null; websitePublished: boolean };

export function posMenuItemAvailability(item: Pick<PosMenuItemFacts, "available" | "priceCents">) {
  let blockedBy: "selected_bin_stock_required" | "price_required" | undefined;
  if (!item.available) blockedBy = "selected_bin_stock_required";
  else if (item.priceCents === null) blockedBy = "price_required";
  let recovery: string | undefined;
  if (blockedBy === "price_required") recovery = "Set a format price or save a price override before publishing on the website.";
  else if (blockedBy) recovery = "Stock in the selected menu bin is required before publishing on the website. Existing website publication can still be removed.";
  return { blockedBy, recovery };
}

/** Website publishing requires a price and selected-bin stock; removing publication does not. */
export function posMenuItemWorkflow(item: PosMenuItemFacts): WorkflowDecision {
  const { blockedBy, recovery } = posMenuItemAvailability(item);
  const publishing = !item.websitePublished;
  return {
    state: blockedBy ? "off_register" : "ready",
    ...(blockedBy && { attention: [blockedBy] }),
    actions: [
      { command: "set_pos_price_override", label: "Change price override" },
      { command: "set_pos_website_publication", label: publishing ? "Publish on website" : "Unpublish from website", ...(publishing && blockedBy && { blockedBy }) },
    ],
    ...(blockedBy && { recovery }),
  };
}

type PosMenuFacts = { items: { priceCents: number | null }[]; excluded: { priceCents: number | null }[]; packaged?: { priceCents: number | null }[] };
function posMenuWorkflow(menu: PosMenuFacts | null): WorkflowDecision {
  if (!menu) return { state: "unavailable", attention: ["menu_unavailable"], actions: [{ command: "get_square_connected", label: "Check Square connection" }, { command: "list_pos_locations", label: "Review Square location mappings" }], recovery: "Check the Square connection and location mapping before configuring or publishing this menu." };
  const attention: string[] = [];
  if (menu.items.some(item => item.priceCents === null) || menu.excluded.some(item => item.priceCents === null) || menu.packaged?.some(item => item.priceCents === null)) attention.push("price_required");
  if (menu.excluded.length) attention.push("selected_bin_stock_required");
  return { state: attention.length ? "needs_attention" : "configured", ...(attention.length > 0 && { attention }), recovery: "Menu availability comes from selected-bin stock and prices. Review missing prices and off-register formats before publishing changes." };
}

/** Lists describe the whole result, never a silently selected first row. */
export function connectionsWorkflow(name: string, data: unknown): WorkflowDecision | undefined {
  switch (name) {
    case "get_qbo_connection": return providerConnectionWorkflow("qbo", data as ConnectionHealth);
    case "get_pos_integration_health": return providerConnectionWorkflow("square", data as ConnectionHealth);
    case "get_qbo_sync_status": return qboSyncWorkflow(data as QboSyncStatus);
    case "get_chat_integration_health": return chatConnectionWorkflow(data as ChatHealth);
    case "get_chat_link_intent": return chatLinkConsentWorkflow(data as ChatLinkIntent | null);
    case "list_chat_channels": return chatChannelsWorkflow(data as unknown[]);
    case "get_notification_preferences": return notificationWorkflow(data as ChatPreferences);
    case "get_chat_link_status": {
      const status = data as { linked: boolean };
      return { state: status.linked ? "linked" : "link_required", actions: [{ command: "get_notification_preferences", label: "Review personal notification settings" }] };
    }
    case "get_square_connected": {
      const status = data as { connected: boolean };
      return status.connected ? { state: "connected", actions: [{ command: "list_pos_locations", label: "Review Square location mappings" }] } : { state: "disconnected", attention: ["connection_required"], recovery: "Square must be connected before syncing or publishing a menu. Ask a brewery administrator to review Point of sale settings." };
    }
    case "get_order_email_status": return emailDeliveryWorkflow(data as EmailStatus[]);
    case "get_pos_menu": return posMenuWorkflow(data as PosMenuFacts | null);
    case "get_pos_menu_item": return posMenuItemWorkflow(data as PosMenuItemFacts);
    case "list_pos_locations": return posLocationsWorkflow(data as PosLocation[]);
    case "list_pos_variations": {
      const rows = data as { disposition: string }[];
      return rows.some(row => row.disposition === "queued") ? { state: "mapping_required", attention: ["variation_mapping_required"], recovery: "Review queued Square variations in Menu. Map each to an appropriate SKU or pour, or explicitly ignore it; no choice is selected automatically." } : { state: rows.length ? "reviewed" : "empty" };
    }
    case "get_pos_sale": {
      const detail = data as { sale: PosSale };
      return posSaleWorkflow(detail.sale);
    }
    case "list_pos_sales": {
      const facts = data as { sales: PosSale[]; coverage: { complete: boolean }[] };
      const attention: string[] = [];
      if (facts.sales.some(sale => sale.mappingStatus === "queued")) attention.push("sale_interpretation_required");
      if (facts.sales.some(sale => sale.mappingStatus === "unsupported")) attention.push("unsupported_sale_fact");
      if (!facts.coverage.some(window => window.complete)) attention.push("complete_sales_coverage_missing");
      else if (facts.coverage.some(window => !window.complete)) attention.push("partial_sales_coverage");
      return { state: attention.length ? "needs_attention" : "observed", ...(attention.length > 0 && { attention }), recovery: "Sale facts and complete observation windows are separate. A partial or failed sync is not complete coverage, and Square facts never post inventory movements." };
    }
    default: return undefined;
  }
}
