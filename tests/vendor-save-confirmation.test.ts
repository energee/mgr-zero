// tests/vendor-save-confirmation.test.ts — Save vendor and Save contract say they
// saved. The Vendors list row shows a vendor's name, status, lead times and
// contract count, and a contract row shows its vendor, material or number and
// quantities, so a changed email, phone, terms, unit cost or date left the list
// identical.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ onSuccess: undefined as undefined | (() => void), toast: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: seen.toast } }));
vi.mock("@/components/mgr/similar-names", () => ({ useSimilarNames: () => ({}) }));
vi.mock("@/lib/commands/use-command-form", () => ({
  useCommandForm: (_name: string, opts: { onSuccess?: () => void }) => {
    seen.onSuccess = opts.onSuccess;
    return { open: false, setOpen() {}, submitting: false, error: null, fieldErrors: {}, submit() {} };
  },
  useCommandAction: () => ({ busy: false, error: null, run() {} }),
}));
import { ContractForm } from "@/app/(app)/vendors/contract-form";
import { VendorForm } from "@/app/(app)/vendors/vendor-form";

beforeEach(() => { vi.clearAllMocks(); });

it("toasts Vendor saved once upsert_vendor succeeds", () => {
  renderToStaticMarkup(createElement(VendorForm, { vendor: { id: "v1", name: "Malt Co", email: null, phone: null, payment_terms: "net30", lead_time_days: 7, active: true } }));
  expect(seen.toast).not.toHaveBeenCalled();
  seen.onSuccess?.();
  expect(seen.toast).toHaveBeenCalledWith("Vendor saved");
});

it("toasts Contract saved once upsert_material_contract succeeds", () => {
  const contract = { id: "c1", vendor_id: "v1", material_id: "m1", material_name: "Pale Malt", purchase_uom: "lb", contract_no: null, unit_cost_cents: 85, starts_on: null, ends_on: null, qty_committed: 2000 };
  renderToStaticMarkup(createElement(ContractForm, { contract, vendors: [{ id: "v1", name: "Malt Co" }], materials: [{ id: "m1", name: "Pale Malt" }] }));
  expect(seen.toast).not.toHaveBeenCalled();
  seen.onSuccess?.();
  expect(seen.toast).toHaveBeenCalledWith("Contract saved");
});
