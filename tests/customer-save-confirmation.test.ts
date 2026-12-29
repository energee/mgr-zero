// tests/customer-save-confirmation.test.ts — Save customer says it saved. The
// inline form stays open showing what was typed, so without the toast a save
// that does not change the name looks like nothing happened.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ onSave: undefined as undefined | ((values: unknown) => void), onSaveSaleChannel: undefined as undefined | ((saleChannelId: string) => void), toast: vi.fn(), ran: [] as string[], inputs: [] as unknown[] }));
vi.mock("sonner", () => ({ toast: { success: seen.toast } }));
vi.mock("@/components/mgr/similar-names", () => ({ useSimilarNames: () => ({ check() {}, note: null }) }));
vi.mock("@/components/mgr/views/customer", () => ({ CustomerView: (props: { onSave: (values: unknown) => void; onSaveSaleChannel: (saleChannelId: string) => void }) => { seen.onSave = props.onSave; seen.onSaveSaleChannel = props.onSaveSaleChannel; return null; } }));
vi.mock("@/app/(app)/customers/customer-form", () => ({ upsertCustomerInput: (values: unknown) => values }));
vi.mock("@/lib/commands/use-command-form", () => ({
  // A successful run: the command's own success callback fires.
  useCommandAction: () => ({ busy: false, error: null, run: (name: string, input: unknown, onSuccess?: (data: unknown) => void) => { seen.ran.push(name); seen.inputs.push(input); onSuccess?.({}); return Promise.resolve(true); } }),
}));
import { CustomerDetailForm } from "@/app/(app)/customers/customer-detail-form";

it("toasts Customer saved once upsert_customer succeeds", () => {
  seen.toast.mockClear();
  renderToStaticMarkup(createElement(CustomerDetailForm, { customerId: "c1", model: { name: "Ridgeline" } } as never));
  expect(seen.toast).not.toHaveBeenCalled();
  seen.onSave?.({ name: "Ridgeline" });
  expect(seen.ran.at(-1)).toBe("upsert_customer");
  expect(seen.toast).toHaveBeenCalledWith("Customer saved");
});

it("saves a Pricing Manager channel change with no account fields", () => {
  seen.toast.mockClear();
  renderToStaticMarkup(createElement(CustomerDetailForm, { customerId: "c1", canWrite: false, canPrice: true, model: { name: "Ridgeline" } } as never));
  seen.onSaveSaleChannel?.("channel-2");
  expect(seen.ran.at(-1)).toBe("set_customer_sale_channel");
  expect(seen.inputs.at(-1)).toEqual({ customerId: "c1", saleChannelId: "channel-2" });
  expect(seen.toast).toHaveBeenCalledWith("Sale channel saved");
});
