// components/mgr/views/material-lot-trace.tsx — shared supplier-lot recall surface.
import { Fragment } from "react";
import Link from "next/link";
import { rowLinkPrefetch } from "@/lib/mgr/row-link-prefetch";
import { E } from "@/components/mgr/e";
import { LotRecipients } from "./lot-trace";
import type { MaterialLotTraceViewModel } from "@/lib/mgr/material-lot-trace-view";

export function MaterialLotTraceView({ model }: { model: MaterialLotTraceViewModel }) {
  return <>
    {E.back("Compliance", model.title, undefined, model.backHref)}
    {E.fld("Material lot", model.detail)}
    {E.fld("Recorded balance", model.balance)}
    {model.pendingTurns.length > 0 && <>
      {E.note("Ingredient trace incomplete. The turns below have unreconciled ingredients, so this lot may have reached more tanks, finished lots and recipients than are listed.")}
      {E.ttl("Ingredients pending · brewery-wide")}
      {model.pendingTurns.map(row => <Fragment key={row.key}>{E.fld(row.title, row.detail ?? "")}</Fragment>)}
    </>}
    {E.ttl("Effective consumption")}
    {model.uses.length ? model.uses.map(use => <Fragment key={use.id}>{E.fld(use.href ? <Link href={use.href} prefetch={rowLinkPrefetch(use.href)} className="underline">{use.title}</Link> : use.title, use.detail)}</Fragment>) : E.blank("No recorded consumption")}
    {E.ttl("In tanks now")}
    {model.tanks.length ? model.tanks.map(tank => <Fragment key={tank.key}>{E.fld(tank.title, [tank.detail, tank.trailing].filter(Boolean).join(" · "))}</Fragment>) : E.blank("No recorded beer from this lot is in a tank")}
    {E.ttl("Finished lots")}
    {model.lots.length ? model.lots.map(lot => <Fragment key={lot.id}>{E.nav(lot.title, lot.detail, "", undefined, lot.href)}</Fragment>) : E.blank("No recorded finished lots")}
    {E.ttl("Recipients")}
    <LotRecipients recipients={model.recipients} empty="No recorded shipments of these lots" />
    {E.note(model.note)}
  </>;
}
