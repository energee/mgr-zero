// tests/new-customer-confirmation.test.ts — Create customer on New customer says the customer
// was created and offers to open it. A searched Customers list does not show a new
// customer whose name misses the search, and ship-tos are added on the customer itself.
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ onSuccess: undefined as undefined | ((data: unknown) => void), toast: vi.fn(), push: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: seen.toast } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: seen.push }) }));
vi.mock("@/components/mgr/similar-names", () => ({ useSimilarNames: () => ({}) }));
vi.mock("@/lib/commands/use-command-form", () => ({
  useCommandForm: (_name: string, opts: { onSuccess?: (data: unknown) => void }) => {
    seen.onSuccess = opts.onSuccess;
    return { open: false, setOpen() {}, submitting: false, error: null, fieldErrors: {}, submit() {} };
  },
}));
// The sheet's body renders in a portal, which a static render leaves out.
vi.mock("@/components/mgr/command-form", async original => ({
  ...await original<typeof import("@/components/mgr/command-form")>(),
  CommandForm: ({ children }: { children: ReactNode }) => children,
}));
import { CustomerForm } from "@/app/(app)/customers/customer-form";

afterEach(() => vi.unstubAllGlobals());

it("toasts Customer created with a way to open it, keeping the search in the address at the click", () => {
  renderToStaticMarkup(createElement(CustomerForm, { channels: [{ id: "ch1", name: "Wholesale" }] }));
  seen.onSuccess?.({ id: "c1" });
  expect(seen.toast).toHaveBeenCalledWith("Customer created", { action: { label: "Open customer", onClick: expect.any(Function) } });
  vi.stubGlobal("location", { search: "?q=bottle" });
  seen.toast.mock.calls[0][1].action.onClick();
  expect(seen.push).toHaveBeenCalledWith("/customers?q=bottle&customer=c1", { scroll: false });
});

it("labels its button Create customer and its first field Customer name", () => {
  const html = renderToStaticMarkup(createElement(CustomerForm, { channels: [{ id: "ch1", name: "Wholesale" }] }));
  expect(html).toContain(">Create customer</button>");
  expect(html).toContain("Customer name");
});
