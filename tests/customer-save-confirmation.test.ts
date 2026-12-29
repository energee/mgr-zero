// tests/customer-save-confirmation.test.ts — Save customer says it saved. The
// inline form stays open showing what was typed, so without the toast a save
// that does not change the name looks like nothing happened.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ onSave: undefined as undefined | ((values: unknown) => void), toast: vi.fn(), ran: [] as string[], input: undefined as unknown }));
vi.mock("sonner", () => ({ toast: { success: seen.toast } }));
vi.mock("@/components/mgr/similar-names", () => ({ useSimilarNames: () => ({ check() {}, note: null }) }));
vi.mock("@/components/mgr/views/customer", () => ({ CustomerView: (props: { onSave: (values: unknown) => void }) => { seen.onSave = props.onSave; return null; } }));
vi.mock("@/app/(app)/customers/customer-form", () => ({ upsertCustomerInput: (values: unknown) => values }));
vi.mock("@/lib/commands/use-command-form", () => ({
  // A successful run: the command's own success callback fires.
  useCommandAction: () => ({ busy: false, error: null, run: (name: string, input: unknown, onSuccess?: (data: unknown) => void) => { seen.ran.push(name); seen.input = input; onSuccess?.({}); return Promise.resolve(true); } }),
}));
import { CustomerDetailForm } from "@/app/(app)/customers/customer-detail-form";

it("toasts Customer saved once upsert_customer succeeds", () => {
  renderToStaticMarkup(createElement(CustomerDetailForm, { customerId: "c1", model: { name: "Ridgeline" }, expected: { payment_terms: "net30", license_no: null } } as never));
  expect(seen.toast).not.toHaveBeenCalled();
  seen.onSave?.({ name: "Ridgeline" });
  expect(seen.ran).toEqual(["upsert_customer"]);
  // The saved values the page read go with it, so a save from an older page is refused (#2743).
  expect(seen.input).toEqual({ name: "Ridgeline", expected: { payment_terms: "net30", license_no: null } });
  expect(seen.toast).toHaveBeenCalledWith("Customer saved");
});
