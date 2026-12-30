// The existing order identity scopes recovery; a failed edit must not block another order.
import { beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
const { run, push, action, stock } = vi.hoisted(() => ({ run: vi.fn(), push: vi.fn(), action: { busy: false, error: null, succeeded: null as string | null }, stock: vi.fn() }));
vi.mock("@/components/mgr/query-provider", () => ({ useCommandQuery: stock }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => ({ run, ...action }) }));
import { EditDraftForm } from "@/app/(app)/orders/[id]/edit-draft-form";
import { EditDraftOrderView } from "@/components/mgr/views/edit-draft-order";
import { editDraftOrder } from "./fixtures/edit-draft-order";
beforeEach(() => { stock.mockReset().mockReturnValue({ data: undefined, error: null }); });
const form = () => EditDraftForm({ orderId: "saved-order", expectedLines: { line: 3 }, timeZone: "UTC", model: editDraftOrder });
it("mounts the shared editor and scopes its command recovery to the saved order", () => {
  const node = form();
  expect(node.type).toBe(EditDraftOrderView);
  const changes = { requestedShipDate: null, poNumber: "PO", lines: [{ skuId: "pils", qty: 2 }] };
  node.props.onSave(changes);
  expect(run).toHaveBeenCalledWith("update_draft_order", { orderId: "saved-order", expectedLines: { line: 3 }, ...changes }, expect.any(Function), { target: "saved-order" });
});
// Every save gives the lines new ids, so a second one from this page would be refused as someone else's change.
it("stays busy after a save until the order page opens", () => {
  const busy = () => form().props.busy;
  expect(busy()).toBe(false);
  action.succeeded = "update_draft_order";
  expect(busy()).toBe(true);
});
// Stock only informs the seller (#2875), so a failed read says so and leaves the editor as it is.
it("hands the editor the stock it read, and says when the read failed without holding the save", () => {
  const atp = [{ sku_id: "pils", qty: 4 }];
  stock.mockReturnValue({ data: atp, dataUpdatedAt: 1000, error: new Error("Stock moved while it was read"), refetch: vi.fn() });
  const { props } = form();
  expect(stock).toHaveBeenCalledWith("get_atp", {});
  expect(props.atp).toBe(atp);
  expect(renderToStaticMarkup(props.feedback)).toMatch(/Showing last-known data\. Stock moved while it was read[\s\S]*Try again/);
  expect(props.error).toBeNull();
});
