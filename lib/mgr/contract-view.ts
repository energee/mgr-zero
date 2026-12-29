// lib/mgr/contract-view.ts — view-model for Contract (inventory sheet).
import { poLineErrors } from "@/lib/mgr/new-po-view";
import { numberNotationError } from "@/lib/mgr/quantity-input";
import { submitReason } from "@/lib/mgr/submit-reason";
import type { PackName } from "./enums";
import { unitWord } from "./pack-qty";

export type ContractViewModel = {
  vendorId: string;
  vendorOptions: { id: string; label: string }[];
  materialId: string;
  purchaseUom?: string | null;
  materialOptions: { id: string; label: string }[];
  quantity: string;
  received: string;
  onOrder: string;
  available: string;
  starts: string;
  ends: string;
  unitCost: string;
  contractNo: string;
};

export function contractMaterialOptions(
  contract: { material_id: string; material_name: string | null } | undefined,
  active: readonly { id: string; name: string }[],
): ContractViewModel["materialOptions"] {
  const options = active.map(({ id, name }) => ({ id, label: name }));
  if (contract?.material_name && !active.some(m => m.id === contract.material_id)) {
    options.push({ id: contract.material_id, label: `${contract.material_name} · inactive` });
  }
  return options;
}

/** The chosen material's purchase unit, including a saved inactive material.
 * A different selection must never inherit that saved material's unit. */
export function contractPurchaseUnit(
  materialId: string,
  materials: readonly { id: string; purchase_uom?: string | null; pack_name?: PackName | null }[],
  contract?: { material_id: string; purchase_uom?: string | null; pack_name?: PackName | null },
): string | undefined {
  const material = materials.find(material => material.id === materialId)
    ?? (materialId === contract?.material_id ? contract : undefined);
  return material?.purchase_uom ? unitWord(material.purchase_uom, material.pack_name) : undefined;
}

/** Keep an existing contract's vendor; a new contract can choose the sole available vendor. */
export function initialContractVendor(contract: { vendor_id: string } | undefined, vendors: readonly { id: string }[]): string {
  if (contract) return contract.vendor_id;
  return vendors.length === 1 ? vendors[0]!.id : "";
}

/**
 * The read-only balance fields on the Contract sheet. `contract_balances`
 * returns received / on order / available in PURCHASE units (like
 * `qty_committed`), so the label is the material's `purchase_uom`, never its
 * base unit (#465). A new contract (undefined) shows blanks.
 */
export function contractBalanceFields(
  contract: { qty_received?: number; qty_on_order?: number; qty_available?: number; purchase_uom?: string | null; pack_name?: PackName | null } | undefined,
): Pick<ContractViewModel, "received" | "onOrder" | "available"> {
  const unit = contract?.purchase_uom ? ` ${unitWord(contract.purchase_uom, contract.pack_name)}` : "";
  return {
    received: contract?.qty_received == null ? "" : `${contract.qty_received}${unit} · read-only`,
    onOrder: contract?.qty_on_order == null ? "" : `${contract.qty_on_order}${unit} · read-only`,
    available: contract?.qty_available == null ? "" : `${contract.qty_available}${unit}`,
  };
}

/** The correction under Ends when both dates are set and the end comes first.
 * ISO yyyy-mm-dd strings compare in date order. Equal dates are a one-day window. */
export function contractDateError(starts: string, ends: string): string | undefined {
  return starts && ends && ends < starts ? "Enter an end date on or after the start date." : undefined;
}

/** Why Save contract remains unavailable: the required links and quantity must
 * exist, an end date cannot precede the start date, numeric fields must obey
 * the PO rules, and typed exponent notation is never converted silently before
 * the command sees it. */
export function contractSubmitReason(fields: Pick<ContractViewModel, "vendorId" | "materialId" | "quantity" | "unitCost" | "starts" | "ends">): string | null {
  const errors = poLineErrors({ qty: fields.quantity, cost: fields.unitCost });
  const missing: string[] = [];
  if (!fields.vendorId) missing.push("a vendor");
  if (!fields.materialId) missing.push("a material");
  if (contractDateError(fields.starts, fields.ends)) missing.push("an end date on or after the start date");
  if (!fields.quantity.trim()) missing.push("a quantity");
  else if (numberNotationError(fields.quantity)) missing.push("a decimal quantity");
  else if (errors.qty) missing.push(Number(fields.quantity) > 0 ? "a quantity from 0.0001 to 9,999,999,999.9999" : "a quantity above zero");
  if (numberNotationError(fields.unitCost)) missing.push("a decimal unit cost");
  else if (errors.cost) missing.push("a unit cost from $0 to $21,474,836.47");
  return submitReason(missing);
}
