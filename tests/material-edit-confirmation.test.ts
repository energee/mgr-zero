// tests/material-edit-confirmation.test.ts — Save material says it saved. The
// Materials row shows the name, type, on hand, lot tracking and status, so a
// changed price or default vendor left the list identical.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ onSuccess: undefined as undefined | (() => void), build: undefined as undefined | (() => Record<string, unknown>), toast: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: seen.toast } }));
vi.mock("@/components/mgr/similar-names", () => ({ useSimilarNames: () => ({}) }));
vi.mock("@/components/mgr/query-provider", () => ({ useCommandQuery: () => ({ data: undefined }) }));
vi.mock("@/lib/commands/use-command-form", () => ({
  useCommandForm: (_name: string, opts: { onSuccess?: () => void; build: () => Record<string, unknown> }) => {
    seen.onSuccess = opts.onSuccess;
    seen.build = opts.build;
    return { open: false, setOpen() {}, submitting: false, error: null, fieldErrors: {}, submit() {} };
  },
}));
import { MaterialForm, type Material } from "@/app/(app)/materials/material-form";

const material: Material = {
  id: "m1", name: "Can carrier", category: "packaging", base_uom: "each", purchase_uom: "each", purchase_uom_factor: 1,
  lot_tracked: false, default_vendor_id: null, reorder_point: null, active: true,
  extract_potential: null, alpha_acid: null, pack_name: null, purchase_unit_cost_cents: null, label: false,
};

beforeEach(() => { vi.clearAllMocks(); });

it.each([
  ["an edit", material],
  ["an add", undefined],
])("toasts Material saved once %s succeeds", (_case, given) => {
  renderToStaticMarkup(createElement(MaterialForm, { material: given, vendors: [] }));
  expect(seen.toast).not.toHaveBeenCalled();
  seen.onSuccess?.();
  expect(seen.toast).toHaveBeenCalledWith("Material saved");
});

// A label priced per thousand costs 8.25 cents: the price field shows 0.0825 and saves it back unrounded.
it("keeps a saved price under a cent when the material is saved again", () => {
  renderToStaticMarkup(createElement(MaterialForm, { material: { ...material, purchase_unit_cost_cents: 8.25 }, vendors: [] }));
  expect(seen.build?.()).toMatchObject({ purchaseUnitCostCents: 8.25 });
});
