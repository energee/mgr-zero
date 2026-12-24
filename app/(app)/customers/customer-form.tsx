// app/(app)/customers/customer-form.tsx — CommandForm (bottom sheet on phone, dialog on desk) for the upsert_customer
// command. Create only: a saved customer is edited in place on its own page (customer-detail-form.tsx).
// Sale channel is required — it decides the customer's prices.
"use client";

import { useSimilarNames } from "@/components/mgr/similar-names";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { E } from "@/components/mgr/e";
import { CustomerAccountFields, CustomerLicenseField, CustomerPaymentTermsField, CustomerSaleChannelField, CustomerTaxTreatmentField } from "@/components/mgr/views/customer";
import { Button } from "@/components/ui/button";
import { CommandForm, CommandFormFooter, CommandFormMessage } from "@/components/mgr/command-form";
import { useCommandForm } from "@/lib/commands/use-command-form";
import type { CustomerType, PaymentTerm } from "@/lib/mgr/enums";
import { customerNameError, customerStateReason, type CustomerEditValues } from "@/lib/mgr/customer-view";
import { paymentTermLabel } from "@/lib/mgr/labels";
import { CUSTOMER_SHEET_PARAM, sheetHref } from "@/lib/mgr/order-sheet";
import type { TaxTreatment } from "@/lib/mgr/tax-treatments";
import { submitReason } from "@/lib/mgr/submit-reason";
import { useTouchedLines } from "@/lib/mgr/touched-lines";

export type { TaxTreatment };

/** upsert_customer input from form values, shared by this dialog and the
 *  inline Customer detail form: blanks become undefined, state is uppercased
 *  and sent for a US customer only (another country has none). */
export const upsertCustomerInput = (values: CustomerEditValues, id?: string) => ({
  ...(id ? { id } : {}),
  name: values.name,
  alias: values.alias.trim() ? values.alias : undefined,
  type: values.type as CustomerType,
  country: values.country,
  state: values.country === "US" ? values.state.toUpperCase() : undefined,
  saleChannelId: values.saleChannelId,
  licenseNumber: values.licenseNumber || undefined,
  paymentTerms: values.paymentTerms as PaymentTerm,
  taxTreatment: (values.taxTreatment || undefined) as TaxTreatment | undefined,
  // Only the detail form has the field; leaving it out keeps the saved delay.
  ...(values.releaseDelayDays === undefined ? {} : { releaseDelayDays: Number(values.releaseDelayDays) }),
  // The same for the release share; a blank field removes the typed share.
  ...(values.releaseSharePct === undefined ? {} : { releaseSharePct: values.releaseSharePct.trim() === "" ? null : Number(values.releaseSharePct) }),
});

/** Wholesale is the channel a wholesale account almost always sits on, so it is
 * the create-form default; the brewery's first channel stands in if it is gone. */
const defaultChannel = (channels: { id: string; name: string }[]) =>
  channels.find((c) => c.name === "Wholesale")?.id ?? channels[0]?.id ?? "";

export function CustomerForm({ channels }: { channels: { id: string; name: string }[] }) {
  const [name, setName] = useState("");
  const [alias, setAlias] = useState("");
  const [type, setType] = useState<CustomerType>("retailer");
  const [country, setCountry] = useState("US");
  const [state, setState] = useState("");
  const [saleChannelId, setSaleChannelId] = useState(defaultChannel(channels));
  const [licenseNumber, setLicenseNumber] = useState("");
  const [paymentTerms, setPaymentTerms] = useState("net30");
  const [taxTreatment, setTaxTreatment] = useState<TaxTreatment | "">("");
  const touched = useTouchedLines(false);
  const nameError = customerNameError(name);
  const similar = useSimilarNames("customer");
  const router = useRouter();
  const form = useCommandForm("upsert_customer", {
    validationFields: ["name", "alias", "country", "state", "saleChannelId", "licenseNumber"],
    build: () => upsertCustomerInput({ name, alias, type, country, state, saleChannelId, licenseNumber, paymentTerms, taxTreatment }),
    reset: () => {
      setName("");
      setAlias("");
      setType("retailer");
      setCountry("US");
      setState("");
      setSaleChannelId(defaultChannel(channels));
      setLicenseNumber("");
      setPaymentTerms("net30");
      setTaxTreatment("");
    },
    // A searched list leaves out a new customer whose name misses the search, and ship-tos are added on the
    // customer itself, so the message opens it over the list as a row link does. The search is read at the
    // click, so one changed while the message is up is kept.
    onSuccess: data => toast.success("Customer created", {
      action: { label: "Open customer", onClick: () => router.push(sheetHref("/customers", location.search.slice(1), CUSTOMER_SHEET_PARAM, (data as { id: string }).id), { scroll: false }) },
    }),
  });

  const stateReason = customerStateReason({ country, state });
  return (
    <CommandForm open={form.open} onOpenChange={form.setOpen} title="New customer" trigger={<Button size="sm">New customer</Button>}>
        <form noValidate onSubmit={event => {
          touched.touch(0);
          if (nameError || stateReason) {
            event.preventDefault();
            event.stopPropagation();
            return;
          }
          void form.submit(event);
        }} className="flex flex-col gap-4">
          <CustomerAccountFields values={{ name, alias, type, country, state }} controls={{
            name: { id: "customer-name", onChange: setName, onBlur: () => { touched.touch(0); similar.check(name); }, error: (touched.shown(0) ? nameError : undefined) ?? form.fieldErrors.name, note: similar.note },
            alias: { id: "customer-alias", onChange: setAlias, error: form.fieldErrors.alias },
            type: { id: "customer-type", onChange: value => setType(value as CustomerType) },
            country: { id: "customer-country", onChange: setCountry, error: form.fieldErrors.country },
            state: { id: "customer-state", onChange: setState, error: form.fieldErrors.state },
          }} />
          <CustomerSaleChannelField value={saleChannelId} channels={channels} controls={{ id: "customer-sale-channel", onChange: setSaleChannelId, error: form.fieldErrors.saleChannelId }} />
          <CustomerLicenseField value={licenseNumber} controls={{ id: "customer-license", onChange: setLicenseNumber, error: form.fieldErrors.licenseNumber }} />
          <CustomerPaymentTermsField value={paymentTerms} controls={{ id: "customer-terms", onChange: setPaymentTerms, displayValue: paymentTermLabel(paymentTerms) }} />
          <CustomerTaxTreatmentField value={taxTreatment} controls={{ id: "customer-tax", onChange: value => setTaxTreatment(value as TaxTreatment | "") }} />
          {/* upsert_customer takes no ship-to; ship-tos are upsert_ship_to on Customer detail. */}
          {E.info("Add ship-to addresses on the customer’s page after you create the customer.")}
          <CommandFormMessage error={form.error} />
          <CommandFormFooter>
            {E.submit("Create customer", {
              submitting: form.submitting,
              busy: "Creating…",
              reason: submitReason([...(nameError ? ["a name"] : []), ...(stateReason ? ["a state"] : [])]),
            })}
          </CommandFormFooter>
        </form>
      </CommandForm>
  );
}
