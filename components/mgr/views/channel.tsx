// components/mgr/views/channel.tsx — shared Channel sheet body: the name, the
// labelled tax treatment chips with the selected treatment's hint, the one-way
// keg fee, whether its orders ship on pallets, and Save.
// It has no Delete; the in-use rule lives on the list (sale-channels.tsx).
import { useId, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { oneWayKegFeeError, type ChannelViewModel } from "@/lib/mgr/channel-view";
import { TAX_TREATMENTS, type TaxTreatment } from "@/lib/mgr/tax-treatments";
import { submitReason } from "@/lib/mgr/submit-reason";

export function ChannelView({
  model,
  controls = {},
  nameError,
  submitting = false,
  messages,
  footer,
}: {
  model: ChannelViewModel;
  nameError?: string | null;
  submitting?: boolean;
  controls?: {
    name?: (value: string) => void;
    taxTreatment?: (value: TaxTreatment) => void;
    oneWayKegFee?: (value: string) => void;
    pallets?: (value: boolean) => void;
  };
  messages?: ReactNode;
  footer?: ((submit: ReactNode) => ReactNode) | null;
}) {
  const nameId = useId();
  const feeId = useId();
  const feeError = oneWayKegFeeError(model.oneWayKegFee);
  const save = E.submit("Save channel", { submitting, reason: feeError ?? submitReason(model.name.trim() ? [] : ["a channel name"]) });
  const onTaxTreatment = controls.taxTreatment;
  return (
    <>
      {E.edit("Channel name", model.name, "text", undefined, { id: nameId, onChange: controls.name, required: Boolean(controls.name), error: nameError ?? undefined })}
      {E.ttl("Tax treatment", undefined, E.help("A customer can override this; a sale without a customer uses it. Filed months stay as they were.", "About Tax treatment"))}
      {E.chips(model.taxOptions, model.taxIndex, onTaxTreatment ? { onChange: index => onTaxTreatment(TAX_TREATMENTS[index]), label: "Tax treatment" } : undefined)}
      <div role="status">{E.polite(model.taxHint)}</div>
      {E.edit("One-way keg fee ($)", model.oneWayKegFee, "number", undefined, { onChange: controls.oneWayKegFee, id: feeId, min: 0, max: 21474836.47, step: 0.01, error: feeError, help: "Charged for each one-way keg on this channel's wholesale orders; blank or 0 is no fee. A saved draft keeps its fee until it is saved again or its buyer submits it." })}
      {E.row("Ships on pallets", "Off hides pallet figures from this channel's portal buyers", E.sw(model.pallets, "Ships on pallets", controls.pallets))}
      {model.saved && E.info("A tax change applies to every order not yet shipped, unless the customer has their own treatment. A fee change applies only to lines added later.")}
      {messages}
      {footer !== undefined ? footer?.(save) : save}
    </>
  );
}
