// tests/material-edit-confirmation.test.ts — Save material on an edit says it saved.
// The Materials row shows the name, type, on hand, lot tracking and status, so a
// changed price, vendor or pack left the list identical. An added material shows as a new row.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ onSuccess: undefined as undefined | (() => void), toast: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: seen.toast } }));
vi.mock("@/components/mgr/similar-names", () => ({ useSimilarNames: () => ({}) }));
vi.mock("@/components/mgr/query-provider", () => ({ useCommandQuery: () => ({ data: undefined }) }));
vi.mock("@/lib/commands/use-command-form", () => ({
  useCommandForm: (_name: string, opts: { onSuccess?: () => void }) => {
    seen.onSuccess = opts.onSuccess;
    return { open: false, setOpen() {}, submitting: false, error: null, fieldErrors: {}, submit() {} };
  },
}));
import { MaterialForm, type Material } from "@/app/(app)/materials/material-form";

const material: Material = {
  id: "m1", name: "Can carrier", category: "packaging", base_uom: "each", purchase_uom: "each", purchase_uom_factor: 1,
  lot_tracked: false, default_vendor_id: null, reorder_point: null, active: true,
  extract_potential: null, alpha_acid: null, pack_name: null, purchase_unit_cost_cents: null,
};

beforeEach(() => { vi.clearAllMocks(); });

it("toasts Material saved once an edit succeeds", () => {
  renderToStaticMarkup(createElement(MaterialForm, { material, vendors: [] }));
  seen.onSuccess?.();
  expect(seen.toast).toHaveBeenCalledWith("Material saved");
});

it("stays quiet after Add material, which shows as a new row", () => {
  renderToStaticMarkup(createElement(MaterialForm, { vendors: [] }));
  seen.onSuccess?.();
  expect(seen.toast).not.toHaveBeenCalled();
});
