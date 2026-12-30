// app/(portal)/portal/orders/page.tsx — Order history (screen record): the
// caller's orders (portal_orders), newest first, each opening Order detail.
// No cancel: the portal is read-only after submit, and the page says whom
// to call.
import { numberedHistoryPage, pageNumber, pageSize, type NumberedHistoryPage, type HistoryRow } from "@/lib/mgr/history-page";
import { PortalOrdersView } from "@/components/mgr/views/portal-orders";
import { getPortalContext } from "@/lib/portal";
import { runCommand } from "@/lib/commands/registry";
import { toPortalOrdersViewProps, type PortalOrdersSnapshot } from "@/lib/mgr/portal-orders-view";
import "@/lib/commands/all";

export const metadata = { title: "Order history" };

type Order = PortalOrdersSnapshot["orders"][number];

export default async function PortalOrdersPage({ searchParams }: { searchParams: Promise<{ page?: string | string[]; limit?: string | string[] }> }) {
  const params = await searchParams;
  const currentPage = pageNumber(params.page);
  const limit = pageSize(params.limit);
  const { customer, ctx } = await getPortalContext();
  const records = (await runCommand("portal_orders", { page: currentPage, limit }, ctx)) as NumberedHistoryPage<Order & HistoryRow>;
  const page = numberedHistoryPage(records, "/portal/orders", currentPage, limit);
  return (
    <PortalOrdersView
      model={toPortalOrdersViewProps({ breweryName: customer.breweryName, breweryPhone: customer.breweryPhone, timeZone: customer.timeZone, orders: page.rows })}
      pagination={page.pagination}
      linkRows
    />
  );
}
