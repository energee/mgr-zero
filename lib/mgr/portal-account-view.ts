// lib/mgr/portal-account-view.ts — view-model for portal Account.
// Maps get_portal_account onto PortalAccountView. Empty deposits omit rows.
import { SIZE_LABEL } from "./keg-labels";
import { money } from "./money";
import { shipToPlace } from "./ship-to-view";
import { buyerAccountWorkflow } from "./commerce-workflow";

export type PortalAccountShipToView = {
  key: string;
  title: string;
  detail: string;
};

export type PortalAccountMembershipView = {
  title: string;
  detail: string;
  trailing: string;
};

export type PortalAccountDepositView = {
  key: string;
  title: string;
  detail: string;
  amount: string;
};

export type PortalAccountViewModel = {
  customer: string;
  shipTos: PortalAccountShipToView[];
  membership: PortalAccountMembershipView;
  deposits: PortalAccountDepositView[];
  info: string;
};

/** get_portal_account payload. */
export type PortalAccountSnapshot = {
  customer: { id: string; name: string };
  shipTos: { id: string; label: string; country: string; city: string | null; state: string | null; is_default?: boolean }[];
  membership: { userId: string };
  fulfillmentSource?: { id: string; name: string } | null;
  deposits: { kegSize: string | null; kegsOnDeposit: number; depositCents: number }[];
};

/** Map a get_portal_account payload onto PortalAccountView. */
export function toPortalAccountViewProps({
  customer,
  shipTos,
  deposits,
  fulfillmentSource,
}: PortalAccountSnapshot): PortalAccountViewModel {
  const workflow = fulfillmentSource === undefined ? undefined : buyerAccountWorkflow({ shipTos, fulfillmentSource });
  return {
    customer: customer.name,
    shipTos: shipTos.map((s) => ({
      key: s.id,
      title: `${s.label} ship-to${s.is_default ? " · default" : ""}`,
      detail: shipToPlace(s),
    })),
    membership: { title: "You · buyer", detail: "This login", trailing: "Active" },
    deposits: deposits.filter((d) => d.kegsOnDeposit !== 0).map((d) => ({
      key: d.kegSize ?? "all",
      title: "Keg deposits held",
      detail: `${d.kegsOnDeposit} × ${SIZE_LABEL[d.kegSize ?? ""] ?? d.kegSize ?? "keg"}`,
      amount: money(d.depositCents),
    })),
    info: workflow?.recovery ?? "Contact the brewery to change account details.",
  };
}
