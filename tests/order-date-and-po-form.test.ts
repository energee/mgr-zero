// tests/order-date-and-po-form.test.ts — the Edit sheet beside Order details:
// the sales tax note shows only once a different ship-to is picked, and a
// taproom transfer has no ship-to field.
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

const picked = vi.hoisted(() => ({ shipTo: "dock" }));
vi.mock("@/lib/commands/use-command-form", () => ({
  useCommandForm: () => ({ open: true, setOpen() {}, submitting: false, error: null, submit() {} }),
  useFields: (initial: Record<string, string>) => ({ v: { ...initial, shipTo: picked.shipTo }, set: () => () => {}, reset() {} }),
}));
vi.mock("@/components/mgr/command-form", async (original) => ({
  ...await original<typeof import("@/components/mgr/command-form")>(),
  CommandForm: ({ title, children }: { title: string; children: ReactNode }) => createElement("div", null, title, children),
}));
import { OrderDateAndPoForm } from "@/app/(app)/orders/[id]/order-date-and-po-form";

const NOTE = "Check the sales tax when you push the invoice. Automatic calculation uses the new address.";
const shipTos = [{ id: "dock", label: "Dock", country: "US", city: "Town", state: "PA" }, { id: "cellar", label: "Cellar", country: "US", city: "Town", state: "OH" }];
function render(shipTo: string, wholesale = true) {
  picked.shipTo = shipTo;
  return renderToStaticMarkup(createElement(OrderDateAndPoForm, {
    orderId: "order", requestedShipDate: null, poNumber: null, note: "See the manager", today: "2030-01-01",
    shipToId: wholesale ? "dock" : null, shipTos: wholesale ? shipTos : [], wholesale,
  }));
}

it("notes the sales tax only once a different ship-to is picked", () => {
  expect(render("dock")).toContain("Dock · Town, PA");
  expect(render("dock")).not.toContain(NOTE);
  expect(render("cellar")).toContain("Cellar · Town, OH");
  expect(render("cellar")).toContain(NOTE);
});

it("offers a taproom transfer its date and saved note without customer fields", () => {
  const html = render("", false);
  expect(html).toContain("Edit order details");
  expect(html).toContain('value="See the manager"');
  expect(html).not.toContain("Ship-to");
  expect(html).not.toContain("Customer PO");
});
