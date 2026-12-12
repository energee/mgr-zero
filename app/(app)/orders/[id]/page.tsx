// app/(app)/orders/[id]/page.tsx — Order (screen record) as a page: the shared
// live body (order-detail.tsx), which the order sheet (../order-sheet.tsx) also mounts.
// An unknown or malformed id renders not-found.tsx; the tab names the order (ORD-0246).
import { docNo } from "@/lib/mgr/doc-no";
import { getOrderPageData } from "../order-data";
import { OrderDetail } from "./order-detail";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { snapshot } = await getOrderPageData(id);
  return { title: docNo("ORD", (snapshot as { order: { order_no: number | null } }).order.order_no, "Order") };
}

export default async function OrderDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // The page reads first (cached, so OrderDetail reuses it): a missing order is not-found before anything renders.
  await getOrderPageData(id);
  return <OrderDetail id={id} />;
}
