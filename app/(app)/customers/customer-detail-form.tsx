// app/(app)/customers/customer-detail-form.tsx — live adapter for the shared
// CustomerView: saves its inline account and trading-term fields via upsert_customer.
// The form stays open showing what was typed, so a toast is the sign it saved.
"use client";

import { useState, type ComponentProps } from "react";
import { toast } from "sonner";
import { CustomerView } from "@/components/mgr/views/customer";
import { useSimilarNames } from "@/components/mgr/similar-names";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { CUSTOMER_COLUMNS, savedColumns } from "@/lib/mgr/saved-columns";
import { upsertCustomerInput } from "./customer-form";

type SavedCustomer = Record<(typeof CUSTOMER_COLUMNS)[number], string | number | null>;

export function CustomerDetailForm({ customerId, expected, ...props }: ComponentProps<typeof CustomerView> & {
  customerId: string;
  /** The customer's saved columns as this page read them; the save is refused if one has changed since. */
  expected: SavedCustomer;
}) {
  const { busy, error, run } = useCommandAction();
  // The saved values the fields were filled from, then the ones each save wrote. A refresh changes `expected` and not
  // the fields, so a save compared with `expected` could still put someone else's change back.
  const [filledFrom, setFilledFrom] = useState(expected);
  const similar = useSimilarNames("customer", { id: customerId, name: props.model.name });
  return <CustomerView {...props} busy={busy} error={error} onNameBlur={similar.check} nameNote={similar.note}
    onSave={values => run("upsert_customer", { ...upsertCustomerInput(values, customerId), expected: filledFrom }, row => {
      toast.success("Customer saved");
      setFilledFrom(savedColumns(row as SavedCustomer, CUSTOMER_COLUMNS));
    }, { target: customerId })}
    onSaveSaleChannel={saleChannelId => run("set_customer_sale_channel", {
      customerId, saleChannelId, expected: { sale_channel_id: filledFrom.sale_channel_id },
    }, () => {
      toast.success("Sale channel saved");
      // Only the channel was saved; the rest of the row may hold someone else's change the fields do not show.
      setFilledFrom(from => ({ ...from, sale_channel_id: saleChannelId }));
    }, { target: customerId })}
  />;
}
