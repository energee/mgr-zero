// tests/format-rows-confirmation.test.ts — Save materials and Save contents say
// they saved. Both sit inside the Edit format sheet, which stays open showing
// the same rows, so nothing in the sheet marks a save.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ onSuccess: undefined as undefined | (() => void), toast: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: seen.toast } }));
vi.mock("@/lib/commands/use-command-form", () => ({
  useCommandForm: (_name: string, opts: { onSuccess?: () => void }) => {
    seen.onSuccess = opts.onSuccess;
    return { open: true, setOpen() {}, submitting: false, error: null, fieldErrors: {}, submit() {} };
  },
}));
import { FormatRowsForm } from "@/app/(app)/catalog/formats/[id]/rows-form";

beforeEach(() => { vi.clearAllMocks(); });

it.each([
  ["bom", "Materials saved"],
  ["components", "Contents saved"],
] as const)("the %s form toasts %s once its command succeeds", (kind, message) => {
  const html = renderToStaticMarkup(createElement(FormatRowsForm, { formatId: "f1", kind, initial: [{ id: "a", qty: "2" }], options: [{ id: "a", name: "Carrier" }] }));
  expect(html).toContain("Save format does not save these.");
  expect(seen.toast).not.toHaveBeenCalled();
  seen.onSuccess?.();
  expect(seen.toast).toHaveBeenCalledWith(message);
});
