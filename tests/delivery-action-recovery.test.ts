// Delivery/refusal and deferral share one unresolved-stop boundary, not two command locks.
// The lock itself is useCommandAction's (tests/command-own-send.test.ts).
import { afterEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
const { action } = vi.hoisted(() => ({ action: { busy: false, error: null as string | null, pending: null as null | { name: string }, failure: null as null | { kind: string }, run: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => action }));
vi.mock("@/lib/brewery-provider", () => ({ useCommandContext: () => ({ actorId: "driver", breweryId: "wharf" }) }));
import { DeliveredForm } from "@/app/(app)/work/deliveries/[id]/delivered-form";

afterEach(() => { action.failure = null; action.pending = null; action.error = null; });
const render = () => renderToStaticMarkup(createElement(DeliveredForm, { routeId: "route", deliveryId: "stop", transfer: false, heading: "Dock", document: "ORD-0034", invoicedAtShip: false, signers: [], lines: [{ key: "line", title: "Beer", qty: "2" }] }));

it("freezes both verbs and fields after an uncertain result", () => {
  action.failure = { kind: "unknown" };
  expect(render()).toMatch(/<fieldset[^>]*disabled/);
  expect(render()).toContain("Retry saved request");
  expect(render()).toContain("Not delivered · leave for a later route");
  expect(render()).not.toContain('aria-label="Leave for later"');
});

it.each(["confirm_delivery", "leave_delivery_for_later"])("freezes a reopened stop with a saved %s request", (name) => {
  action.pending = { name };
  expect(render()).toMatch(/<fieldset[^>]*disabled/);
  expect(render()).toContain("Retry saved request");
});

it("shows the message and allows edits after a definitive refusal", () => {
  action.failure = { kind: "definitive" };
  action.error = "kegs must be whole";
  expect(render()).not.toMatch(/<fieldset[^>]*disabled/);
  expect(render()).toContain("kegs must be whole");
});
