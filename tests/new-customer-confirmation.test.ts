// tests/new-customer-confirmation.test.ts — Create on New customer says the customer
// was created and offers to open it. A searched Customers list does not show a new
// customer whose name misses the search, and ship-tos are added on the customer itself.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ onSuccess: undefined as undefined | ((data: unknown) => void), toast: vi.fn(), push: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: seen.toast } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: seen.push }), useSearchParams: () => new URLSearchParams("q=bottle") }));
vi.mock("@/components/mgr/similar-names", () => ({ useSimilarNames: () => ({}) }));
vi.mock("@/lib/commands/use-command-form", () => ({
  useCommandForm: (_name: string, opts: { onSuccess?: (data: unknown) => void }) => {
    seen.onSuccess = opts.onSuccess;
    return { open: false, setOpen() {}, submitting: false, error: null, fieldErrors: {}, submit() {} };
  },
}));
import { CustomerForm } from "@/app/(app)/customers/customer-form";

it("toasts Customer created with a way to open it, keeping the search", () => {
  renderToStaticMarkup(createElement(CustomerForm, { channels: [{ id: "ch1", name: "Wholesale" }] }));
  seen.onSuccess?.({ id: "c1" });
  expect(seen.toast).toHaveBeenCalledWith("Customer created", { action: { label: "Open customer", onClick: expect.any(Function) } });
  seen.toast.mock.calls[0][1].action.onClick();
  expect(seen.push).toHaveBeenCalledWith("/customers?q=bottle&customer=c1");
});
