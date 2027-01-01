"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { DraftNotice } from "@/components/mgr/draft-notice";
import { useKeptChecked } from "@/components/mgr/kept-entries";
import { stopEnterSubmit } from "@/components/mgr/irreversible-submit";
import { ReceivePoView } from "@/components/mgr/views/receive-po";
import { ReceiptView } from "@/components/mgr/views/receipt";
import { CLOSURE_FORM_ID, CORRECTION_INFO, cropYearFromLotCode, isCount, poLineDetail, poLineTitle, poLineTotal, receiveMode, receiveReason, type ReceivePoViewModel } from "@/lib/mgr/receive-po-view";
import { readReceiveDraft, receiveBasis, receiveDraftKey, writeReceiveDraft, type ReceiveEntries } from "@/lib/mgr/receive-draft";
import { receiptBillRequest, receiptHref, type ReceiptViewModel } from "@/lib/mgr/receipt-view";
import { fromPacks } from "@/lib/mgr/pack-qty";
import { useCommandContext } from "@/lib/brewery-provider";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { countDefaultBin } from "@/lib/mgr/cycle-count-view";
import { discardRecovery } from "@/lib/commands/recovery";
import { dollarsInput, optionalMoneyError, priceText, PRICE_DECIMALS, toCents } from "@/lib/mgr/money";
import type { PackName } from "@/lib/mgr/enums";
import type { LabelBrand } from "@/lib/mgr/labels";

export type PoLine = {
  id: string; material_id: string; qty_ordered: number; qty_received: number; qty_open: number; expected_lot_code: string | null;
  qty_counted?: number; recorded_best_by?: string | null;
  unit_cost_cents?: number | null;
  /** `label_for`: the brand whose label this material is, as get_purchase_order reads it now; null for any other material. */
  material: { name: string; purchase_uom: string; purchase_uom_factor: number | null; base_uom: string | null; lot_tracked: boolean; pack_name?: PackName | null; label_for?: LabelBrand | null } | null;
};
type Location = { id: string; name: string };
type Bin = { id: string; location_id: string; name: string };

const RESTORED = "Restored what you had entered. Check it before you receive.";
// Retry saved request can record the count without this form hearing of it, so the first two allow for that.
const CHANGED = "This order changed since you counted, so the page starts over. If you had sent this count, it may be a receipt below.";
const OVER = "This order is no longer waiting for goods, so what you had entered was dropped. If you had sent it, it may be a receipt below.";
const NOT_RESTORED = "What you had entered could not be restored. Enter it again.";
const NOT_KEPT = "What you enter could not be kept in this tab. It is lost if you leave the page before receiving.";

/** `today` is the brewery's day (breweryToday on the server page), the received-on default. */
export function ReceiveForm({ poId, lines, locations, bins, onHand, today, model, correctionReceiptId }: { correctionReceiptId?: string; poId: string; lines: PoLine[]; locations: Location[]; bins: Bin[]; onHand: { material_id: string; location_id: string; bin_id: string; qty: number | string }[]; today: string; model: ReceivePoViewModel }) {
  const router = useRouter();
  const mode = receiveMode(model.state);
  const correcting = mode === "correct";
  const receiving = mode === "receive" || correcting;
  const open = mode === "receive" ? lines.filter(line => line.qty_open > 0) : lines;
  const [reason, setReason] = useState("");
  const [closureReason, setClosureReason] = useState("");
  function startPlace() {
    if (correcting) return { locationId: model.locationId ?? "", binId: model.binId ?? "" };
    // Compare quantities only within one material. Counts may fall back to the first location; receipts may not.
    const stock = Map.groupBy(onHand, row => row.material_id);
    for (const line of open) {
      const rows = stock.get(line.material_id);
      if (rows?.some(row => Number(row.qty) > 0 && locations.some(location => location.id === row.location_id))) {
        return countDefaultBin(rows, locations, bins);
      }
    }
    return locations.length === 1 ? countDefaultBin([], locations, bins) : { locationId: "", binId: "" };
  }
  const [initial] = useState((): ReceiveEntries => ({
    counts: Object.fromEntries(open.map(line => [line.id, String(line.qty_counted ?? line.qty_open)])),
    lots: Object.fromEntries(open.map(line => [line.id, line.expected_lot_code ?? ""])),
    bestBy: Object.fromEntries(open.map(line => [line.id, line.recorded_best_by ?? ""])),
    costs: Object.fromEntries(open.map(line => [line.id, dollarsInput(line.unit_cost_cents)])),
    cropYears: {}, ...startPlace(),
  }));
  const [entries, setEntries] = useState(initial);
  const { counts, lots, bestBy, cropYears, costs, locationId, binId, pickedDay } = entries;
  const cropYear = (id: string) => cropYears[id] ?? cropYearFromLotCode(lots[id]?.trim() ?? "");
  const binsHere = bins.filter(bin => bin.location_id === locationId);
  const receivedOn = pickedDay ?? today;
  const [via, setVia] = useState("mailto");
  const { busy, succeeded, error, setError, run } = useCommandAction();
  // Mark sent stays on this page; only a posted receipt waits for navigation.
  const saving = busy || succeeded === "receive_purchase_order" || succeeded === "correct_purchase_receipt";
  const [notice, setNotice] = useState<string | null>(null);
  const key = receiveDraftKey(useCommandContext(), poId);
  // Only a new receipt is kept: Mark sent has nothing typed, and a correction starts from its saved receipt.
  const kept = mode === "receive";
  const checked = useKeptChecked();
  // Fixed when the page loads: a later refresh of the order must not vouch for counts made before it.
  const [{ basis, places }] = useState(() => ({ basis: receiveBasis(lines, model.history ?? []), places: { locations, bins } }));
  // The server drew this page without the tab's storage, so the kept entries come in after it loads.
  useEffect(() => {
    function restore() {
      try {
        const saved = sessionStorage.getItem(key);
        if (!kept) {
          // Not read first: a record that cannot be read would stay, and be checked again at every visit.
          sessionStorage.removeItem(key);
          if (saved !== null) setNotice(OVER);
          return;
        }
        const draft = readReceiveDraft(saved, basis, places);
        if (draft === "changed") {
          sessionStorage.removeItem(key);
          setNotice(CHANGED);
        } else if (draft) {
          setEntries(draft);
          setNotice(RESTORED);
        }
      } catch { if (kept) setNotice(NOT_RESTORED); /* Otherwise the order takes no count, so there is nothing to enter again. */ }
    }
    // A correction is another form on the same order, so it leaves a kept receipt alone.
    if (!correcting && checked) restore();
  }, [key, basis, places, kept, correcting, checked]);
  function change(patch: Partial<ReceiveEntries>) {
    const next = { ...entries, ...patch };
    setEntries(next);
    if (!kept) return;
    try {
      // Cleared first: a write that fails must not leave older entries to come back.
      sessionStorage.removeItem(key);
      // A form put back to how it opened has nothing to restore.
      if (JSON.stringify(next) !== JSON.stringify(initial)) writeReceiveDraft(sessionStorage, key, basis, next);
      if (notice === NOT_KEPT) setNotice(null);
    } catch { setNotice(NOT_KEPT); }
  }
  function startOver() {
    sessionStorage.removeItem(key);
    setEntries(initial);
    setNotice(null);
    setError(null);
  }
  const counted = open.filter(line => isCount(counts[line.id] ?? ""));
  const view: ReceivePoViewModel = {
    ...model, locationId, binId, locations, bins: binsHere, receivedOn, sentVia: via, correctionReason: reason, closureReason,
    lines: open.map(line => ({
      key: line.id, title: poLineTitle(line), label: Boolean(line.material?.label_for), factor: line.material?.purchase_uom_factor ?? 1,
      detail: correcting ? `originally counted ${line.qty_counted} ${line.material?.purchase_uom ?? "purchase units"}` : poLineDetail(line, mode === "draft"),
      qty: counts[line.id] ?? "", total: poLineTotal(line),
      ordered: line.qty_ordered, received: line.qty_received, due: line.qty_open, unit: line.material?.purchase_uom ?? "purchase units",
      expectedLot: line.expected_lot_code,
      cost: costs[line.id] ?? "",
      lot: line.material?.lot_tracked ? lots[line.id] ?? "" : undefined, bestBy: bestBy[line.id],
      // Only a new receipt asks for a crop year: a correction works out the new lot's year in SQL.
      cropYear: line.material?.lot_tracked && !correcting ? cropYear(line.id) : undefined,
      warning: receiving && counts[line.id] !== "" && Number(counts[line.id]) !== line.qty_open,
    })),
    tape: counted.map(line => {
      const count = Number(counts[line.id]), difference = count - line.qty_open;
      const quantity = line.material?.purchase_uom_factor != null ? fromPacks(count, 0, Number(line.material.purchase_uom_factor)) : count;
      const cost = costs[line.id] ?? "";
      const cents = optionalMoneyError(cost, PRICE_DECIMALS) ? undefined : toCents(cost, PRICE_DECIMALS) ?? line.unit_cost_cents;
      return [`+${quantity} ${line.material?.base_uom ?? line.material?.purchase_uom ?? "purchase units"} ${line.material?.name ?? `Line ${line.id}`} · preview`,
        [line.material?.lot_tracked ? `lot ${lots[line.id]?.trim() || "required"}` : undefined,
          cents == null ? undefined : `${priceText(cents)}/${line.material?.purchase_uom ?? "purchase unit"}`,
          difference === 0 ? "as expected" : `${difference > 0 ? "over" : "short"} ${Math.abs(difference)}`].filter(Boolean).join(" · ")];
    }),
    info: correcting ? CORRECTION_INFO : "Every line starts at the amount due. Change it to what you counted, or clear it to leave the line out. The order stays open until every line is met.",
  };
  // The view draws the closure form's Closure reason box inside this form, so Enter there does nothing either.
  return <><form className="flex flex-col gap-3" onKeyDown={stopEnterSubmit} onSubmit={event => {
    event.preventDefault();
    if (saving) return;
    if (mode === "draft") { void run("send_purchase_order", { poId, sentVia: via }); return; }
    if (!receiving || receiveReason(view)) return;
    const countedLines = counted.map(line => ({
      poLineId: line.id, qtyCounted: Number(counts[line.id]), ...(!correcting ? { qtyDue: line.qty_open } : {}),
      unitCostCents: toCents(costs[line.id] ?? "", PRICE_DECIMALS), lotCode: lots[line.id]?.trim() || undefined, bestBy: bestBy[line.id] || undefined,
      cropYear: !correcting && line.material?.lot_tracked && cropYear(line.id).trim() ? Number(cropYear(line.id)) : undefined,
    }));
    void run(correcting ? "correct_purchase_receipt" : "receive_purchase_order", correcting
      ? { receiptId: correctionReceiptId, reason, locationId, binId, lines: countedLines }
      : { poId, locationId, binId, receivedOn, lines: countedLines }, data => {
      if (kept) sessionStorage.removeItem(key);
      const receiptId = (data as { receipt_id?: string }).receipt_id;
      if (receiptId) router.push(receiptHref(`/purchase-orders/${poId}`, receiptId));
    }, { onFailure: failure => {
      if (!correcting && failure.code === "conflict") {
        const recovery = failure.kind === "unknown"
          ? " The original result is still unknown. Check the order and its receipts. In Unresolved requests, use Retry saved request to recover the original result; if it still conflicts, check the record before choosing Discard saved request and Confirm discard. Discarding does not undo a receipt."
          : "";
        toast.error(`${failure.message}${recovery} Refreshing resets receiving entries to current defaults, including unchanged lines. Re-enter every count and check lots, dates, costs and destination before receiving again.`, { duration: Infinity, closeButton: true });
        router.refresh();
      }
    } });
  }}>
    <ReceivePoView model={view} notice={notice && <DraftNotice onStartOver={notice === RESTORED ? startOver : undefined} whileTyping={notice === NOT_KEPT}>{notice}</DraftNotice>} controls={{
      quantity: (id, value) => change({ counts: { ...counts, [id]: value } }),
      cost: (id, value) => change({ costs: { ...costs, [id]: value } }),
      lot: (id, value) => change({ lots: { ...lots, [id]: value } }),
      bestBy: (id, value) => change({ bestBy: { ...bestBy, [id]: value } }),
      cropYear: (id, value) => change({ cropYears: { ...cropYears, [id]: value } }),
      location: value => change({ locationId: value, binId: bins.find(bin => bin.location_id === value)?.id ?? "" }),
      bin: value => change({ binId: value }), receivedOn: value => change({ pickedDay: value }), sentVia: setVia, reason: setReason,
      closureReason: setClosureReason,
    }} submitting={saving} messages={<CommandFormMessage error={error} />} />
  </form>
  {model.closure && <form id={CLOSURE_FORM_ID} onSubmit={event => {
    event.preventDefault();
    if (saving || !model.closure || !closureReason.trim()) return;
    void run(model.closure === "cancel" ? "cancel_purchase_order" : "close_purchase_order_short", { poId, reason: closureReason });
  }} />}
  </>;
}

/** The shared view owns Bill presentation and confirmation; this adapter only executes the command. */
export function ReceiptBillAdapter({ model }: { model: ReceiptViewModel }) {
  const target = model.bill ? `receipt-bill:${model.bill.receiptId}` : undefined;
  const action = useCommandAction(target);
  const router = useRouter();
  return <ReceiptView model={model} busy={action.busy || Boolean(model.bill?.action && action.pending === undefined)} error={action.error} onPostBill={model.bill?.action ? async () => {
    if (action.busy || action.pending === undefined || !model.bill) return false;
    const request = receiptBillRequest(model.bill, action.pending);
    try {
      if (request.discardRequestId && action.pending) discardRecovery(sessionStorage, action.pending.expectedContext, request.discardRequestId);
    } catch (error) {
      action.setError(error instanceof Error ? error.message : "The previous Bill request is still being sent.");
      return false;
    }
    const posted = await action.run("post_receipt_bill", request.input, undefined, {
      target, requestId: request.requestId, refresh: false,
    });
    // A failed response can still leave a durable unknown outcome. Read its canonical status.
    router.refresh();
    return posted;
  } : undefined} />;
}
