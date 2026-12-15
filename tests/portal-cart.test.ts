import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

// Render the hydrated cart: the server snapshot would only show the loading note.
vi.mock("react", async importOriginal => ({ ...await importOriginal<typeof import("react")>(), useSyncExternalStore: () => true }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
import { Cart, submissionFailureMessage } from "@/app/(portal)/portal/cart";
import { cartActionsDisabled, cartDoneMessage, cartLines, cartMissingInput, cartQtyError, MAX_LINE_QTY, planDraftSync, requestedDateError, sentRequestedDate, unsentQty, workingCartKey } from "@/lib/portal-cart";

describe("portal cart recovery", () => {
  it("does not claim an order is still a draft when submission may have committed", () => {
    expect(submissionFailureMessage("network failed", "order-id")).toBe(
      "Order saved, but submission could not be confirmed (network failed). View the order status before retrying, or contact the brewery.",
    );
    expect(submissionFailureMessage("network failed", null)).toBe("network failed");
  });
});

describe("portal cart split across orders", () => {
  it("keeps what one order did not send, so a retried order never drops the orders after it", () => {
    expect(unsentQty({ a: "2", b: "3", c: "0" }, [{ skuId: "a" }])).toEqual({ b: "3" });
    expect(unsentQty({ a: "2" }, [{ skuId: "a" }])).toEqual({});
  });
});

describe("portal cart draft sync", () => {
  it("creates a draft when none exists yet", () => {
    expect(planDraftSync(null)).toEqual({ command: "portal_create_order" });
  });

  it("replaces the saved draft's lines when a draft already exists, never reusing stale lines", () => {
    expect(planDraftSync("order-id")).toEqual({ command: "portal_update_draft_order", orderId: "order-id" });
  });

  it("disables both buttons without a ship-to, without a positive line, or while busy — even with a saved draft", () => {
    expect(cartActionsDisabled({ shipToId: "s", lineCount: 1, busy: false })).toBe(false);
    expect(cartActionsDisabled({ shipToId: "", lineCount: 1, busy: false })).toBe(true);
    expect(cartActionsDisabled({ shipToId: "s", lineCount: 0, busy: false })).toBe(true);
    expect(cartActionsDisabled({ shipToId: "s", lineCount: 1, busy: true })).toBe(true);
  });
});

describe("portal cart confirmation", () => {
  it("says what happened once the request succeeds: a draft saved, one order placed, or one per ship date", () => {
    expect(cartDoneMessage("draft", 1)).toEqual({ title: "Draft saved", description: "Not ordered yet. Use Continue / edit to place it." });
    expect(cartDoneMessage("submit", 1)).toEqual({ title: "Order placed", description: "The brewery will confirm it." });
    expect(cartDoneMessage("submit", 3)).toEqual({ title: "3 orders placed", description: "One for each ship date. The brewery will confirm each one." });
  });
});

describe("portal cart disabled reason (#768)", () => {
  it("names the missing ship-to and quantity that keep Save draft and Review order disabled", () => {
    expect(cartMissingInput({ shipToId: "s", lineCount: 1 })).toBeNull();
    expect(cartMissingInput({ shipToId: "", lineCount: 1 })).toBe("Before saving or reviewing this order, choose a ship-to.");
    expect(cartMissingInput({ shipToId: "s", lineCount: 0 })).toBe("Before saving or reviewing this order, enter a quantity above zero.");
    expect(cartMissingInput({ shipToId: "", lineCount: 0 })).toBe("Before saving or reviewing this order, choose a ship-to and enter a quantity above zero.");
  });
});

describe("portal cart messages (#904)", () => {
  const scope = { actorId: crypto.randomUUID(), customerId: crypto.randomUUID(), breweryId: crypto.randomUUID() };
  const shipTo = crypto.randomUUID();
  const items = [{ skuId: crypto.randomUUID(), name: "Pils Keg", product: "Pils", unitPriceCents: 100, badge: "in", releases: [] }];
  const alerts = (html: string) => [...html.matchAll(/<div\b[^>]*role="alert"[^>]*>([\s\S]*?)<\/div>/g)].map(match => match[1].replace(/<[^>]+>/g, "")).join(" · ");
  function render(qty: string, requestedShipDate: string | null = null) {
    const saved = JSON.stringify({ savedAt: Date.now(), fields: { shipToId: shipTo, poNumber: "", note: "", requestedShipDate }, lines: [{ skuId: items[0].skuId, name: "Pils Keg", qty }, { skuId: "gone", name: "Old IPA", qty: "1" }] });
    vi.stubGlobal("sessionStorage", { getItem: () => null });
    vi.stubGlobal("localStorage", { getItem: (key: string) => key === workingCartKey(scope) ? saved : null, setItem: () => {}, removeItem: () => {} });
    return renderToStaticMarkup(createElement(Cart, { items, shipTos: [{ id: shipTo, label: "Dock", country: "US" }], scope, fulfillmentSource: { id: "source", name: "Brewery" }, today: "2026-12-10" }));
  }
  afterEach(() => { vi.unstubAllGlobals(); });

  it("announces quantity validation and the removed-items change as alerts, and an empty cart as a hint", () => {
    const invalid = alerts(render("1.5"));
    expect(invalid).toContain(`Enter whole quantities from 0 to ${MAX_LINE_QTY}.`);
    expect(invalid).toContain("Removed unavailable or unpriced items: Old IPA");
    // Every buyer starts with an empty cart, so what it still needs is said quietly.
    const empty = render("0");
    expect(empty).toContain("Before saving or reviewing this order, enter a quantity above zero.");
    expect(alerts(empty)).not.toContain("Before saving or reviewing this order");
    expect(empty).not.toContain("bg-warning");
    expect(empty).toContain("Your cart is empty");
  });
});

describe("portal cart quantities and requested date", () => {
  it("names what is wrong with a quantity: negative, fractional, or past the most one line orders", () => {
    for (const raw of ["", "0", "4", String(MAX_LINE_QTY)]) expect(cartQtyError(raw)).toBeUndefined();
    for (const raw of ["-4", "2.5", "abc"]) expect(cartQtyError(raw)).toBe("Enter a whole number of zero or more.");
    expect(cartQtyError(String(MAX_LINE_QTY + 1))).toBe(`Enter at most ${MAX_LINE_QTY}. For more, contact the brewery.`);
    expect(cartQtyError("99999")).toBe(`Enter at most ${MAX_LINE_QTY}. For more, contact the brewery.`);
    expect(cartLines({ a: "99999" })).toBeNull();
  });

  it("refuses a requested date before the brewery's today, and keeps both buttons off", () => {
    expect(requestedDateError("2026-12-02", "2026-12-10")).toBe("Choose a requested date of today or later.");
    expect(requestedDateError("2026-12-10", "2026-12-10")).toBeUndefined();
    expect(requestedDateError(null, "2026-12-10")).toBeUndefined();
    expect(cartActionsDisabled({ shipToId: "s", lineCount: 1, busy: false, pastDate: true })).toBe(true);
  });

  it("sends today in place of a release's ships-from that has already passed, which the buyer never picked", () => {
    expect(sentRequestedDate("2026-12-04", "2026-12-10")).toBe("2026-12-10");
    expect(sentRequestedDate("2026-12-12", "2026-12-10")).toBe("2026-12-12");
    expect(sentRequestedDate("", "2026-12-10")).toBeNull();
  });
});

describe("portal cart drawing a refused field", () => {
  const scope = { actorId: crypto.randomUUID(), customerId: crypto.randomUUID(), breweryId: crypto.randomUUID() };
  const shipTo = crypto.randomUUID();
  const items = [{ skuId: crypto.randomUUID(), name: "Pils Keg", product: "Pils", unitPriceCents: 21000, badge: "in", releases: [] }];
  function render(qty: string, requestedShipDate: string | null = null) {
    const saved = JSON.stringify({ savedAt: Date.now(), fields: { shipToId: shipTo, poNumber: "", note: "", requestedShipDate }, lines: [{ skuId: items[0].skuId, name: "Pils Keg", qty }] });
    vi.stubGlobal("sessionStorage", { getItem: () => null });
    vi.stubGlobal("localStorage", { getItem: (key: string) => key === workingCartKey(scope) ? saved : null, setItem: () => {}, removeItem: () => {} });
    return renderToStaticMarkup(createElement(Cart, { items, shipTos: [{ id: shipTo, label: "Dock", country: "US" }], scope, fulfillmentSource: { id: "source", name: "Brewery" }, today: "2026-12-10" }));
  }
  afterEach(() => { vi.unstubAllGlobals(); });

  it("marks a negative quantity on its own field and leaves it out of the order", () => {
    const html = render("-4");
    expect(html).toMatch(/aria-invalid="true"/);
    expect(html).toContain("Enter a whole number of zero or more.");
    expect(html).not.toContain("In your order");
  });

  it("does not count pallets or crash on a huge quantity", () => {
    const html = render("99999");
    expect(html).toContain(`Enter at most ${MAX_LINE_QTY}. For more, contact the brewery.`);
    expect(html).not.toContain("In your order");
  });

  it("says a past requested date is refused and keeps Review order off", () => {
    const html = render("2", "2026-12-02");
    expect(html).toContain("Choose a requested date of today or later.");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Review order/);
    expect(render("2", "2026-12-10")).not.toContain("Choose a requested date of today or later.");
  });
});
