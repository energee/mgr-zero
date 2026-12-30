// A committed pick command stays successful when its observation cleanup storage is unavailable.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
const { push, refresh } = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh }) }));
vi.mock("@/lib/brewery-provider", () => ({ useBrewery: () => "brewery", useCommandContext: () => ({ actorId: "actor", breweryId: "brewery" }) }));
vi.mock("@/components/mgr/views/pick", () => ({ PickView: () => null }));
vi.mock("@/components/mgr/views/short-pick", () => ({ ShortPickView: () => null }));
import { PickForm } from "@/app/(app)/orders/[id]/pick-form";
import { ShortPickForm } from "@/app/(app)/orders/[id]/short-pick-form";
const order = { id: "order", order_no: 1, from_location_id: "source", customers: null };
const line = { id: "line", sku_id: "sku", qty_ordered: 5, qty_picked: 2, skus: null };
let submit: (event: { preventDefault(): void }) => void;
const saved = vi.fn();
function Harness({ shortage }: { shortage: boolean }) {
  // ShortPickForm is a CommandForm around its form; PickForm is its form beside the (closed) Short sheet.
  const element = shortage ? ShortPickForm({ snapshot: { order, line, locations: [] }, onClose: () => {}, onSaved: saved, onChanged: () => {} }) : PickForm({ snapshot: { order, lines: [line], locations: [] } });
  const form = shortage ? element.props.children : element.props.children[0];
  if (shortage && !form.props.children.props.reasonValue) {
    form.props.children.props.onReason("Fictional shortage");
  }
  submit = form.props.onSubmit;
  return element;
}
beforeEach(() => {
  vi.clearAllMocks();
  const values = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => { if (key.startsWith("mgr:pick-counts:")) throw Error("cleanup blocked"); return values.get(key) ?? null; },
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => { if (key.startsWith("mgr:pick-counts:")) throw Error("cleanup blocked"); values.delete(key); },
  });
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("location", { pathname: "/orders/order/pick" });
  vi.stubGlobal("fetch", vi.fn(async () => ({ status: 200, json: async () => ({ ok: true, data: {} }) })));
});
afterEach(() => vi.unstubAllGlobals());
it.each([false, true])("actual command run keeps the saved pick open and refreshes after cleanup failure (short=%s)", async shortage => {
  renderToStaticMarkup(createElement(Harness, { shortage }));
  submit({ preventDefault() {} });
  // The command succeeded, but its cleanup warning must remain on the current surface.
  await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(saved).not.toHaveBeenCalled();
  expect(push).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledOnce();
  // Successful transport recovery was retired: no false "Retry saved request" remains.
  expect(sessionStorage.getItem('mgr-command-recovery-v1:["actor","brewery",null]')).toBeNull();
});

it.each(["pick-form.tsx", "short-pick-form.tsx"])("%s shows Saving… only while the command runs, and stays disabled once saved", file => {
  // After a save whose cleanup failed the form stays on screen beside "… saved, but …"; its button must not still say Saving….
  const src = readFileSync(`app/(app)/orders/[id]/${file}`, "utf8");
  expect(src).toMatch(/submitting=\{busy\}/);
  expect(src).toMatch(/disabled=\{[^}]*\bsaved\b[^}]*\}/);
});
