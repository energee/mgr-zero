"use client";

import { lineLabel } from "@/lib/mgr/brand-lines";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { useCommandContext } from "@/lib/brewery-provider";
import { breweryDate } from "@/lib/date-format";
import type { ShipSources } from "@/lib/commands/orders";
import { DraftNotice } from "@/components/mgr/draft-notice";
import { useKeptChecked } from "@/components/mgr/kept-entries";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { stopEnterSubmit } from "@/components/mgr/irreversible-submit";
import { ShipView } from "@/components/mgr/views/ship";
import { ShipmentDoneView } from "@/components/mgr/views/shipment-done";
import { CompleteTransferView } from "@/components/mgr/views/complete-transfer";
import { ShipmentSourcesView, type ShipmentAllocations } from "@/components/mgr/views/shipment-sources";
import { shipSourceLabel, shipsShort, toShipViewProps, type ShipSnapshot } from "@/lib/mgr/ship-view";
import { readShipDraft, shipBasis, shipDraftKey, writeShipDraft, type ShipChoices } from "@/lib/mgr/ship-draft";
import { toShipmentDoneViewProps, type ShipmentDoneViewModel } from "@/lib/mgr/shipment-done-view";
import { toCompleteTransferViewProps } from "@/lib/mgr/complete-transfer-view";
import type { KegShortage } from "@/lib/mgr/keg-fleet-view";
import { submitReason } from "@/lib/mgr/submit-reason";
import { fromTicks, toTicks } from "@/lib/mgr/quantity-input";

export type ShippingSnapshot = ShipSnapshot & { order: ShipSnapshot["order"] & { kind: string; to_location_id: string | null } };

/** The ship_order lines: quantities, chosen sources, and a trimmed reason for
 *  each line shipped short (the server refuses one without). */
export function buildShipLines(lines: ShippingSnapshot["lines"], qtys: Record<string, string>, allocations: ShipmentAllocations, available: ShipSources, reasons: Record<string, string> = {}) {
  return lines.map(line => ({
    lineId: line.id, qty: Number(qtys[line.id]), ordered: Number(line.qty_ordered), picked: Number(line.qty_picked),
    shortReason: shipsShort(line, Number(qtys[line.id])) ? reasons[line.id]?.trim() || undefined : undefined,
    sources: Number(qtys[line.id]) === 0 ? [] : (allocations[line.id] ?? []).map(row => {
      const source = available.stock.find(stock => `${stock.bin_id}:${stock.lot_id ?? ""}` === row.key && stock.stock_id === line.sku_id);
      return { binId: source?.bin_id, lotId: source?.lot_id ?? null, qty: Number(row.qty), toBinId: row.toBinId || undefined };
    }),
  }));
}

/** Ship's starting sources (#1504): a line starts with one source when exactly
 *  one recorded bin and lot holds its whole quantity; any other line starts with
 *  none, for the user to choose. A transfer's only destination bin, if it has just one,
 *  is chosen too. */
export function defaultShipAllocations(lines: ShippingSnapshot["lines"], qtys: Record<string, string>, available: ShipSources): ShipmentAllocations {
  const toBinId = available.destinationBins.length === 1 ? available.destinationBins[0].id : "";
  return Object.fromEntries(lines.map(line => {
    const quantity = Number(qtys[line.id]);
    const covering = available.stock.filter(stock => stock.stock_id === line.sku_id && stock.qty >= quantity);
    if (!(quantity > 0) || covering.length !== 1) return [line.id, []];
    return [line.id, [{ key: `${covering[0].bin_id}:${covering[0].lot_id ?? ""}`, qty: String(quantity), toBinId }]];
  }));
}

/** Missing source details, including totals and duplicate bin/lot selections. */
export function shipmentSourceNeeds(lines: ShippingSnapshot["lines"], qtys: Record<string, string>, allocations: ShipmentAllocations, available: ShipSources, transfer: boolean): string[] {
  return lines.flatMap(line => {
    const quantity = Number(qtys[line.id]);
    if (!(quantity > 0)) return [];
    const { name } = lineLabel(line.skus);
    const rows = allocations[line.id] ?? [];
    const missing: string[] = [];
    if (!available.stock.some(stock => stock.stock_id === line.sku_id)) missing.push(`recorded stock of ${name} in a bin at the ship-from location`);
    else if (!rows.length || rows.some(row => !available.stock.some(stock => stock.stock_id === line.sku_id && `${stock.bin_id}:${stock.lot_id ?? ""}` === row.key))) {
      missing.push(`a source bin and lot for ${name}`);
    }
    const validQuantities = rows.every(row => row.qty.trim() !== "" && Number.isFinite(Number(row.qty)) && Number(row.qty) > 0);
    if (!validQuantities) missing.push(`a source quantity above zero for ${name}`);
    if (transfer && rows.some(row => !row.toBinId)) missing.push(`a destination bin for ${name}`);
    if (rows.length && validQuantities) {
      const total = rows.reduce((sum, row) => sum + Number(row.qty), 0);
      if (Math.abs(total - quantity) > 1e-9) missing.push(`source quantities totaling ${quantity} for ${name} (currently ${fromTicks(toTicks(total))})`);
    }
    const keys = rows.map(row => row.key).filter(Boolean);
    if (new Set(keys).size !== keys.length) missing.push(`each bin and lot chosen only once for ${name}`);
    return missing;
  });
}

/** The reasons still missing from lines that ship short. */
export function shortReasonNeeds(lines: ShippingSnapshot["lines"], qtys: Record<string, string>, reasons: Record<string, string>): string[] {
  return lines.filter(line => shipsShort(line, Number(qtys[line.id])) && !reasons[line.id]?.trim())
    .map(line => `a reason for shipping ${lineLabel(line.skus).name} short`);
}

/** Match ship_order: save a submitted shortage reason, otherwise keep the
 *  persisted short-pick reason rather than an unsaved edit. */
export function shippedLines(lines: ShippingSnapshot["lines"], ship: ReturnType<typeof buildShipLines>) {
  return lines.map((line, i) => ({ ...line, qty_shipped: ship[i].qty, short_reason: ship[i].shortReason ?? line.short_reason ?? null }));
}

/** Every line typed as 0, which ship_order refuses. A cleared quantity is not a 0. */
function shipsNothing(lines: ShippingSnapshot["lines"], qtys: Record<string, string>): boolean {
  return lines.every(line => qtys[line.id].trim() !== "" && Number(qtys[line.id]) === 0);
}

const RESTORED = "Restored what you had entered. Check it before you ship.";
const CHANGED = "This order's lines, pick, stock or bins changed since you entered bins and lots, so the page starts over.";
const NOT_RESTORED = "What you had entered could not be restored. Enter it again.";
const NOT_KEPT = "What you enter could not be kept in this tab. It is lost if you leave the page before shipping.";

/** The lines Ship is drawn from, as text to compare: which lines, how many ordered, how many picked. */
function lineQuantities(lines: ShippingSnapshot["lines"]): string {
  return JSON.stringify(lines.map(line => [line.id, line.qty_ordered, line.qty_picked]));
}

type ShipFormProps = {
  snapshot: ShippingSnapshot; available: ShipSources; timeZone: string;
  /** Whether this person may cancel the order, which is what an order with nothing on it needs (#2784). */
  canCancel: boolean;
  canReturn?: boolean;
};

/** Ship and Complete transfer. A refused ship reads the order again; when its lines or counts changed, the choices
 *  made for the old ones cannot ship, so ShipChoicesForm is drawn afresh and never reads them against the new lines. */
export function ShipForm(props: ShipFormProps) {
  const action = useCommandAction();
  const lines = lineQuantities(props.snapshot.lines);
  const [drawn, setDrawn] = useState({ lines, startedOver: false });
  if (drawn.lines !== lines) {
    setDrawn({ lines, startedOver: true });
    // The refusal beside the button is about the old quantities, and the notice may be scrolled out of view.
    action.setError("This order was changed after you opened it. Check the current lines and counts before shipping.");
  }
  return <ShipChoicesForm key={lines} {...props} action={action} startedOver={drawn.startedOver} />;
}

/** What is entered is kept in this tab as it changes (lib/mgr/ship-draft.ts) and cleared once the order ships.
 *  Shipped on shows the brewery's today until someone picks a day, and only a picked day is sent: a page left open
 *  past midnight ships on the new day. A transfer has no Shipped on. */
function ShipChoicesForm({ snapshot, available, timeZone, canCancel, canReturn = false, action, startedOver }: ShipFormProps & {
  action: ReturnType<typeof useCommandAction>;
  /** The order changed while the page was open, so these are not the choices the person made. */
  startedOver: boolean;
}) {
  const router = useRouter();
  const transfer = snapshot.order.kind === "taproom_transfer";
  const { busy, error, setError, run } = action;
  const key = shipDraftKey(useCommandContext(), snapshot.order.id);
  const checked = useKeptChecked();
  // Fixed when the page loads: a later refresh of the stock must not vouch for choices made before it.
  const [basis] = useState(() => shipBasis(snapshot.lines, available));
  const [initial] = useState((): ShipChoices => {
    const qtys = Object.fromEntries(snapshot.lines.map(line => [line.id, String(line.qty_picked ?? 0)]));
    return {
      qtys, allocations: defaultShipAllocations(snapshot.lines, qtys, available),
      reasons: Object.fromEntries(snapshot.lines.map(line => [line.id, line.short_reason ?? ""])),
      carrier: "", tracking: "", invoiceTiming: "now",
    };
  });
  const [choices, setChoices] = useState(initial);
  const [notice, setNotice] = useState<string | null>(startedOver ? CHANGED : null);
  const { qtys, allocations, reasons, pickedDay, carrier, tracking, invoiceTiming } = choices;
  const today = breweryDate(timeZone);
  // The server drew this page without the tab's storage, so the kept choices come in after it loads.
  useEffect(() => {
    function restore() {
      try {
        const kept = readShipDraft(sessionStorage.getItem(key), basis);
        if (kept === "changed") {
          sessionStorage.removeItem(key);
          setNotice(CHANGED);
        } else if (kept) {
          setChoices(kept);
          setNotice(RESTORED);
        }
      } catch { setNotice(NOT_RESTORED); }
    }
    if (checked) restore();
  }, [key, basis, checked]);
  function change(patch: Partial<ShipChoices>) {
    const next = { ...choices, ...patch };
    setChoices(next);
    try {
      // Cleared first: a write that fails must not leave older entries to come back.
      sessionStorage.removeItem(key);
      // A form put back to how it opened has nothing to restore.
      if (JSON.stringify(next) !== JSON.stringify(initial)) writeShipDraft(sessionStorage, key, basis, next);
      if (notice === NOT_KEPT) setNotice(null);
    } catch { setNotice(NOT_KEPT); }
  }
  function startOver() {
    sessionStorage.removeItem(key);
    setChoices(initial);
    setNotice(null);
    setError(null);
  }
  const [result, setResult] = useState<ShipmentDoneViewModel | null>(null);
  const proposed = { ...snapshot, invoiceTiming, lines: snapshot.lines.map(line => ({ ...line, qty_shipped: Number(qtys[line.id]) })) };
  // A pickup order ships invoiced now (ship_order refuses on_delivery for it); the model says which.
  const model = toShipViewProps(proposed);
  const sources = <ShipmentSourcesView lines={snapshot.lines.map(line => ({
    key: line.id, name: lineLabel(line.skus).name, qty: Number(qtys[line.id]),
    options: available.stock.filter(stock => stock.stock_id === line.sku_id).map(stock => ({
      key: `${stock.bin_id}:${stock.lot_id ?? ""}`,
      label: shipSourceLabel(stock, available.bins),
    })),
  }))} allocations={allocations} onChange={value => { setError(null); change({ allocations: value }); }} destinationBins={available.destinationBins} requiresDestination={transfer} disabled={busy} />;
  const needs = [
    ...(transfer ? [] : shortReasonNeeds(snapshot.lines, qtys, reasons)),
    ...shipmentSourceNeeds(snapshot.lines, qtys, allocations, available, transfer),
  ];
  if (pickedDay === "") needs.unshift("a shipped date");
  const nothing = shipsNothing(snapshot.lines, qtys);
  const nothingToShip = `Nothing to ship. ${canCancel ? "Cancel this order instead." : "Ask Admin or Sales to cancel this order."}`;
  const reason = nothing ? nothingToShip : submitReason(needs);
  // A refused ship's error describes the old quantities; editing them clears it (#1385).
  const onQuantity = (id: string, value: string) => {
    setError(null);
    const rows = allocations[id] ?? [];
    change({
      qtys: { ...qtys, [id]: value },
      ...(rows.length === 1 ? { allocations: { ...allocations, [id]: [{ ...rows[0], qty: value }] } } : {}),
    });
  };
  const messages = <>
    <CommandFormMessage error={error} />
    {nothing && canCancel && <Link className="text-sm underline" href={`/orders/${snapshot.order.id}#cancel-order`}>Go to Cancel order</Link>}
  </>;
  const noticeView = notice && <DraftNotice onStartOver={notice === RESTORED ? startOver : undefined} whileTyping={notice === NOT_KEPT}>{notice}</DraftNotice>;
  if (result) return <ShipmentDoneView model={result} />;
  return <form className="contents" onKeyDown={stopEnterSubmit} onSubmit={event => {
    event.preventDefault();
    if (busy || reason) return;
    const ship = buildShipLines(snapshot.lines, qtys, allocations, available, reasons);
    void run("ship_order", {
      orderId: snapshot.order.id, carrier: carrier || undefined, tracking: tracking || undefined, invoiceTiming: model.invoiceTiming, shippedOn: pickedDay, ship,
    }, data => {
      sessionStorage.removeItem(key);
      if (transfer) { router.push(`/orders/${snapshot.order.id}`); return; }
      const { invoice_id: invoiceId, warnings } = data as { invoice_id: string | null; warnings?: KegShortage[] };
      setResult(toShipmentDoneViewProps({ ...proposed, canReturn, warnings, lines: shippedLines(snapshot.lines, ship), invoice: invoiceId ? { invoice_no: null } : null, invoiceHref: invoiceId ? `/invoices/${invoiceId}` : undefined }));
    }, {
      // The order may have changed while Ship was open: read it again, and the page opens the step it now needs.
      onFailure: ({ kind }) => { if (kind === "definitive") router.refresh(); },
    });
  }}>
    {transfer
      ? <CompleteTransferView model={toCompleteTransferViewProps(proposed)} notice={noticeView} quantities={qtys} onQuantity={onQuantity} sources={sources} messages={messages} submitting={busy} reason={reason} />
      : <ShipView model={model} notice={noticeView} quantities={qtys} onQuantity={onQuantity}
          reasons={reasons} onReason={(id, value) => change({ reasons: { ...reasons, [id]: value } })}
          shippedOn={pickedDay ?? today} today={today} onShippedOn={value => { setError(null); change({ pickedDay: value }); }}
          carrier={carrier} tracking={tracking}
          onCarrier={value => change({ carrier: value })} onTracking={value => change({ tracking: value })} onInvoiceTiming={value => change({ invoiceTiming: value })} sources={sources} messages={messages} submitting={busy} reason={reason} />}
  </form>;
}
