// tests/customer-save-confirmation.test.ts — Save customer says it saved. The
// inline form stays open showing what was typed, so without the toast a save
// that does not change the name looks like nothing happened. A second save starts
// from what the first one saved, so it is not refused as someone else's change.
import { beforeEach, expect, it, vi } from "vitest";
import type * as ReactModule from "react";
import type { ReactElement } from "react";

const seen = vi.hoisted(() => ({ cells: [] as unknown[], at: 0, toast: vi.fn(), ran: [] as string[], input: undefined as unknown, row: {}, refused: false }));
vi.mock("react", async importOriginal => ({
  ...await importOriginal<typeof ReactModule>(),
  // State kept between draws of one form.
  useState: (initial: unknown) => {
    const i = seen.at++;
    if (!(i in seen.cells)) seen.cells[i] = initial;
    return [seen.cells[i], (next: unknown) => { seen.cells[i] = typeof next === "function" ? next(seen.cells[i]) : next; }];
  },
}));
vi.mock("sonner", () => ({ toast: { success: seen.toast } }));
vi.mock("@/components/mgr/similar-names", () => ({ useSimilarNames: () => ({ check() {}, note: null }) }));
vi.mock("@/components/mgr/views/customer", () => ({ CustomerView: () => null }));
vi.mock("@/app/(app)/customers/customer-form", () => ({ upsertCustomerInput: (values: unknown) => values }));
vi.mock("@/lib/commands/use-command-form", () => ({
  // A successful run fires the command's own success callback; a refused one only answers false.
  useCommandAction: () => ({ busy: false, error: null, run: (name: string, input: unknown, onSuccess?: (data: unknown) => void) => { seen.ran.push(name); seen.input = input; if (!seen.refused) onSuccess?.(seen.row); return Promise.resolve(!seen.refused); } }),
}));
import { CustomerDetailForm } from "@/app/(app)/customers/customer-detail-form";

const opened = { name: "Ridgeline", alias: null, type: "retailer", country: "US", state: "PA", sale_channel_id: "wholesale", license_no: null, payment_terms: "net30", tax_treatment: null, release_delay_days: 0, release_share_pct: null };
/** Draws the form with the values the page last read. */
function draw(expected = opened) {
  seen.at = 0;
  return CustomerDetailForm({ customerId: "c1", model: { name: "Ridgeline" }, expected } as never) as ReactElement<{ onSave: (values: object) => Promise<boolean>; onSaveSaleChannel: (saleChannelId: string) => Promise<boolean> }>;
}
const save = (values: object, expected = opened) => draw(expected).props.onSave(values);
beforeEach(() => { seen.cells = []; seen.ran = []; seen.row = {}; seen.refused = false; seen.toast.mockReset(); });

it("toasts Customer saved once upsert_customer succeeds", () => {
  expect(seen.toast).not.toHaveBeenCalled();
  save({ name: "Ridgeline" });
  expect(seen.ran).toEqual(["upsert_customer"]);
  // The saved values the page read go with it, so a save from an older page is refused (#2743).
  expect(seen.input).toEqual({ name: "Ridgeline", expected: opened });
  expect(seen.toast).toHaveBeenCalledWith("Customer saved");
});

it("starts a second save from what the first one saved, before the page has read it again", () => {
  seen.row = { id: "c1", brewery_id: "b1", ...opened, payment_terms: "net15" };
  save({ paymentTerms: "net15" });
  save({ paymentTerms: "net15", licenseNumber: "LQ-7" });
  expect(seen.input).toMatchObject({ licenseNumber: "LQ-7", expected: { ...opened, payment_terms: "net15" } });
});

it("keeps comparing with the values it was filled from when the page refreshes onto someone else's change", () => {
  draw();
  save({ licenseNumber: "LQ-7" }, { ...opened, payment_terms: "net15" });
  expect(seen.input).toMatchObject({ expected: opened });
});

it("saves a Pricing Manager channel change with no account fields, and moves only the channel it compares with", () => {
  draw().props.onSaveSaleChannel("channel-2");
  expect(seen.ran).toEqual(["set_customer_sale_channel"]);
  expect(seen.input).toEqual({ customerId: "c1", saleChannelId: "channel-2", expected: { sale_channel_id: "wholesale" } });
  expect(seen.toast).toHaveBeenCalledWith("Sale channel saved");
  // The answer is the whole row, with whatever someone else changed since; that is not on this form yet.
  save({ name: "Ridgeline" });
  expect(seen.input).toMatchObject({ expected: { ...opened, sale_channel_id: "channel-2" } });
});

it("compares with the last successful channel, not a refresh or a refused choice", async () => {
  await draw().props.onSaveSaleChannel("channel-2");
  seen.refused = true;
  await draw({ ...opened, sale_channel_id: "other" }).props.onSaveSaleChannel("channel-3");
  expect(seen.input).toMatchObject({ expected: { sale_channel_id: "channel-2" } });
  await draw().props.onSaveSaleChannel("channel-3");
  expect(seen.input).toMatchObject({ expected: { sale_channel_id: "channel-2" } });
});

it("tells the form whether each save was made, so a refused one still counts as unsaved (#2530)", async () => {
  expect(await save({ name: "Ridgeline" })).toBe(true);
  expect(await draw().props.onSaveSaleChannel("channel-2")).toBe(true);
  seen.refused = true;
  seen.toast.mockReset();
  expect(await save({ name: "Ridgeline" })).toBe(false);
  expect(await draw().props.onSaveSaleChannel("channel-2")).toBe(false);
  expect(seen.toast).not.toHaveBeenCalled();
});
