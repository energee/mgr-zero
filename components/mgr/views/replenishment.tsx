"use client";

import { Fragment, useId, useMemo, type FormEventHandler, type ReactNode } from "react";
import Link from "next/link";
import { E } from "@/components/mgr/e";
import { ScopePick } from "@/components/mgr/scope-pick";
import { OnHand } from "@/components/mgr/views/finished-goods";
import { RecordTable } from "@/components/mgr/views/record-table";
import { hasAtMostTwoDecimals } from "@/lib/mgr/quantity-input";
import type { ReplenishmentAllocation, ReplenishmentViewModel } from "@/lib/mgr/replenishment-view";
import { compareSortValues } from "@/lib/mgr/table-sort";
import { replenishmentLines, replenishReason } from "@/lib/replenishment-form";
import { WORK_CHIPS } from "@/lib/mgr/work-view";
import { WorkKindTabs } from "@/components/mgr/views/work-kind-tabs";
import { replenishmentWorkflow, shortfallsWorkflow } from "@/lib/mgr/fulfillment-workflow";

export type ReplenishmentViewProps = {
  model: ReplenishmentViewModel;
  fromLocationId: string;
  qtys: Record<string, string>;
  onSource?: (id: string) => void;
  onQuantity?: (skuId: string, qty: string) => void;
  onSubmit?: FormEventHandler<HTMLFormElement>;
  quantityActions?: ReactNode;
  releaseAction?: (allocation: ReplenishmentAllocation) => ReactNode;
  feedback?: ReactNode;
  /** What the order would leave short, drawn above the button. The button stays available. */
  shortage?: string;
  submitAction?: ReactNode;
  workHrefs?: Record<string, string>;
};

function TransferQuantity({ skuId, sku, value, onQuantity }: {
  skuId: string;
  sku: string;
  value: string;
  onQuantity?: ReplenishmentViewProps["onQuantity"];
}) {
  const id = useId();
  return <div className="w-40 max-w-full md:ml-auto">{E.edit(`${sku} transfer quantity`, value, "number", undefined, {
    id,
    hideLabel: true,
    error: hasAtMostTwoDecimals(Number(value)) ? undefined : "Enter at most two decimal places.",
    min: 0,
    step: "any",
    onChange: (qty) => onQuantity?.(skuId, qty),
  })}</div>;
}

export function ReplenishmentView({
  model,
  fromLocationId,
  qtys,
  onSource,
  onQuantity,
  onSubmit,
  quantityActions,
  releaseAction,
  feedback,
  shortage,
  submitAction,
  workHrefs,
}: ReplenishmentViewProps) {
  const sourceId = useId();
  const workflow = replenishmentWorkflow(model.suggestions);
  const stockWorkflow = shortfallsWorkflow(model.shortfalls);
  const suggestions = useMemo(() => [...model.suggestions].sort((a, b) => compareSortValues(a.sku, b.sku)), [model.suggestions]);
  const allocations = useMemo(() => [...model.allocations].sort((a, b) => compareSortValues(a.sku, b.sku)), [model.allocations]);
  const shortfalls = useMemo(() => [...model.shortfalls].sort((a, b) => compareSortValues(a.detail.title, b.detail.title)), [model.shortfalls]);

  return <>
    {E.back("Work", "Replenishment", undefined, model.backHref)}
    <WorkKindTabs chips={WORK_CHIPS} current="replenishment" hrefs={workHrefs} />
    <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
      <div className="md:w-64"><ScopePick label="Location" value={model.locationId ?? ""} options={model.locations} /></div>
      {model.locationId && model.canEdit && <div className="flex flex-wrap gap-2">
        {quantityActions !== undefined ? quantityActions : E.btns([["Set taproom par", "ghost"], ["Set standing allocation", "ghost"]])}
      </div>}
    </div>

    {E.ttl("Taproom replenishment")}
    {!model.locationId ? E.blank("No taprooms yet: add one under Locations") : <>
      {model.locationName && <p className="text-sm text-muted-foreground">{model.locationName}</p>}
      <form onSubmit={(event) => {
        if (!onSubmit) { event.preventDefault(); return; }
        onSubmit(event);
      }} className="flex flex-col gap-4">
        <div className="md:w-64">{E.pick("From", fromLocationId, model.sources.map((source) => ({ value: source.id, label: source.name })), {
          id: sourceId,
          placeholder: "Select location",
          onChange: onSource,
          empty: {
            text: "There is no other location to send from. An admin adds one in Locations.",
            ...(model.locationsHref ? { label: "Open Locations", href: model.locationsHref } : {}),
          },
        })}</div>
        {suggestions.length ? <RecordTable
          sortLabel="suggestions"
          headers={["SKU", "Par", "On hand", "On order", "Suggested", "Transfer qty"]}
          align={["l", "r", "r", "r", "r", "r"]}
          rows={suggestions.map((suggestion) => {
            const qty = qtys[suggestion.skuId] ?? "";
            return {
              key: suggestion.skuId,
              href: null,
              cells: [suggestion.sku, suggestion.par, suggestion.onHand, suggestion.onOrder, suggestion.suggested,
                <TransferQuantity key="quantity" skuId={suggestion.skuId} sku={suggestion.sku} value={qty} onQuantity={onQuantity} />],
              sort: [suggestion.sku, suggestion.par, suggestion.onHand, suggestion.onOrder, suggestion.suggested, qty.trim() === "" ? null : Number(qty)],
            };
          })}
        /> : <p className="text-sm text-muted-foreground">No active SKU has a par at this taproom.{model.canEdit && " Set a taproom par to get suggestions."}</p>}
        {workflow.state === "no_replenishment_needed" && E.note("Stock on hand and on order meets the current pars. You can still enter transfer quantities.")}
        {feedback}
        {/* Always drawn, so a screen reader hears the warning change; empty, it takes no gap of its own. */}
        <div role="status" className="empty:-mt-4">{shortage && E.note(shortage)}</div>
        {/* With no suggestions there is nothing to order, so no withheld button or reason either. */}
        {suggestions.length > 0 && (submitAction !== undefined ? submitAction : E.pin(E.submit("Create replenishment order", {
          reason: replenishReason(fromLocationId, replenishmentLines(model.suggestions, qtys)),
        })))}
      </form>

      {E.ttl("Standing allocations", "standing-allocations")}
      {allocations.length ? <RecordTable
        sortLabel="standing allocations"
        headers={["SKU", "Reserved", <span key="release" className="sr-only">Release</span>]}
        align={["l", "r", "r"]}
        rows={allocations.map((allocation) => ({
          key: allocation.id,
          href: null,
          cells: [allocation.sku, allocation.qty, model.canEdit ? <Fragment key="release">{releaseAction !== undefined ? releaseAction(allocation) : E.act("Release", "destructive")}</Fragment> : null],
          sort: [allocation.sku, allocation.qty, null],
        }))}
      /> : <p className="text-sm text-muted-foreground">No standing allocations for this taproom.</p>}
    </>}

    {E.ttl("Shortfalls across all locations", "shortfalls")}
    <p className="text-sm text-muted-foreground">Inventory and reservations across all locations, independent of the selected taproom.</p>
    {model.skuFilter && model.allShortfallsHref && <Link href={model.allShortfallsHref} className="text-sm text-muted-foreground underline">All shortfalls</Link>}
    {stockWorkflow.state === "stock_shortfalls" ? <RecordTable
      sortLabel="shortfalls"
      headers={["SKU", "On hand", "Reserved", "Available", <span key="detail" className="sr-only">Reservations</span>]}
      align={["l", "r", "r", "r", "l"]}
      rows={shortfalls.map((shortfall) => ({
        key: shortfall.skuId,
        href: null,
        cells: [shortfall.detail.title, <OnHand key="on-hand" qty={shortfall.onHand} onTap={shortfall.onTap} />, shortfall.allocated,
          <span key="atp" className={shortfall.atp < 0 ? "text-destructive" : undefined}>{shortfall.atp}</span>,
          <details key="reservations" open={Boolean(model.skuFilter)} className="max-w-64 whitespace-normal wrap-anywhere">
            <summary className="cursor-pointer font-medium underline underline-offset-4">{E.verb("Reservations", shortfall.detail.title)}</summary>
            <div className="mt-2 flex w-64 max-w-full flex-col gap-2">
              {E.num(shortfall.detail.atp, shortfall.detail.atpDetail)}
              {shortfall.detail.rows.map((row) => <Fragment key={row.key}>
                {E.row(row.title, row.detail, E.act(E.verb("Review", `${row.title} · ${shortfall.detail.title}`), row.tone, row.href))}
              </Fragment>)}
            </div>
          </details>],
        sort: [shortfall.detail.title, shortfall.onHand, shortfall.allocated, shortfall.atp, null],
      }))}
    /> : <p className="text-sm text-muted-foreground">{model.skuFilter ? "This SKU has no current shortfall." : "No current shortfalls across all locations."}</p>}
  </>;
}
