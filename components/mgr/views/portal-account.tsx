// Portal account details from get_portal_account.
import { Fragment } from "react";
import { E } from "@/components/mgr/e";
import type { PortalAccountViewModel } from "@/lib/mgr/portal-account-view";

export function PortalAccountView({ model, breweryName, breweryPhone }: {
  model: PortalAccountViewModel;
  breweryName: string;
  breweryPhone: string | null;
}) {
  return (
    <>
      {E.hd(model.customer)}
      {E.fld("Brewery", <>{breweryName}{breweryPhone && <>.{E.call(breweryPhone)}</>}</>)}
      {model.shipTos.map((s) => (
        <div key={s.key} className="[&_[data-slot=item-description]]:line-clamp-none [&_[data-slot=item-description]]:wrap-anywhere">{E.row(s.title, s.detail)}</div>
      ))}
      {E.row(model.membership.title, model.membership.detail, model.membership.trailing)}
      {model.deposits.map((d) => (
        <Fragment key={d.key}>{E.row(d.title, d.detail, d.amount)}</Fragment>
      ))}
      {E.info(model.info)}
    </>
  );
}
