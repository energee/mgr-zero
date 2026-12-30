"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { NewOrderView } from "@/components/mgr/views/new-order";
import Link from "next/link";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { DraftNotice } from "@/components/mgr/draft-notice";
import { useCommandContext } from "@/lib/brewery-provider";
import { readRecoveries } from "@/lib/commands/recovery";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { useCommandQuery } from "@/components/mgr/query-provider";
import { QueryFeedback } from "@/components/mgr/query-feedback";
import { breweryDate } from "@/lib/date-format";
import { itemsEstimate, orderLineDetail } from "@/lib/mgr/new-order-view";
import { orderDraftKey, readOrderDraft, writeOrderDraft, type OrderDraft } from "@/lib/mgr/order-draft";
import { CUSTOMER_SHEET_PARAM, sheetHref } from "@/lib/mgr/order-sheet";
import { defaultShipToId, initialOrderChoices, isBlankLine, isUnavailableSku, orderFormReadiness, skuPickerChannel, toSkuOptions, type SkuOption } from "@/lib/order-form-rules";

export type CustomerOption = {
  id: string;
  name: string;
  sale_channel_id: string;
  sale_channels: { name: string };
  shipTos: { id: string; label: string; is_default?: boolean }[];
};
export type LocationOption = { id: string; name: string; kind: "warehouse" | "taproom" };
/** `unit_price_cents` comes only with a list_skus narrowed to a sale channel: the price there. */
export type SkuRow = { id: string; name: string; brands: { name: string; alias: string | null } | null; formats: { name: string; package_type: string } | null; unit_price_cents?: number };

const RESTORED = "Restored the order you had not saved.";
const UNANSWERED = "This order was sent, but no answer came back, so it may be saved already. Check Orders before you save it again.";
const NOT_RESTORED = "The order you had not saved could not be restored. Enter it again.";
const NOT_KEPT = "This order could not be kept in this tab. It is lost if you leave the page before saving.";

/** Why a save or submit failed, led by what became of the order. `unsubmitted` is null after Save draft; after Save
 *  and submit it is the saved order's id, or "" when the save itself failed. `lost` means no answer came, so it may have worked. */
function failureText(error: string, lost: boolean, unsubmitted: string | null) {
  if (unsubmitted) return `The order is saved, but it ${lost ? "may not have been" : "was not"} submitted: ${error}`;
  if (unsubmitted === "" && lost) return `The order may be saved as a draft, but it was not submitted: ${error}`;
  return error;
}

/** The typed order is kept in this tab as it changes (lib/mgr/order-draft.ts) and cleared by a save.
 *  Save draft opens the draft; Save and submit also submits it and opens Review and confirm. */
export function OrderForm({
  customers,
  locations,
  skus,
  fractional,
  timeZone,
  feedback,
  linkedCustomerId,
  fulfillmentLocationId,
  atp,
  canCreateCustomer = false,
}: {
  customers: CustomerOption[];
  locations: LocationOption[];
  skus: SkuOption[];
  fractional: boolean;
  canCreateCustomer?: boolean;
  timeZone: string;
  feedback?: ReactNode;
  /** `?customerId=` from the link that opened New order; see initialOrderChoices. */
  linkedCustomerId?: string;
  /** The brewery's portal fulfillment warehouse, Source's starting choice among several; see initialOrderChoices. */
  fulfillmentLocationId?: string | null;
  /** get_atp for every SKU; undefined until it loads. */
  atp?: { sku_id: string; qty: number }[];
}) {
  const router = useRouter();
  const initial = initialOrderChoices(customers, locations, linkedCustomerId, fulfillmentLocationId);
  const blank: OrderDraft = {
    kind: "wholesale", ...initial, toLocationId: "", requestedShipDate: "", poNumber: "", pickup: false, lines: [{ skuId: "", qty: "" }], note: "",
  };
  const context = useCommandContext();
  const key = orderDraftKey(context);
  // Storage is read on the first render: New order draws this form only in the browser, once its options have loaded.
  const [{ order, notice, sent }, setDraft] = useState<{ order: OrderDraft; notice: string | null; sent?: string }>(openDraft);
  const { kind, customerId, shipToId, fromLocationId, toLocationId, requestedShipDate, poNumber, pickup, lines, note } = order;

  /** Whether the order sent as this input still waits for an answer, held by its saved request. */
  function unanswered(input?: string) {
    return input !== undefined && readRecoveries(sessionStorage, context).some(request => request.name === "create_order" && JSON.stringify(request.input) === input);
  }
  function readKept(link?: string) {
    return readOrderDraft(sessionStorage.getItem(key), { customers, locations, linkedCustomerId: link });
  }
  /** The kept order, else a blank one. An order that was sent goes once its request is retried or
   *  discarded: it may be saved by then, and restoring it could save it twice. */
  function openDraft() {
    try {
      const kept = readKept(linkedCustomerId);
      if (kept && (kept.sent === undefined || unanswered(kept.sent))) return { order: kept.order, sent: kept.sent, notice: kept.sent === undefined ? RESTORED : UNANSWERED };
      if (kept) sessionStorage.removeItem(key);
      return { order: blank, notice: null };
    } catch { return { order: blank, notice: NOT_RESTORED }; }
  }
  /** Keeps the order in the tab and on screen. `sending` is the input it is about to be sent as;
   *  an earlier send that is still unanswered comes first. */
  function keep(next: OrderDraft, sending?: string) {
    let tied = sending;
    let warning = notice === NOT_KEPT ? null : notice;
    try {
      if (unanswered(sent)) tied = sent;
      if (tied === undefined && notice === UNANSWERED) warning = null;
      // A form put back to blank has nothing to restore.
      if (tied === undefined && JSON.stringify(next) === JSON.stringify(blank)) sessionStorage.removeItem(key);
      else writeOrderDraft(sessionStorage, key, { order: next, linkedCustomerId, sent: tied });
    } catch { warning = NOT_KEPT; }
    setDraft({ order: next, sent: tied, notice: warning });
  }
  function change(patch: Partial<OrderDraft>) { keep({ ...order, ...patch }); }

  const customer = customers.find((c) => c.id === customerId);
  const shipTos = customer?.shipTos ?? [];
  // A wholesale line must be priced on the customer's channel (#490), so the
  // picker offers only those SKUs once a customer is chosen.
  const channel = skuPickerChannel(kind, customer);
  const priced = useCommandQuery<SkuRow[]>("list_skus", { saleChannelId: channel }, channel !== undefined);
  const skuOptions = channel === undefined ? skus : toSkuOptions(priced.data ?? [], fractional);
  // A cold channel read is not an empty list; retain inputs but block submission until it resolves.
  const skuOptionsReady = channel === undefined || priced.data !== undefined;
  const availableSkuIds = skuOptions.map(sku => sku.id);
  // Only a customer's channel has prices, so a transfer's lines get none. A SKU this order cannot take shows
  // neither price nor stock (`detail` below): its line already says it is unavailable.
  const prices = new Map(channel === undefined ? [] : priced.data?.map(sku => [sku.id, sku.unit_price_cents]));
  const skuFeedback = channel === undefined ? undefined : <QueryFeedback timeZone={timeZone} showCheckedAt={false}
    error={priced.error} loading={!priced.data ? "Loading customer-priced SKUs" : undefined}
    paused={priced.isPaused} fetching={priced.isFetching} updatedAt={priced.dataUpdatedAt}
    retry={() => void priced.refetch()} />;
  const orderLines = lines.map(line => {
    const sku = skuOptions.find(sku => sku.id === line.skuId) ?? skus.find(sku => sku.id === line.skuId);
    return { ...line, whole: sku?.whole, name: sku?.label ?? (line.skuId ? "Selected SKU" : ""),
      detail: availableSkuIds.includes(line.skuId) ? orderLineDetail(line.skuId, prices.get(line.skuId), atp) : undefined,
      skuError: skuOptionsReady && isUnavailableSku(line.skuId, availableSkuIds) ? "This SKU is unavailable for this order. Choose an available SKU or remove this line." : undefined };
  });
  const readiness = orderFormReadiness({
    kind, customerId, shipToId, fromLocationId, toLocationId, lines: orderLines, availableSkuIds, fractional, canCreateCustomer,
    catalog: { customers: customers.length, locations: locations.length, skus: skus.length },
  });
  const blocked = !skuOptionsReady || !readiness.submittable;
  const restored = notice === RESTORED || notice === UNANSWERED;

  function startOver() {
    sessionStorage.removeItem(key);
    setDraft({ order: blank, notice: null });
  }

  const build = () => ({
    kind,
    customerId: kind === "wholesale" ? customerId : undefined,
    shipToId: kind === "wholesale" ? shipToId : undefined,
    fromLocationId,
    toLocationId: kind === "taproom_transfer" ? toLocationId : undefined,
    requestedShipDate: requestedShipDate || undefined,
    // A transfer has no customer, so no customer PO.
    poNumber: kind === "wholesale" && poNumber || undefined,
    note: note.trim() || undefined,
    pickup: kind === "wholesale" && pickup,
    lines: lines
      .filter(line => !isBlankLine(line))
      .map((l) => ({ skuId: l.skuId, qty: Number(l.qty) })),
  });
  const action = useCommandAction();
  // What Save and submit has not submitted: the saved order's id, or "" until it is saved.
  const [unsubmitted, setUnsubmitted] = useState<string | null>(null);

  /** Marks the order as sent before sending it, so a reload mid-send knows. A refused save was not
   *  sent, so its mark comes off again. */
  async function save(andSubmit = false) {
    if (blocked) return;
    const input = build();
    let orderId = "";
    setUnsubmitted(andSubmit ? "" : null);
    keep(order, JSON.stringify(input));
    await action.run("create_order", input, data => {
      orderId = (data as { order_id: string }).order_id;
      // An order started since this one was sent stays kept.
      if (readKept()?.sent === JSON.stringify(input)) sessionStorage.removeItem(key);
      // The order is saved, so the form must not offer to save it again, nor keep a copy if it is changed.
      setDraft({ order: blank, notice: null });
      if (!andSubmit) router.push(`/orders/${orderId}`);
    }, { refresh: !andSubmit });
    try {
      const kept = readKept();
      if (kept?.sent !== undefined && !unanswered(kept.sent)) writeOrderDraft(sessionStorage, key, { ...kept, sent: undefined });
    } catch { setDraft(current => ({ ...current, notice: NOT_KEPT })); }
    if (!andSubmit || !orderId) return;
    setUnsubmitted(orderId);
    await action.run("submit_order", { orderId }, () => router.push(`/orders/${orderId}/confirm`), { target: orderId });
  }

  function updateLine(index: number, patch: Partial<OrderDraft["lines"][number]>) {
    change({ lines: lines.map((l, i) => (i === index ? { ...l, ...patch } : l)) });
  }
  function addLine() {
    change({ lines: [...lines, { skuId: "", qty: "" }] });
  }
  function removeLine(index: number) {
    change({ lines: lines.filter((_, i) => i !== index) });
  }

  return (
    <form onSubmit={event => {
      event.preventDefault();
      event.stopPropagation();
      // save() refuses a blocked order too: a disabled button alone does not stop the keyboard.
      return save();
    }} className="contents" aria-describedby={readiness.hint ? "order-form-hint" : undefined}>
      <NewOrderView feedback={<>
        {feedback}
        {notice && <DraftNotice onStartOver={restored ? startOver : undefined}>{notice}</DraftNotice>}
      </>} skuFeedback={skuFeedback} skuOptionsReady={skuOptionsReady}
        skuEmptyMessage={channel && skus.length && priced.data?.length === 0 ? <>
          No SKUs have a {customer!.sale_channels.name} price yet. <Link className="underline" href={`/pricing?channel=${channel}`}>Price groups</Link>
        </> : undefined} model={{
        kind, customer: customerId, shipTo: shipToId, source: fromLocationId, destination: toLocationId,
        customers: customers.map(customer => ({ id: customer.id, label: customer.name })),
        shipTos, shipTosHref: customer ? sheetHref("/customers", "", CUSTOMER_SHEET_PARAM, customer.id) : undefined,
        sources: locations.map(location => ({ id: location.id, label: location.name })), skus: skuOptions,
        requestedShip: requestedShipDate, today: breweryDate(timeZone), po: poNumber, note, pickup, backHref: "/orders", customersHref: canCreateCustomer ? "/customers" : undefined, catalogHref: "/catalog",
        itemsEstimate: itemsEstimate(orderLines.map(line => ({ ...line, unitPriceCents: prices.get(line.skuId) }))),
        lines: orderLines,
      }} controls={{
        kind: kind => change({ kind }),
        customer: customerId => change({ customerId, shipToId: defaultShipToId(customers.find(customer => customer.id === customerId)?.shipTos ?? []) }),
        shipTo: shipToId => change({ shipToId }), source: fromLocationId => change({ fromLocationId }), destination: toLocationId => change({ toLocationId }),
        requestedShip: requestedShipDate => change({ requestedShipDate }), po: poNumber => change({ poNumber }), note: note => change({ note }), pickup: pickup => change({ pickup }),
        lineSku: (index, skuId) => updateLine(index, { skuId }), lineQty: (index, qty) => updateLine(index, { qty }),
        addLine, removeLine, saveAndSubmit: () => save(true),
      }} messages={<>
        {readiness.hint && <p id="order-form-hint" className="text-sm text-muted-foreground">
          {readiness.hint} {readiness.goTo.map(part => typeof part === "string" ? part : <Link key={part.href} href={part.href} className="underline">{part.label}</Link>)}
        </p>}
        {action.busy && unsubmitted && <p role="status" className="text-sm text-muted-foreground">The order is saved. Submitting it…</p>}
        <CommandFormMessage error={action.error && failureText(action.error, action.failure?.kind === "unknown", unsubmitted)} />
        {action.error && unsubmitted && <Link className="text-sm underline" href={`/orders/${unsubmitted}`}>Open the order</Link>}
      </>} submitting={action.busy} disabled={blocked} reason={readiness.reason} />
    </form>
  );
}
