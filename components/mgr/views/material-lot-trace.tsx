// components/mgr/views/material-lot-trace.tsx — shared supplier-lot recall surface.
import { Fragment } from "react";
import { E } from "@/components/mgr/e";
import { LotRecipients } from "./lot-trace";
import type { MaterialLotTraceViewModel } from "@/lib/mgr/material-lot-trace-view";

export function MaterialLotTraceView({ model }: { model: MaterialLotTraceViewModel }) {
  return <>
    {E.back("Compliance", model.title, undefined, model.backHref)}
    {E.fld("Material lot", model.detail)}
    {E.fld("Recorded balance", model.balance)}
    {model.pendingTurns.length > 0 && <>
      {E.note("Ingredient trace incomplete. Unreconciled brew turns exist in this brewery. Their material lots are unknown, so additional finished lots and recipients cannot be identified. The results below show recorded use only; they do not establish that this material lot was used in these turns.")}
      {E.ttl("Ingredients pending · brewery-wide")}
      {model.pendingTurns.map(row => <Fragment key={row.key}>{E.fld(row.title, row.detail ?? "")}</Fragment>)}
    </>}
    {E.ttl("Effective consumption")}
    {model.uses.length ? model.uses.map(use => <Fragment key={use.id}>{E.fld(use.title, use.detail)}</Fragment>) : E.blank("No recorded consumption")}
    {E.ttl("Finished lots")}
    {model.lots.length ? model.lots.map(lot => <Fragment key={lot.id}>{E.nav(lot.title, lot.detail, "", undefined, lot.href)}</Fragment>) : E.blank("No recorded finished lots")}
    {E.ttl("Recipients")}
    <LotRecipients recipients={model.recipients} empty="No recorded shipments of these lots" />
    {E.note(model.note)}
  </>;
}
