import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { QboSyncView } from "@/components/mgr/views/accounting";
import { ChatHealthView, ChatPersonalPreferencesView, ChatSettingsView } from "@/components/mgr/views/chat";
import { ConnectSquareView, PosItemView } from "@/components/mgr/views/pos";
import { connectionsWorkflow, emailDeliveryWorkflow, posMenuItemWorkflow, providerConnectionWorkflow, qboSyncWorkflow } from "@/lib/mgr/connections-workflow";
import { chatConnected, personalChatPreferences } from "./fixtures/chat";
import type { QboSyncStatus } from "@/lib/mgr/accounting-view";

const syncStatus: QboSyncStatus = {
  latest: { at: "2026-12-10T12:00:00Z", operator: "Another operator", completed: false, superseded: true },
  lastSuccess: { at: "2026-12-09T12:00:00Z", operator: "Operator" },
  latestFailure: null,
  retryRequestId: "saved-request-identity",
};

describe("connection recovery", () => {
  it("keeps refreshable expiry separate from an authorization fault", () => {
    const decision = connectionsWorkflow("get_qbo_connection", { connected: true, state: "connected", connectionId: "private-connection", accessExpiresAt: "2000-01-01T00:00:00Z", lastError: null });
    expect(decision?.state).toBe("connected");
    expect(decision?.actions?.find(action => action.command === "sync_qbo_payments")?.blockedBy).toBeUndefined();
    expect(decision?.attention).toBeUndefined();
    expect(JSON.stringify(decision)).not.toContain("private-connection");
  });

  it("offers remote revocation retry only for the provider that can retry after purging credentials", () => {
    const health = { connected: false, state: "disconnected", connectionId: "private-connection", remoteRevocationState: "unresolved", lastError: "secret-provider-payload" };
    const qbo = providerConnectionWorkflow("qbo", health);
    const square = providerConnectionWorkflow("square", health);
    expect(qbo.actions?.some(action => action.command === "disconnect_qbo")).toBe(false);
    expect(square.actions).toContainEqual({ command: "disconnect_square", label: "Retry revocation" });
    for (const decision of [qbo, square]) {
      expect(decision.state).toBe("revocation_unresolved");
      expect(decision.actions?.filter(action => action.command.startsWith("sync_")).every(action => action.blockedBy === "connection_required")).toBe(true);
      expect(JSON.stringify(decision)).not.toMatch(/private-connection|secret-provider-payload/);
    }
  });

  it("does not recommend reconnecting while remote revocation is pending", () => {
    const decision = providerConnectionWorkflow("square", { connected: false, state: "disconnected", connectionId: "connection", remoteRevocationState: "pending" });
    expect(decision.actions?.find(action => action.command === "connect_square")?.blockedBy).toBe("revocation_pending");
    expect(decision.state).toBe("revocation_pending");
    const html = renderToStaticMarkup(createElement(ConnectSquareView, { reconnect: true, blockedReason: decision.recovery }));
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Reconnect Square/);
    expect(html).toContain("Remote revocation has not completed");
  });
});

describe("manual QuickBooks sync recovery", () => {
  it("preserves this operator's saved retry despite someone else's superseded latest batch", () => {
    const decision = qboSyncWorkflow(syncStatus, true);
    expect(decision.state).toBe("retry_pending");
    expect(decision.recovery).toContain("original invoice set and request identity");
    expect(decision.recovery).not.toContain("Start a new");
    const html = renderToStaticMarkup(createElement(QboSyncView, { status: syncStatus }));
    expect(html).toContain("Retry saved sync");
    expect(html).not.toContain("Start a new manual sync");
  });

  it("keeps the state's own note when QuickBooks is disconnected", () => {
    const retry = renderToStaticMarkup(createElement(QboSyncView, { status: syncStatus, disabled: true }));
    expect(retry).toContain("QuickBooks must be reconnected before you retry the saved batch.");
    const superseded = renderToStaticMarkup(createElement(QboSyncView, { status: { ...syncStatus, retryRequestId: null }, disabled: true }));
    expect(superseded).toContain("The saved batch was superseded. Start a new manual sync to read current payment status.");
  });

  it("does not infer a live connection from sync history", () => {
    const decision = connectionsWorkflow("get_qbo_sync_status", syncStatus);
    expect(decision?.actions).toContainEqual({ command: "sync_qbo_payments", label: "Retry saved sync", blockedBy: "connection_status_unknown" });
    expect(JSON.stringify(decision)).not.toMatch(/saved-request-identity|Another operator/);
    expect(qboSyncWorkflow(syncStatus, false).actions[0].blockedBy).toBe("connection_required");
  });
});

describe("Slack delivery recovery", () => {
  it("requires cleanup rather than offering a contradictory new installation", () => {
    const health = { ...chatConnected, installation: { ...chatConnected.installation!, state: "disconnected", lastError: "credential_delete_failed" } };
    const decision = connectionsWorkflow("get_chat_integration_health", health);
    expect(decision?.state).toBe("cleanup_pending");
    expect(decision?.actions).toEqual([{ command: "disconnect_chat_installation", label: "Retry credential cleanup" }]);
    const html = renderToStaticMarkup(createElement(ChatSettingsView, { health, timezone: "UTC", readingDueHours: 24 }));
    expect(html).toContain("Retry credential cleanup");
    expect(html).not.toMatch(/<button[^>]*>Connect Slack<\/button>/);
  });

  it("does not offer a redundant disconnect after Slack credential cleanup completed", () => {
    const health = { ...chatConnected, installation: { ...chatConnected.installation!, state: "disconnected", lastError: null } };
    const html = renderToStaticMarkup(createElement(ChatHealthView, { health }));
    expect(html).toContain(">Connect Slack<");
    expect(html).not.toMatch(/>Disconnect Slack<|>Manage delivery</);
  });

  it("reports a blocked operations channel without saying personal delivery is stopped", () => {
    const health = { ...chatConnected, destinations: [{ id: "private-destination", channelId: "private-channel", state: "blocked", privacy: "shared", reason: "private-provider-error" }] };
    const decision = connectionsWorkflow("get_chat_integration_health", health);
    expect(decision?.attention).toContain("operations_channel_blocked");
    expect(decision?.recovery).toContain("personal reminders can still be delivered");
    expect(JSON.stringify(decision)).not.toMatch(/private-destination|private-channel|private-provider-error/);
  });

  it("keeps delivery backoff automatic rather than recommending a duplicate send", () => {
    const decision = connectionsWorkflow("get_chat_integration_health", { ...chatConnected, queue: { retrying: 2, queued: 0 } });
    expect(decision?.attention).toContain("delivery_retry_pending");
    expect(decision?.recovery).toContain("automatic retry");
    expect(decision?.recovery).toContain("Do not reconnect or resend");
  });

  it("requires a fresh link when consent is unavailable and exposes no preview identities in guidance", () => {
    expect(connectionsWorkflow("get_chat_link_intent", null)).toMatchObject({ state: "link_unavailable", attention: ["fresh_link_required"] });
    const decision = connectionsWorkflow("get_chat_link_intent", { brewery: "private-brewery", mgrIdentity: "private-email", slackIdentity: "private-user", workspace: "private-workspace", expiresAt: "2026-12-13T00:00:00Z" });
    expect(decision?.state).toBe("consent_required");
    expect(JSON.stringify(decision)).not.toMatch(/private-brewery|private-email|private-user|private-workspace/);
    expect(connectionsWorkflow("list_chat_channels", [])?.attention).toEqual(["eligible_private_channel_required"]);
  });

  it("explains why a linked person's saved preferences are not producing delivery", () => {
    const preferences = { ...personalChatPreferences, installationActive: false, link: { id: "private-link", external_user_id: "private-user" } };
    expect(connectionsWorkflow("get_notification_preferences", preferences)?.state).toBe("delivery_paused");
    const html = renderToStaticMarkup(createElement(ChatPersonalPreferencesView, { preferences }));
    expect(html).toContain("Unlink my Slack");
    expect(html).toContain("delivery needs an active brewery connection");
  });
});

describe("Square mapping and website publishing", () => {
  it("reports an unmapped later location rather than choosing the first mapped one", () => {
    const decision = connectionsWorkflow("list_pos_locations", [{ mgrLocationId: "mapped" }, { mgrLocationId: null }]);
    expect(decision?.state).toBe("mapping_required");
    expect(decision?.actions).toBeUndefined();
    expect(connectionsWorkflow("list_pos_variations", [{ disposition: "mapped" }, { disposition: "queued" }])?.attention).toContain("variation_mapping_required");
  });

  it("does not mistake mapped sale facts for complete coverage", () => {
    const decision = connectionsWorkflow("list_pos_sales", { sales: [{ mappingStatus: "mapped" }], coverage: [{ complete: false }] });
    expect(decision?.attention).toEqual(["complete_sales_coverage_missing"]);
    expect(decision?.actions).toBeUndefined();
  });

  it("checks location attribution as well as variation mapping for an uninterpreted sale", () => {
    const decision = connectionsWorkflow("get_pos_sale", { sale: { mappingStatus: "queued" } });
    expect(decision?.attention).toEqual(["sale_interpretation_required"]);
    expect(decision?.actions?.map(action => action.command)).toEqual(["list_pos_locations", "list_pos_variations"]);
    expect(decision?.recovery).toContain("both mappings");
  });

  it("does not let one complete window hide a partial sales observation", () => {
    const decision = connectionsWorkflow("list_pos_sales", { sales: [{ mappingStatus: "mapped" }], coverage: [{ complete: true }, { complete: false }] });
    expect(decision?.state).toBe("needs_attention");
    expect(decision?.attention).toEqual(["partial_sales_coverage"]);
  });

  it("does not recommend retrying unsupported facts or remapping removed history", () => {
    const unsupported = connectionsWorkflow("get_pos_sale", { sale: { mappingStatus: "unsupported" }, revisions: [{ mappingStatus: "queued" }] });
    expect(unsupported?.state).toBe("unsupported");
    expect(unsupported?.actions).toBeUndefined();
    expect(unsupported?.recovery).toContain("retrying does not fix");
    expect(connectionsWorkflow("get_pos_sale", { sale: { mappingStatus: "removed" } })?.actions).toBeUndefined();
  });

  it("requires a known saved price for website publishing but permits removing stale publication", () => {
    const missingPrice = posMenuItemWorkflow({ available: true, priceCents: null, websitePublished: false });
    expect(missingPrice.actions?.find(action => action.command === "set_pos_website_publication")?.blockedBy).toBe("price_required");
    const remove = posMenuItemWorkflow({ available: false, priceCents: null, websitePublished: true });
    expect(remove.actions).toContainEqual({ command: "set_pos_website_publication", label: "Unpublish from website" });
    expect(posMenuItemWorkflow({ available: true, priceCents: 0, websitePublished: false }).state).toBe("ready");
    const item = { brand: "Hazy", format: "Pint", sources: "Keg", serving: "16 oz", price: "No price", priceCents: null, override: "", websitePublished: false, available: true };
    const html = renderToStaticMarkup(createElement(PosItemView, { roles: ["admin"], item, onWebsite: async () => true }));
    expect(html).toMatch(/role="switch"[^>]*disabled=""[^>]*aria-label="Publish on website"/);
    expect(html).toContain("save a price override before publishing");
    const removal = renderToStaticMarkup(createElement(PosItemView, { roles: ["admin"], item: { ...item, available: false, websitePublished: true }, onWebsite: async () => true }));
    expect(removal).toMatch(/role="switch" aria-checked="true"[^>]*aria-label="Publish on website"/);
    expect(removal).not.toMatch(/role="switch"[^>]*disabled=""/);
  });

  it("reports price and stock attention across the entire configured menu", () => {
    const decision = connectionsWorkflow("get_pos_menu", { items: [{ priceCents: 700 }, { priceCents: null }], excluded: [{ reason: "out_of_stock" }] });
    expect(decision?.attention).toEqual(["price_required", "selected_bin_stock_required"]);
  });

  it("reports missing packaged prices and excluded pour prices too", () => {
    expect(connectionsWorkflow("get_pos_menu", { items: [], excluded: [], packaged: [{ priceCents: null }] })?.attention).toEqual(["price_required"]);
    expect(connectionsWorkflow("get_pos_menu", { items: [], excluded: [{ priceCents: null }] })?.attention).toEqual(["price_required", "selected_bin_stock_required"]);
  });

  it("does not infer configuration or connection readiness from a missing menu", () => {
    const decision = connectionsWorkflow("get_pos_menu", null);
    expect(decision?.state).toBe("unavailable");
    expect(decision?.actions?.some(action => action.command === "configure_pos_menu" || action.command === "publish_pos_menu")).toBe(false);
  });
});

describe("email diagnostics", () => {
  it("keeps automatic uncertain retries distinct from accepted mail and never proposes a duplicate send", () => {
    const decision = emailDeliveryWorkflow([{ state: "accepted", last_error: null }, { state: "pending", last_error: "provider_uncertain" }]);
    expect(decision.state).toBe("pending");
    expect(decision.recovery).toContain("not proof of inbox delivery");
    expect(decision.recovery).toContain("Retry pending: provider outcome uncertain");
    expect(decision.actions).toBeUndefined();
  });

  it("summarizes every recipient while redacting unknown provider diagnostics", () => {
    const decision = connectionsWorkflow("get_order_email_status", [{ state: "accepted", last_error: null }, { state: "blocked", last_error: "retry_window_expired" }, { state: "blocked", last_error: "secret-recipient-and-provider-error" }]);
    expect(decision?.state).toBe("blocked");
    expect(decision?.attention).toEqual(["retry_window_expired"]);
    expect(decision?.recovery).toContain("investigate before resending");
    expect(JSON.stringify(decision)).not.toContain("secret-recipient-and-provider-error");
  });
});
