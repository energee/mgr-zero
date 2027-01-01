// app/(app)/orders/[id]/confirm/page.tsx — Confirm order (screen record):
// two taps from Today. Loads the order, stock, locations, releases and buyer
// count for the confirmation email notice, then hands them to ConfirmOrderForm:
// editable quantities, delivery facts, prices and stock warnings before confirming.
// the registry warning (a brand not registered for the ship-to state) waits
// on Program 9's registry check on confirm, ruled out of scope there.
// Lines ordering from a portal release are flagged Slipped or Over release
// from list_releases (confirm-order-view.ts).
import { cache } from "react";
import { redirect } from "next/navigation";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { runPageQuery as runCommand, requirePagePermission } from "@/lib/mgr/page-query";
import { getOrderPageData } from "../../order-data";
import "@/lib/commands/all";
import { ConfirmOrderForm } from "./confirm-buttons";
import { navTitle } from "@/lib/mgr/nav";
import { stepRedirect } from "@/lib/mgr/order-status";
import type { ConfirmOrderSnapshot } from "@/lib/mgr/confirm-order-view";
import type { PortalUser } from "@/lib/commands/invites";
import type { ReleaseRow } from "@/lib/mgr/release-view";

const getConfirmPageData = cache(async function getConfirmPageData(id: string) {
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  requirePagePermission(ctx, "confirm_order");
  return getOrderPageData(id);
});

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await getConfirmPageData(id);
  return { title: navTitle("/orders") };
}

export default async function ConfirmOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx, snapshot } = await getConfirmPageData(id);
  const { order, lines, atp, sourceOnHand, sourceTransferCommitted, deposits } = snapshot as ConfirmOrderSnapshot & { order: { customer_id: string | null } };
  const away = stepRedirect("confirm_order", order);
  if (away) redirect(away);
  const releaseIds = [...new Set(lines.flatMap((l) => (l.release_id ? [l.release_id] : [])))];
  const [locations, releases, buyers] = await Promise.all([
    runCommand("list_locations", {}, ctx) as Promise<{ id: string; name: string }[]>,
    releaseIds.length ? runCommand("list_releases", { ids: releaseIds }, ctx) as Promise<ReleaseRow[]> : Promise.resolve([]),
    order.kind === "wholesale" && order.customer_id ? runCommand("list_customer_users", { customerId: order.customer_id }, ctx) as Promise<PortalUser[]> : Promise.resolve([]),
  ]);
  return <ConfirmOrderForm key={lines.map((l) => `${l.id}:${l.qty_ordered}`).join()} snapshot={{ order, lines, atp, sourceOnHand, sourceTransferCommitted, deposits, buyerCount: buyers.length, locations, releases, backHref: "/orders" }} />;
}
