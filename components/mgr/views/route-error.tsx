"use client";

import { toast } from "sonner";
import { E } from "@/components/mgr/e";

async function copyReference(reference: string) {
  try {
    await navigator.clipboard.writeText(reference);
    toast.success("Reference copied");
  } catch {
    toast.error("Could not copy. Select the reference and copy it manually.");
  }
}

export function RouteErrorView({ reference, onRetry, customerListHref }: {
  reference?: string;
  onRetry?: () => void;
  customerListHref?: string;
}) {
  if (customerListHref) return <div className="flex max-w-lg flex-col gap-3 text-sm">
    {E.hd("Customers")}
    {E.note("Customer details could not be loaded.", "alert")}
    <p>Try again or return to the customer list. If this keeps happening, contact your administrator.</p>
    {E.btn("Try again", "p", undefined, onRetry)}
    {/* A query-only navigation would leave the failed Next boundary mounted. */}
    {E.btn("Back to customers", "g", undefined, () => window.location.replace(customerListHref))}
    {reference && E.row("Support reference", <span className="select-all">{reference}</span>,
      E.act("Copy reference", "primary", undefined, () => void copyReference(reference)))}
  </div>;

  return <div className="flex flex-col gap-2 text-sm">
    <div role="alert" className="text-destructive">{E.hd("Something went wrong loading this page.")}</div>
    {reference && <p className="text-muted-foreground">Reference: {reference}</p>}
    {E.btn("Try again", "g", undefined, onRetry)}
  </div>;
}
