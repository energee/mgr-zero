// tests/transfer-cancel-dialog.test.ts — the Cancel transfer dialog can always be closed unless a send is in
// flight. A saved request freezes its fields; Retry saved request sits on the page behind the dialog.
import { beforeEach, expect, it, vi } from "vitest";
import type * as ReactModule from "react";
import type { ReactElement } from "react";

const h = vi.hoisted(() => ({ cells: [] as unknown[], at: 0 }));
vi.mock("react", async importOriginal => ({
  ...await importOriginal<typeof ReactModule>(),
  useState: (initial: unknown) => {
    const i = h.at++;
    if (!(i in h.cells)) h.cells[i] = typeof initial === "function" ? (initial as () => unknown)() : initial;
    return [h.cells[i], (next: unknown) => { h.cells[i] = next; }];
  },
}));
import { TransferActionsView } from "@/components/mgr/views/transfer-actions";

type Dialog = { title?: string; open: boolean; onOpenChange: (open: boolean) => void };
function findDialog(node: unknown): Dialog | undefined {
  if (Array.isArray(node)) return node.map(findDialog).find(Boolean);
  const props = (node as ReactElement<Dialog & { children?: unknown }> | null)?.props;
  if (!props) return undefined;
  return props.title === "Cancel transfer" ? props : findDialog(props.children);
}
/** Draw the view again on the stored state and return its Cancel transfer dialog. */
function draw(bindings: { busy?: boolean; blocked?: boolean }): Dialog {
  h.at = 0;
  return findDialog(TransferActionsView({ lines: [], ...bindings }))!;
}

beforeEach(() => { h.cells.length = 0; });

it("closes while a saved request blocks the actions", () => {
  draw({}).onOpenChange(true);
  expect(draw({ blocked: true }).open).toBe(true);
  draw({ blocked: true }).onOpenChange(false);
  expect(draw({ blocked: true }).open).toBe(false);
});

it("stays open while its own request is being sent", () => {
  draw({}).onOpenChange(true);
  draw({ busy: true }).onOpenChange(false);
  expect(draw({ busy: true }).open).toBe(true);
});
