// tests/cellar-addition-confirmation.test.ts — a recorded Cellar addition says
// so: the form closes on success and the Cellar map shows nothing about an
// addition, so the toast is the only sign it was saved.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ name: "", onSuccess: undefined as undefined | ((data: unknown) => void), toast: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: seen.toast } }));
vi.mock("@/lib/commands/use-command-form", () => ({
  useCommandForm: (name: string, opts: { onSuccess?: (data: unknown) => void }) => {
    seen.name = name; seen.onSuccess = opts.onSuccess;
    return { open: false, setOpen() {}, submitting: false, error: null, submit() {} };
  },
}));
import { CellarAdditionForm } from "@/app/(app)/cellar/cellar-addition-form";
import { cellarAdditionCitra, cellarTransferPils } from "./fixtures/production";

it("toasts Addition recorded once record_batch_addition succeeds", () => {
  renderToStaticMarkup(createElement(CellarAdditionForm, { occupancies: cellarTransferPils.occupancies, materials: cellarAdditionCitra.materials, lotsByMaterial: cellarAdditionCitra.lotsByMaterial, today: "2026-09-08", disabled: false }));
  expect(seen.name).toBe("record_batch_addition");
  expect(seen.toast).not.toHaveBeenCalled();
  seen.onSuccess?.({});
  expect(seen.toast).toHaveBeenCalledWith("Addition recorded");
});
