// tests/replenishment-confirmation.test.ts — a created replenishment order says
// so and links the order. Without that, a second tap made a duplicate.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ onSuccess: undefined as undefined | ((data: unknown) => void), toast: vi.fn(), push: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: seen.toast } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: seen.push }) }));
vi.mock("@/lib/brewery-provider", () => ({ useCommandContext: () => ({ actorId: "staff" }) }));
vi.mock("@/lib/commands/use-command-form", () => ({
  useCommandForm: (name: string, opts: { onSuccess?: (data: unknown) => void }) => {
    if (name === "create_replenishment_order") seen.onSuccess = opts.onSuccess;
    return { open: true, setOpen() {}, submitting: false, error: null, fieldErrors: {}, submit() {} };
  },
}));
import { ReplenishForm } from "@/app/(app)/replenishment/replenish-form";

it("does not call an order ready to pick when its sender is short (#2792)", () => {
  const described = (atSource: number) => {
    seen.toast.mockClear();
    const page = renderToStaticMarkup(createElement(ReplenishForm, {
      model: { locationId: "t", locationName: "Taproom", locations: [], sources: [{ id: "w", name: "Warehouse" }], suggestions: [{ skuId: "s", sku: "Pils · Case", par: 6, onHand: 0, onOrder: 0, suggested: 6 }], allocations: [], shortfalls: [], canEdit: false,
        stock: [{ skuId: "s", available: 6, elsewhere: [{ locationId: "w", qty: atSource }] }] },
      skus: [],
      workHrefs: {},
    }));
    expect(page.includes("Short at Warehouse: Pils · Case (2 there).")).toBe(atSource === 2);
    seen.onSuccess?.({ order_id: "order-1" });
    return (seen.toast.mock.calls[0][1] as { description: string }).description;
  };
  expect(described(2)).toBe("Confirmed. Short at Warehouse.");
  expect(described(6)).toBe("Confirmed and ready to pick.");
  seen.toast.mockClear();
});

it("toasts that the order was created, with a way to open it", () => {
  renderToStaticMarkup(createElement(ReplenishForm, {
    model: { locationId: "t", locationName: "Taproom", locations: [{ value: "t", label: "Taproom" }], sources: [{ id: "w", name: "Warehouse" }], suggestions: [{ skuId: "s", sku: "Pils · Case", par: 6, onHand: 0, onOrder: 0, suggested: 6 }], allocations: [], shortfalls: [], canEdit: true },
    skus: [],
    workHrefs: {},
  }));
  expect(seen.toast).not.toHaveBeenCalled();
  seen.onSuccess?.({ order_id: "order-1" });
  expect(seen.toast).toHaveBeenCalledWith("Replenishment order created", expect.objectContaining({ description: "Confirmed and ready to pick." }));
  const { action } = seen.toast.mock.calls[0][1] as { action: { label: string; onClick: () => void } };
  expect(action.label).toBe("Open order");
  action.onClick();
  expect(seen.push).toHaveBeenCalledWith("/orders/order-1");
});
