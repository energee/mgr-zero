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
// Planning's Order link opens New PO with `start` filled in (#2519).
"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { E } from "@/components/mgr/e";
import { NewPoView } from "@/components/mgr/views/new-po";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { costOnMaterialPick, expectedFromLeadTime, labelBreakNote, leadTimeNote, newPoReason, onlyActiveContract, prefillCost, vendorMaterialsFirst, type LabelPrices, type PoContract } from "@/lib/mgr/new-po-view";
import { PRICE_DECIMALS, toCents } from "@/lib/mgr/money";

type Vendor = { id: string; name: string; lead_time_days: number | null };
/** `label`: a beer's label item (list_materials). */
export type PoMaterial = { id: string; name: string; purchase_uom: string; purchase_uom_factor: number; lot_tracked: boolean; default_vendor_id: string | null; purchase_unit_cost_cents: number | null; label: boolean };
type PoFormLine = { materialId: string; qty: string; cost: string; lot: string };
const EMPTY: PoFormLine = { materialId: "", qty: "", cost: "", lot: "" };
/** A saved draft Edit PO opens on; `title` is its heading. */
type PoFormDraft = { id: string; title: string; vendorId: string; expectedOn: string; lines: PoFormLine[] };

/** A new PO's first vendor, material and quantity. A vendor or material no longer offered is left blank. */
type PoFormStart = { vendor?: string; material?: string; qty?: string };

export function NewPoForm({ vendors, contracts, materials, today, draft, start, labelPrices }: { vendors: Vendor[]; contracts: PoContract[]; materials: PoMaterial[]; today: string; draft?: PoFormDraft; start?: PoFormStart; labelPrices?: LabelPrices }) {
  const router = useRouter();
  const startVendor = vendors.find(vendor => vendor.id === start?.vendor);
  const [vendorId, setVendorId] = useState(draft?.vendorId ?? startVendor?.id ?? "");
  const [expectedOn, setExpectedOn] = useState(draft?.expectedOn ?? expectedFromLeadTime(today, startVendor?.lead_time_days ?? null));
  const contractFor = (materialId: string, vendor = vendorId) => onlyActiveContract(contracts, vendor, materialId, today);
  const materialById = new Map(materials.map(material => [material.id, material]));
  const startCost = (materialId: string, vendor = vendorId) => prefillCost(contractFor(materialId, vendor)?.unit_cost_cents, materialById.get(materialId));
  const [lines, setLines] = useState<PoFormLine[]>(() => {
    const materialId = materialById.get(start?.material ?? "")?.id ?? "";
    return draft?.lines ?? [{ ...EMPTY, materialId, qty: start?.qty ?? "", cost: startCost(materialId) }];
  });
  // The draft Save and mark sent saved before marking it sent failed: no second save.
  const [unsentId, setUnsentId] = useState<string | null>(null);
  const reason = unsentId ? "The draft is saved. Open it to mark it sent." : newPoReason({ vendor: vendorId, lines });
  const action = useCommandAction();
  const set = (index: number, patch: Partial<PoFormLine>) => setLines(prev => prev.map((line, i) => i === index ? { ...line, ...patch } : line));
  const input = () => ({
    ...(draft && { poId: draft.id }), vendorId, expectedOn: expectedOn || undefined,
    lines: lines.map(line => ({
      materialId: line.materialId, qtyOrdered: Number(line.qty),
      unitCostCents: toCents(line.cost, PRICE_DECIMALS),
      contractId: contractFor(line.materialId)?.id,
      expectedLotCode: line.lot.trim() || undefined,
    })),
  });
  function pickVendor(id: string) {
    setVendorId(id);
    setLines(prev => prev.map(line => {
      const cost = costOnMaterialPick(line.cost, startCost(line.materialId), startCost(line.materialId, id));
      return cost === line.cost ? line : { ...line, cost };
    }));
    setExpectedOn(expectedFromLeadTime(today, vendors.find(vendor => vendor.id === id)?.lead_time_days ?? null));
  }
  const save = draft ? "update_purchase_order" : "create_purchase_order";
  async function saveAndSend() {
    if (action.busy || reason) return;
    let poId = "";
    if (!await action.run(save, input(), data => { poId = (data as { id: string }).id; }, { refresh: false })) return;
    if (await action.run("send_purchase_order", { poId, sentVia: "mailto" }, undefined, { refresh: false })) router.push(`/purchase-orders/${poId}`);
    else setUnsentId(poId);
  }
  return <form className="flex flex-col gap-3" onSubmit={event => {
    event.preventDefault();
    if (action.busy || reason) return;
    void action.run(save, input(), () => router.push(draft ? `/purchase-orders/${draft.id}` : "/purchase-orders"));
  }}>
    <NewPoView model={{
      title: draft?.title, vendor: vendorId, vendors, materials: vendorMaterialsFirst(materials, vendorId), expected: expectedOn, today,
      expectedNote: leadTimeNote(today, expectedOn, vendors.find(vendor => vendor.id === vendorId)),
      lines: lines.map((line, index) => ({
        key: String(index), materialId: line.materialId, qty: line.qty, cost: line.cost, lot: materialById.get(line.materialId)?.lot_tracked ? line.lot : undefined,
      })),
      breakNote: labelPrices && labelBreakNote(labelPrices, lines.map(line => {
        const material = materialById.get(line.materialId);
        return { qty: Number(line.qty), costCents: toCents(line.cost, PRICE_DECIMALS), label: material?.label, factor: material?.purchase_uom_factor };
      })),
    }} controls={{
      vendor: pickVendor, expected: setExpectedOn,
      material: (index, materialId) => set(index, { materialId, lot: "", cost: costOnMaterialPick(lines[index].cost, startCost(lines[index].materialId), startCost(materialId)) }),
      quantity: (index, qty) => set(index, { qty }), cost: (index, cost) => set(index, { cost }), lot: (index, lot) => set(index, { lot }),
      add: () => setLines(prev => [...prev, EMPTY]),
      remove: index => setLines(prev => prev.filter((_, i) => i !== index)),
      saveAndSend,
    }} submitting={action.busy} reason={reason} messages={<>
      <CommandFormMessage error={unsentId && action.error ? `The draft is saved, but it was not marked sent: ${action.error}` : action.error} />
      {unsentId && E.btn("Open the draft", "g", `/purchase-orders/${unsentId}`)}
    </>} />
  </form>;
}
