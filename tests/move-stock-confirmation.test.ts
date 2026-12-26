// tests/move-stock-confirmation.test.ts — a saved bin move says what moved. The
// sheet closes onto bin rows that count kinds of stock, so a move into a bin
// that already holds that stock left the page identical.
import type * as ReactModule from "react";
import { expect, it, vi } from "vitest";
import { binStockKey } from "@/lib/movement-form";
import type { BinMoveStock } from "@/lib/commands/inventory";

const seen = vi.hoisted(() => ({ held: undefined as unknown, onSuccess: undefined as undefined | (() => void), defaultOpen: undefined as undefined | boolean, toast: vi.fn() }));
// `held` is the form's state at the moment Move stock is pressed.
vi.mock("react", async original => ({ ...await original<typeof ReactModule>(), useState: (initial: unknown) => [seen.held ?? initial, () => {}] }));
vi.mock("sonner", () => ({ toast: { success: seen.toast } }));
vi.mock("@/lib/commands/use-command-form", () => ({
  useCommandForm: (_name: string, opts: { onSuccess?: () => void; defaultOpen?: boolean }) => {
    seen.onSuccess = opts.onSuccess;
    seen.defaultOpen = opts.defaultOpen;
    return { open: true, setOpen() {}, submitting: false, error: null, fieldErrors: {}, submit() {} };
  },
}));
import { MoveStockForm } from "@/app/(app)/locations/move-stock-form";

it("toasts the amount and the destination bin once move_stock_bin succeeds", () => {
  const malt = { kind: "material", stock_id: "m1", lot_id: null, bin_id: "cold", name: "Pale Malt", qty: 1950, unit: "lb", keg_size: null } as unknown as BinMoveStock;
  seen.held = { source: binStockKey(malt), toBinId: "dry", qty: "25", note: "" };
  MoveStockForm({ bins: [{ id: "cold", name: "Cold" }, { id: "dry", name: "Dry" }], stock: [malt] });
  expect(seen.toast).not.toHaveBeenCalled();
  seen.onSuccess?.();
  expect(seen.toast).toHaveBeenCalledWith("Moved 25 lb of Pale Malt to Dry");
});

it("starts open only when a link asked for it", () => {
  seen.held = undefined;
  for (const autoOpen of [true, false]) {
    MoveStockForm({ bins: [], stock: [], autoOpen });
    expect(seen.defaultOpen).toBe(autoOpen);
  }
});
