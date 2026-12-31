// app/(portal)/portal/orders/[id]/page.tsx — Order detail (screen record):
// one order's buyer-facing status, ship-to, lines (ordered vs shipped) and
// the invoice once the brewery has billed (portal_order + portal_invoices).
// Drafts continue in the scoped cart; placed and shipped orders reorder at current prices.
// Staff edits after confirmation show as plain adjusted copy. Lines group under
// the brand heading Shop draws, with its label and reference sheet (portal_brands).
// A draft can also be discarded, behind a confirm sheet (portal_discard_draft).
import { DeleteCommandButton } from "@/app/(app)/delete-command-button";
import { DiscardDraftControl } from "@/components/mgr/views/discard-draft";
import { PortalOrderView } from "@/components/mgr/views/portal-order";
import { getPortalContext } from "@/lib/portal";
import { runCommand } from "@/lib/commands/registry";
import { docNo } from "@/lib/mgr/doc-no";
import { orNotFound } from "@/lib/mgr/not-found";
import { cancelledAsDraft } from "@/lib/mgr/order-status";
import { toPortalOrderViewProps, type PortalOrderSnapshot } from "@/lib/mgr/portal-order-view";
import "@/lib/commands/all";
import { cache } from "react";
import { PortalBrandHeading } from "../../brand-heading";
import { ForgetDiscardedDraft } from "./forget-discarded-draft";
import type { PortalBrand } from "@/lib/mgr/brand-reference-view";

const getOrderData = cache(async function getOrderData(id: string) {
  const { ctx } = await getPortalContext();
  return orNotFound(runCommand("portal_order", { orderId: id }, ctx) as Promise<PortalOrderSnapshot>);
});

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { order } = await getOrderData(id);
  return { title: docNo("ORD", order.order_no, "Order") };
}

export default async function PortalOrderDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const snapshot = await getOrderData(id);
  // Brand headings draw the same label and reference sheet as Shop (portal_brands).
  const { customer, ctx } = await getPortalContext();
  const brands = await runCommand("portal_brands", {}, ctx) as PortalBrand[];
  const scope = { actorId: ctx.userId, customerId: customer.customerId, breweryId: customer.breweryId };
  const model = toPortalOrderViewProps({ ...snapshot, backHref: "/portal/orders", timeZone: customer.timeZone,
    breweryName: customer.breweryName, breweryPhone: customer.breweryPhone });
  const isDraft = snapshot.order.status === "draft";
  return (
    <>
      {cancelledAsDraft(snapshot.order.status, snapshot.events) && <ForgetDiscardedDraft orderId={id} scope={scope} />}
      <PortalOrderView
        model={model}
        brandHeading={line => <PortalBrandHeading name={line.group!} alias={line.alias} brand={brands.find(b => b.brandId === line.brandId)} scope={scope} />}
        linkRows
        reorderHref={`/portal?reorder=${snapshot.order.id}`}
        continueHref={isDraft ? `/portal?draft=${id}` : undefined}
        discard={isDraft ? <DeleteCommandButton control={DiscardDraftControl} command="portal_discard_draft" input={{ orderId: id }} name={model.title} redirect={`/portal/orders/${id}`} /> : undefined}
      />
    </>
  );
}
