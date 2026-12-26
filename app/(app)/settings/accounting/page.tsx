import { E } from "@/components/mgr/e";
import { AccountingView } from "@/components/mgr/views/accounting";
import { qboEnvironment, toAccountingViewProps, toQboSyncViewProps, type QboSyncStatus, type QboHealth } from "@/lib/mgr/accounting-view";
import { requireAdminContext } from "@/lib/brewery";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import { isQboConfigured, qboConfig } from "@/lib/qbo";
import "@/lib/commands/all";
import { QboConnectionAction, QboDefaultsForm, QboDisconnectAction, QboStartDateForm, QboSyncButton } from "./qbo-controls";
import { navTitle } from "@/lib/mgr/nav";

export const metadata = { title: navTitle("/settings/accounting") };

export default async function AccountingPage({ searchParams }: { searchParams: Promise<{ connected?: string; error?: string }> }) {
  const { brewery, ctx } = await requireAdminContext("Accounting");
  const [health, missingEmails, params, syncStatus] = await Promise.all([runCommand("get_qbo_connection", {}, ctx) as Promise<QboHealth>, runCommand("count_customers_missing_portal_email", {}, ctx) as Promise<number>, searchParams, runCommand("get_qbo_sync_status", {}, ctx) as Promise<QboSyncStatus>]);
  const model = toAccountingViewProps(health, missingEmails, isQboConfigured() ? qboEnvironment(qboConfig().apiBaseUrl) : undefined);
  model.backHref = "/settings";
  model.mappingsHref = "/settings/accounting/mappings"; model.customersHref = "/customers?missingEmail=1";
  return <AccountingView model={model}
    sync={<QboSyncButton status={toQboSyncViewProps(syncStatus, brewery.timeZone)} disabled={!model.connected} />}
    connection={<QboConnectionAction configured={isQboConfigured()} reconnect={model.reconnect} />}
    disconnect={health.connectionId ? <QboDisconnectAction connectionId={health.connectionId} /> : undefined}
    startDate={<QboStartDateForm key={health.startOn} startOn={health.startOn ?? null} />}
    defaults={model.connected && model.defaults ? <QboDefaultsForm {...model.defaults} /> : undefined}
    messages={<>{params.connected && E.info("QuickBooks authorization completed for the selected company.")}{params.error && E.note("QuickBooks authorization was cancelled or could not finish. The existing connection was not replaced.", "alert")}</>}
  />;
}
