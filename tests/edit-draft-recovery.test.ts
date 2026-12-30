// The existing order identity scopes recovery; a failed edit must not block another order.
import { expect, it, vi } from "vitest";
const { run, push, action } = vi.hoisted(() => ({ run: vi.fn(), push: vi.fn(), action: { busy: false, error: null, succeeded: null as string | null } }));
vi.mock("@/components/mgr/kept-entries", () => ({ useKeptChecked: () => true }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => ({ run, ...action }) }));
import { EditDraftForm } from "@/app/(app)/orders/[id]/edit-draft-form";
import { EditDraftOrderView } from "@/components/mgr/views/edit-draft-order";
import { editDraftOrder } from "./fixtures/edit-draft-order";
// The form is called as a function here, so its state and storage are stubs; tests/edit-draft-kept.test.ts covers both.
vi.mock("react", async importOriginal => ({ ...await importOriginal<object>(), useState: (initial: unknown) => [typeof initial === "function" ? initial() : initial, () => {}], useEffect: () => {} }));
vi.mock("@/lib/brewery-provider", () => ({ useCommandContext: () => ({ actorId: "actor", breweryId: "brewery" }) }));
it("mounts the shared editor and scopes its command recovery to the saved order", () => {
  const node = EditDraftForm({ orderId: "saved-order", expectedLines: { line: 3 }, model: editDraftOrder });
  expect(node.type).toBe(EditDraftOrderView);
  const changes = { requestedShipDate: null, poNumber: "PO", lines: [{ skuId: "pils", qty: 2 }] };
  node.props.onSave(changes);
  expect(run).toHaveBeenCalledWith("update_draft_order", { orderId: "saved-order", expectedLines: { line: 3 }, ...changes }, expect.any(Function), { target: "saved-order" });
});
// Every save gives the lines new ids, so a second one from this page would be refused as someone else's change.
it("stays busy after a save until the order page opens", () => {
  const busy = () => EditDraftForm({ orderId: "saved-order", expectedLines: { line: 3 }, model: editDraftOrder }).props.busy;
  expect(busy()).toBe(false);
  action.succeeded = "update_draft_order";
  expect(busy()).toBe(true);
});
