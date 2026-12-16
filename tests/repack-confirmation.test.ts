// tests/repack-confirmation.test.ts — a recorded Repack says so: the form
// closes on success and Packaging lists runs, not stock, so the toast is the
// only sign it was saved.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ name: "", onSuccess: undefined as undefined | ((data: unknown) => void), toast: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: seen.toast } }));
vi.mock("@/lib/brewery-provider", () => ({ useBrewery: () => "brewery" }));
vi.mock("@/lib/commands/use-command-form", () => ({
  useCommandForm: (name: string, opts: { onSuccess?: (data: unknown) => void }) => {
    seen.name = name; seen.onSuccess = opts.onSuccess;
    return { open: false, setOpen() {}, submitting: false, error: null, submit() {} };
  },
}));
import { RepackForm } from "@/app/(app)/packaging/repack-form";

it("toasts Repack recorded once record_repack succeeds", () => {
  renderToStaticMarkup(createElement(RepackForm, { locations: [], bins: [], parents: [], formatsHref: null }));
  expect(seen.name).toBe("record_repack");
  expect(seen.toast).not.toHaveBeenCalled();
  seen.onSuccess?.({});
  expect(seen.toast).toHaveBeenCalledWith("Repack recorded");
});
