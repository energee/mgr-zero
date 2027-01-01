// app/(app)/purchase-orders/new-po-form.tsx — the live New PO and Edit PO
// pages: holds the draft, withholds Save draft with the reason newPoReason
// names, and submits create_purchase_order, or update_purchase_order when
// `draft` names a saved draft (#1584). Save and mark sent then runs send_purchase_order
// (sent from a mail client, the draft page's default) and opens the PO; if
// that second step fails, the error says the draft is saved and links it.
// Once a vendor is chosen, its materials lead the picker (vendorMaterialsFirst).
// A line whose vendor and material have one contract in force
// (onlyActiveContract) starts at that contract's cost and draws it down; with
// several, the cost stays blank and no contract is sent (#1507); a beer's label
// with no contract starts at the label's typed price (prefillCost). A cost typed
// before the material is picked stays (costOnMaterialPick). Edit PO passes the
// brewery's `labelPrices`, so the form notes label lines priced against the
// quantity break (labelBreakNote).
// Picking a vendor sets Expected to today plus its lead time (expectedFromLeadTime),
// and a note under Expected says so until the date is changed (leadTimeNote).
// `today` is breweryDate(timeZone): a past Expected date warns, and it decides
// which contracts are in force.
// Planning's Order link names a shortage in the address, and New PO opens with it
// filled in (#2519). Entries kept in the tab come first; Start over then fills it in.
// The shortage leaves the address once a purchase order from this form exists or
// may exist (forgetShortage), so a reload or Back does not offer to order it again.
// New PO keeps tab-local entries with price provenance and a sent-input marker.
// Recovery retires that stored copy on success or discard. For edits held only
// in memory, discard and definitive refusal leave the entries editable.
// A known saved draft freezes the fields while Mark sent completes or fails.
"use client";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useRouter, useSearchParams, type ReadonlyURLSearchParams } from "next/navigation";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { DraftNotice } from "@/components/mgr/draft-notice";
import { useCommandContext } from "@/lib/brewery-provider";
import { poDraftKey, readPoDraft, type KeptPoDraft, type PoDraft } from "@/lib/mgr/po-draft";
import { readRecoveries, RECOVERY_CHANGED, recoveryOutcome } from "@/lib/commands/recovery";
import { E } from "@/components/mgr/e";
import { NewPoView } from "@/components/mgr/views/new-po";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { costOnMaterialPick, expectedFromLeadTime, labelBreakNote, leadTimeNote, newPoReason, onlyActiveContract, prefillCost, vendorMaterialsFirst, type LabelPrices, type PoContract } from "@/lib/mgr/new-po-view";
import { PRICE_DECIMALS, toCents } from "@/lib/mgr/money";

type Vendor = { id: string; name: string; lead_time_days: number | null };
/** `label`: a beer's label item (list_materials). */
export type PoMaterial = { id: string; name: string; purchase_uom: string; purchase_uom_factor: number; lot_tracked: boolean; default_vendor_id: string | null; purchase_unit_cost_cents: number | null; label: boolean };
type PoFormLine = PoDraft["lines"][number];
const EMPTY: PoFormLine = { materialId: "", qty: "", cost: "", lot: "" };
const noSubscribe = () => () => {};
const RESTORED = "Restored the purchase order you had not saved.";
const NOT_CLEARED = "The kept purchase order could not be cleared. Try Start over again.";
const UNANSWERED = "This purchase order was sent, but no answer came back, so it may be saved already. Use Unresolved requests to retry the saved request, or check Purchase orders before discarding it.";

/** A failed write of the sent marker can leave an older, editable copy behind. */
function clearSavedCopy(key: string) {
  try { sessionStorage.removeItem(key); return null; }
  catch { return "The purchase order is saved, but its kept copy could not be cleared. Open the saved draft rather than saving again."; }
}

/** A saved draft Edit PO opens on; `title` is its heading. */
type PoFormDraft = { id: string; title: string; vendorId: string; expectedOn: string; lines: PoFormLine[] };

/** What New PO shows before anything is typed: the shortage in the address with the vendor's lead time and price, or an
 *  empty form. A vendor or material no longer offered is left blank. */
function untouchedEntries(address: ReadonlyURLSearchParams, vendors: Vendor[], materials: PoMaterial[], contracts: PoContract[], today: string): PoDraft {
  const vendor = vendors.find(vendor => vendor.id === address.get("vendor"));
  const material = materials.find(material => material.id === address.get("material"));
  const vendorId = vendor?.id ?? "";
  const materialId = material?.id ?? "";
  return {
    vendorId, expectedOn: expectedFromLeadTime(today, vendor?.lead_time_days ?? null),
    lines: [{ ...EMPTY, materialId, qty: address.get("qty") ?? "", cost: prefillCost(onlyActiveContract(contracts, vendorId, materialId, today)?.unit_cost_cents, material) }],
  };
}

/** Takes the shortage out of the address, which useSearchParams follows, so New PO no longer starts with it.
 *  Call it before the router leaves the page: the entry Back returns to is the current one. A person who already
 *  left keeps the address of the page they went to. */
function forgetShortage(address: ReadonlyURLSearchParams) {
  if (address.has("material") && location.pathname === "/purchase-orders/new") window.history.replaceState(null, "", "/purchase-orders/new");
}

export function NewPoForm({ vendors, contracts, materials, today, draft, labelPrices }: { vendors: Vendor[]; contracts: PoContract[]; materials: PoMaterial[]; today: string; draft?: PoFormDraft; labelPrices?: LabelPrices }) {
  const router = useRouter();
  const address = useSearchParams();
  const context = useCommandContext();
  const key = poDraftKey(context);
  const form = useRef<HTMLFormElement>(null);
  const [edited, setEdited] = useState<(PoDraft & { pendingId?: string }) | null>(null);
  // Read after hydration, as remembered-choice does. Once editing, the form's
  // state owns the entries; it need not read or parse storage on each keystroke.
  const saved = useSyncExternalStore(noSubscribe, () => {
    if (draft || edited) return null;
    try { return sessionStorage.getItem(key); }
    catch { return ""; } // Invalid saved text produces the restore warning below.
  }, () => null);
  const untouched = useMemo<KeptPoDraft>(() => draft ? { vendorId: draft.vendorId, expectedOn: draft.expectedOn, lines: draft.lines }
    : untouchedEntries(address, vendors, materials, contracts, today), [draft, address, vendors, materials, contracts, today]);
  const opening = useMemo(() => {
    try {
      const kept = draft ? null : readPoDraft(saved, vendors, materials, contracts, today);
      if (kept?.sent !== undefined && !readRecoveries(sessionStorage, context).some(request => request.name === "create_purchase_order" && JSON.stringify(request.input) === kept.sent)) {
        sessionStorage.removeItem(key);
        return { entries: untouched, notice: null };
      }
      return { entries: kept ?? untouched, notice: kept?.sent !== undefined ? UNANSWERED : kept ? RESTORED : null };
    } catch {
      return { entries: untouched, notice: "The purchase order you had not saved could not be restored. Enter it again." };
    }
  }, [saved, draft, untouched, vendors, materials, contracts, today, key, context]);
  const entries = edited ?? opening.entries;
  const { vendorId, expectedOn, lines } = entries;
  // These entries went out and have no answer, so the order may exist. A save still running does not count.
  const unanswered = edited ? edited.pendingId !== undefined : opening.entries.sent !== undefined;
  const [storageNotice, setNotice] = useState<string | null>(null);
  const notice = unanswered ? UNANSWERED : storageNotice ?? (edited ? null : opening.notice);
  const canStartOver = notice === RESTORED || notice === NOT_CLEARED;
  /** Shows `next` and stores New PO's copy in the tab. A save marks that copy with the request it is about to send,
   *  so a reload before the answer finds it. False when no copy was stored; Edit PO never stores one. */
  function keep(next: PoDraft, sending?: string): boolean {
    let stored = false;
    const kept: KeptPoDraft = {
      ...next,
      lines: next.lines.map(line => ({ ...line, prefilledCost: startCost(line.materialId, next.vendorId) })),
    };
    if (!draft) {
      try {
        const blank = !next.vendorId && !next.expectedOn && next.lines.every(line => !line.materialId && !line.qty && !line.cost && !line.lot);
        if (blank && sending === undefined) sessionStorage.removeItem(key);
        else sessionStorage.setItem(key, JSON.stringify({ ...kept, sent: sending }));
        stored = true;
        setNotice(notice === RESTORED && sending === undefined ? RESTORED : null);
      }
      catch { setNotice("This purchase order could not be kept in this tab. It is lost if you leave before saving."); }
    }
    setEdited(kept);
    return stored;
  }
  function change(next: PoDraft) {
    if (saving || unsentId || unanswered) return;
    keep(next);
  }
  function startOver() {
    try {
      sessionStorage.removeItem(key);
      setEdited(untouched);
      setNotice(null);
    } catch { setNotice(NOT_CLEARED); }
  }
  // The order this form saved: no second save. When Mark sent fails, the form stays open on it.
  const [unsentId, setUnsentId] = useState<string | null>(null);
  // Leaving after a save drops the pages the router keeps for Back, so Planning does not offer an ordered shortage again.
  // Refreshing sooner makes the router load the next page twice before it shows.
  useEffect(() => unsentId ? () => router.refresh() : undefined, [unsentId, router]);
  const reason = unsentId ? "The draft is saved. Open it to mark it sent." : unanswered ? "Resolve the unanswered purchase-order request before starting another save." : newPoReason({ vendor: vendorId, lines });
  const action = useCommandAction();
  // A successful save stays off until navigation replaces the form.
  const saving = action.busy || action.succeeded !== null;
  useEffect(() => { if (unanswered) forgetShortage(address); }, [address, unanswered]);
  const { setError } = action;
  // A reopened form can be waiting for an earlier save from a now-unmounted form.
  useEffect(() => {
    if (!edited?.pendingId) return;
    const { pendingId, ...fields } = edited;
    function resolved(event: Event) {
      const outcome = recoveryOutcome(event, context, pendingId);
      if (!outcome) return;
      setError(typeof outcome === "object" ? outcome.refusal : null);
      if (outcome === "saved") {
        setNotice(draft ? null : clearSavedCopy(key));
        setEdited(null);
      } else {
        setEdited(fields);
      }
    }
    window.addEventListener(RECOVERY_CHANGED, resolved);
    return () => window.removeEventListener(RECOVERY_CHANGED, resolved);
  }, [edited, context, draft, key, setError]);
  const storedUnanswered = !edited && unanswered;
  useEffect(() => storedUnanswered ? () => setError(null) : undefined, [storedUnanswered, setError]);
  const set = (index: number, patch: Partial<PoFormLine>) => change({ ...entries, lines: lines.map((line, i) => i === index ? { ...line, ...patch } : line) });
  const contractFor = (materialId: string, vendor = vendorId) => onlyActiveContract(contracts, vendor, materialId, today);
  const materialById = new Map(materials.map(material => [material.id, material]));
  const startCost = (materialId: string, vendor = vendorId) => prefillCost(contractFor(materialId, vendor)?.unit_cost_cents, materialById.get(materialId));
  // The material Planning's Order link named. Over restored entries, the notice says that Start over fills it in.
  const shortage = materialById.get(untouched.lines[0].materialId);
  const lineContracts = lines.map(line => line.contractId === undefined ? contractFor(line.materialId)
    : contracts.find(contract => contract.id === line.contractId) ?? null);
  const contractQuantities = new Map<string, number>();
  lines.forEach((line, index) => {
    const contract = lineContracts[index];
    const qty = Number(line.qty);
    if (contract && Number.isFinite(qty) && qty > 0) contractQuantities.set(contract.id, (contractQuantities.get(contract.id) ?? 0) + qty);
  });
  const input = () => ({
    ...(draft && { poId: draft.id }), vendorId, expectedOn: expectedOn || undefined,
    lines: lines.map(line => ({
      materialId: line.materialId, qtyOrdered: Number(line.qty),
      unitCostCents: toCents(line.cost, PRICE_DECIMALS),
      contractId: (line.contractId === undefined ? contractFor(line.materialId)?.id : line.contractId) ?? undefined,
      expectedLotCode: line.lot.trim() || undefined,
    })),
  });
  function pickVendor(id: string) {
    if (id === vendorId) return;
    change({
      vendorId: id,
      lines: lines.map(line => {
        const cost = costOnMaterialPick(line.cost, startCost(line.materialId), startCost(line.materialId, id));
        return cost === line.cost && line.contractId === undefined ? line : { ...line, cost, contractId: undefined };
      }),
      expectedOn: expectedFromLeadTime(today, vendors.find(vendor => vendor.id === id)?.lead_time_days ?? null),
    });
  }
  const save = draft ? "update_purchase_order" : "create_purchase_order";
  async function savePo(andSend = false) {
    if (saving || reason) return;
    const page = location.pathname;
    // False once the person has gone elsewhere, also while that page is still loading.
    const stillHere = () => form.current !== null && location.pathname === page;
    const payload = input();
    const sent = JSON.stringify(payload);
    const stored = keep(entries, sent);
    let poId = "";
    let pendingId: string | undefined;
    const succeeded = await action.run(save, payload, data => {
      // The create/update command returns the saved purchase order.
      const saved = data as { id: string };
      poId = saved.id;
      setNotice(draft ? null : clearSavedCopy(key));
      setUnsentId(poId);
      forgetShortage(address);
    }, { refresh: false, onSent: id => { pendingId = id; } });
    if (!succeeded) {
      try {
        const unresolved = readRecoveries(sessionStorage, context).find(request =>
          pendingId ? request.requestId === pendingId : request.name === save && JSON.stringify(request.input) === sent);
        if (!unresolved) keep(entries);
        else setEdited(stored ? null : { ...entries, pendingId: unresolved.requestId });
      } catch {
        // A storage failure before onSent means no request went out.
        if (pendingId) setEdited({ ...entries, pendingId });
        else keep(entries);
      }
      return;
    }
    const markedSent = andSend && await action.run("send_purchase_order", { poId, sentVia: "mailto" }, undefined, { refresh: false });
    // The person left during the save: they stay where they are, and that page is read again with this order.
    if (!stillHere()) router.refresh();
    else if (markedSent) router.push(`/purchase-orders/${poId}`);
    else if (!andSend) router.push(draft ? `/purchase-orders/${draft.id}` : "/purchase-orders");
  }
  return <form ref={form} className="flex flex-col gap-3" onSubmit={event => {
    event.preventDefault();
    void savePo();
  }}>
    <NewPoView model={{
      title: draft?.title, vendor: vendorId, vendors, materials: vendorMaterialsFirst(materials, vendorId), expected: expectedOn, today,
      expectedNote: leadTimeNote(today, expectedOn, vendors.find(vendor => vendor.id === vendorId)),
      lines: lines.map((line, index) => {
        const contract = lineContracts[index];
        const unit = materialById.get(line.materialId)?.purchase_uom ?? "purchase units";
        const name = contract?.contract_no ? `contract ${contract.contract_no}` : "the contract";
        const available = Math.max(contract?.qty_available ?? 0, 0);
        const excess = contract ? Math.round(((contractQuantities.get(contract.id) ?? 0) - available) * 1e4) / 1e4 : 0;
        return {
          key: String(index), materialId: line.materialId, qty: line.qty, cost: line.cost, lot: materialById.get(line.materialId)?.lot_tracked ? line.lot : undefined,
          contractNote: contract ? `${available} ${unit} left on ${name}.` : undefined,
          contractWarning: excess > 0 ? `${excess} ${unit} more than ${name} covers. The vendor may charge a different price for it.` : undefined,
        };
      }),
      breakNote: labelPrices && labelBreakNote(labelPrices, lines.map(line => {
        const material = materialById.get(line.materialId);
        return { qty: Number(line.qty), costCents: toCents(line.cost, PRICE_DECIMALS), label: material?.label, factor: material?.purchase_uom_factor };
      })),
    }} controls={{
      vendor: pickVendor, expected: expectedOn => change({ ...entries, expectedOn }),
      material: (index, materialId) => {
        if (materialId === lines[index].materialId) return;
        set(index, { materialId, lot: "", contractId: undefined, cost: costOnMaterialPick(lines[index].cost, startCost(lines[index].materialId), startCost(materialId)) });
      },
      quantity: (index, qty) => set(index, { qty }), cost: (index, cost) => set(index, { cost }), lot: (index, lot) => set(index, { lot }),
      add: () => change({ ...entries, lines: [...lines, EMPTY] }),
      remove: index => change({ ...entries, lines: lines.filter((_, i) => i !== index) }),
      saveAndSend: () => savePo(true),
    }} submitting={saving} locked={Boolean(unsentId) || unanswered} reason={reason} messages={<>
      {notice && <DraftNotice onStartOver={canStartOver ? startOver : undefined} whileTyping={edited !== null}>{notice}{notice === RESTORED && shortage && ` Start over to fill in the ${shortage.name} shortage instead.`}</DraftNotice>}
      <CommandFormMessage error={unsentId && action.error ? `The draft is saved, but it was not marked sent: ${action.error}` : action.error} />
      {unsentId && E.btn("Open the draft", "g", `/purchase-orders/${unsentId}`)}
    </>} />
  </form>;
}
