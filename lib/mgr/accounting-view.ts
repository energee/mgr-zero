import { formatDateTime } from "@/lib/date-format";
import { providerConnectionDecision } from "@/lib/mgr/connections-workflow";
import { connectionStateLabel } from "@/lib/mgr/labels";
import type { ScopeOption } from "@/components/mgr/scope-pick";
export type QboHealth = { connected: boolean; connectionId?: string; state: "connected" | "disconnected" | "recovery_required"; realmLabel: string | null; realmId?: string; remoteRevocationState?: string; lastError: string | null; accessExpiresAt?: string | null; allowAch?: boolean; allowCard?: boolean; purchaseAccountId?: string | null; beerSalesItemId?: string | null; depositItemId?: string | null; oneWayFeeItemId?: string | null; startOn?: string | null };
export type QboEnvironment = "sandbox" | "production";
export type QboMappingKind = "customer" | "beer_sales" | "deposit" | "one_way_fee" | "vendor" | "purchase_account";
export type QboMappingSection = {
  title?: string; empty?: string;
  rows: { id: string; label: string; kind: QboMappingKind; currentId?: string | null; detail?: string }[];
};
export type AccountingViewModel = {
  connected: boolean; canDisconnect: boolean; company: string; status: string;
  /** Health carries a connectionId, so MGR has connected this brewery before: the button reads Reconnect QuickBooks. */
  reconnect: boolean;
  error?: string | null;
  /** QuickBooks realm id, shown as its own fact. */
  companyId?: string;
  syncStatus?: QboSyncStatus;
  defaults?: { allowAch: boolean; allowCard: boolean }; missingEmails?: number; remoteRevocationUnresolved: boolean;
  backHref?: string; mappingsHref?: string; customersHref?: string;
};
/** The QuickBooks mappings page's Show pick (#1515): every row, or only the
 *  unmapped ones (?show=unmapped) with their count. `linked` false is the
 *  inventory's inert pick, as invoiceStatusOptions does. */
export type QboMappingScope = "all" | "unmapped";
export function qboMappingScopeOptions(unmappedCount: number, linked: boolean): ScopeOption[] {
  const href = "/settings/accounting/mappings";
  return [
    { value: "all", label: "All", href: linked ? href : undefined },
    { value: "unmapped", label: `Unmapped (${unmappedCount})`, href: linked ? `${href}?show=unmapped` : undefined },
  ];
}

/** Intuit's sandbox API host is the only way a deployment talks to sandbox companies; any other host is production. */
export function qboEnvironment(apiBaseUrl: string): QboEnvironment {
  return new URL(apiBaseUrl).hostname.startsWith("sandbox-") ? "sandbox" : "production";
}

/** The stored QuickBooks CompanyName, or null. Connections made before CompanyName was stored (PR #822) carry the realm id as their label; that is not a name. Pass realmId so that case is detected. */
export function qboCompanyName(health: { realmLabel: string | null; realmId?: string }) {
  return health.realmLabel && health.realmLabel !== health.realmId ? health.realmLabel : null;
}

/** missingEmails: count_customers_missing_portal_email, when the caller read it. environment: qboEnvironment(QBO_API_BASE), when configured.
 *  The access-token expiry is not shown: MGR renews it automatically, so a past date reads as a fault that is not one (#1509). */
export function toAccountingViewProps(health: QboHealth, missingEmails?: number, environment?: QboEnvironment): AccountingViewModel {
  const name = qboCompanyName(health);
  const decision = providerConnectionDecision("qbo", health);
  return {
    connected: decision.connected, canDisconnect: decision.canDisconnect,
    company: name ?? "QuickBooks Online", status: `${connectionStateLabel(health.state)}${health.realmId && environment ? ` · ${environment}` : ""}`,
    companyId: health.realmId,
    reconnect: decision.reconnect, error: health.lastError,
    defaults: typeof health.allowAch === "boolean" && typeof health.allowCard === "boolean" ? { allowAch: health.allowAch, allowCard: health.allowCard } : undefined,
    missingEmails, remoteRevocationUnresolved: decision.disconnect === "unresolved",
  };
}

export type QboSyncStatus = {
  latest: { at: string; operator: string; completed: boolean; superseded?: boolean } | null;
  lastSuccess: { at: string; operator: string } | null;
  latestFailure: { at: string; operator: string } | null;
  retryRequestId: string | null;
};

/** Format the three independent sync facts in the active brewery's time zone. */
export function toQboSyncViewProps(status: QboSyncStatus, timeZone: string): QboSyncStatus {
  const local = <T extends { at: string }>(fact: T | null) => fact && { ...fact, at: formatDateTime(fact.at, timeZone) };
  return { ...status, latest: local(status.latest), lastSuccess: local(status.lastSuccess), latestFailure: local(status.latestFailure) };
}
