// tests/keg-pool-save-confirmation.test.ts — Save keg pool says it saved. The
// Keg fleet row shows the name, kind, on hand and deposit, so a changed vendor
// or per-fill cost left the page identical.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ onSuccess: undefined as undefined | (() => void), toast: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: seen.toast } }));
vi.mock("@/lib/commands/use-command-form", () => ({
  useCommandForm: (_name: string, opts: { onSuccess?: () => void }) => {
    seen.onSuccess = opts.onSuccess;
    return { open: false, setOpen() {}, submitting: false, error: null, fieldErrors: {}, submit() {} };
  },
}));
import { PoolForm } from "@/app/(app)/kegs/pool-form";

it("toasts Keg pool saved once the command succeeds", () => {
  const pool = { id: "p1", name: "Sixtels", kind: "pay_per_fill" as const, per_fill_cents: 900, deposit_cents: 3000, active: true, vendor_id: "v1" };
  renderToStaticMarkup(createElement(PoolForm, { pool, vendors: [{ id: "v1", name: "Keg Rental Co" }] }));
  expect(seen.toast).not.toHaveBeenCalled();
  seen.onSuccess?.();
  expect(seen.toast).toHaveBeenCalledWith("Keg pool saved");
});
