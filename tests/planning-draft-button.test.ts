// tests/planning-draft-button.test.ts — Planning's Create purchase order opens
// the order it drafted, so the next steps (email it, mark it sent) are on screen.
import { expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({ answer: {} as unknown, succeeded: null as string | null, sent: [] as unknown[], pushed: [] as string[] }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: (href: string) => { harness.pushed.push(href); } }) }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => ({
  busy: false, error: null, succeeded: harness.succeeded, run: (name: string, input: unknown, onSuccess: (data: unknown) => void) => { harness.sent = [name, input]; onSuccess(harness.answer); },
}) }));
import { DraftButton } from "@/app/(app)/planning/draft-button";

it.each([
  ["the drafted order", ["po-1"], "/purchase-orders/po-1"],
  ["the list, when a retry answers with several", ["po-1", "po-2"], "/purchase-orders"],
  ["the list, when every material was skipped", [], "/purchase-orders"],
])("opens %s", (_name, purchaseOrderIds, href) => {
  harness.pushed = []; harness.answer = { purchaseOrderIds, skipped: [] };
  const [, button] = DraftButton({ materialIds: ["malt"] })!.props.children;
  button.props.onClick();
  expect(harness.sent).toEqual(["draft_purchase_order_from_requirements", { materialIds: ["malt"] }]);
  expect(harness.pushed).toEqual([href]);
});

it("stays off after a draft, so a second click cannot draft the same order again", () => {
  const disabled = () => DraftButton({ materialIds: ["malt"] })!.props.children[1].props.disabled;
  expect(disabled()).toBe(false);
  harness.succeeded = "draft_purchase_order_from_requirements";
  expect(disabled()).toBe(true);
});
