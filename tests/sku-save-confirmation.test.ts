// tests/sku-save-confirmation.test.ts — Save SKU says it saved. The sheet closes
// onto a Sells as row that shows the format and price, so a changed UPC, share
// or stock setting left the brand page identical.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { skuHazyHalf } from "./fixtures/catalog";

const seen = vi.hoisted(() => ({ onSuccess: undefined as undefined | (() => void), toast: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: seen.toast } }));
vi.mock("@/lib/commands/use-command-form", () => ({
  useCommandForm: (_name: string, opts: { onSuccess?: () => void }) => {
    seen.onSuccess = opts.onSuccess;
    return { open: false, setOpen() {}, submitting: false, error: null, fieldErrors: {}, submit() {} };
  },
}));
import { SkuEditForm } from "@/app/(app)/catalog/sku-form";

it("toasts SKU saved once update_sku succeeds", () => {
  const sku = { ...skuHazyHalf.sku!, batch_share: 0.375, portal_from_stock: true };
  renderToStaticMarkup(createElement(SkuEditForm, { sku, formatName: "½ bbl keg", packageType: "keg" }));
  expect(seen.toast).not.toHaveBeenCalled();
  seen.onSuccess?.();
  expect(seen.toast).toHaveBeenCalledWith("SKU saved");
});
