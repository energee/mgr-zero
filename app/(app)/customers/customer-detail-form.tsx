// app/(app)/customers/customer-detail-form.tsx — live adapter for the shared
// CustomerView: saves its inline account and trading-term fields via upsert_customer.
// The form stays open showing what was typed, so a toast is the sign it saved.
"use client";

import type { ComponentProps } from "react";
import { toast } from "sonner";
import { CustomerView } from "@/components/mgr/views/customer";
import { useSimilarNames } from "@/components/mgr/similar-names";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { upsertCustomerInput } from "./customer-form";

export function CustomerDetailForm({ customerId, expected, ...props }: ComponentProps<typeof CustomerView> & {
  customerId: string;
  /** The customer's saved columns as this page read them; the save is refused if one has changed since. */
  expected: Record<string, string | number | null>;
}) {
  const { busy, error, run } = useCommandAction();
  const similar = useSimilarNames("customer", { id: customerId, name: props.model.name });
  return <CustomerView {...props} busy={busy} error={error} onNameBlur={similar.check} nameNote={similar.note} onSave={values => { void run("upsert_customer", { ...upsertCustomerInput(values, customerId), expected }, () => toast.success("Customer saved"), { target: customerId }); }} />;
}
