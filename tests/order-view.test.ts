// OrderView renders get_order snapshots through toOrderViewProps.
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { helpTexts } from "./help-texts";
import { BrandView } from "../components/mgr/views/brand";
import { ComposerConversationView } from "../components/mgr/views/composer-conversation";
import { CustomerView } from "../components/mgr/views/customer";
import { CancelOrderButton, OrderCancelRow, OrderView } from "../components/mgr/views/order";
import { Button } from "../components/ui/button";
import { brandHazy } from "./fixtures/catalog";
import { customerRidgeline } from "./fixtures/customers";
import { orderConfirmedWholesale, orderPickedRestock } from "./fixtures/orders";
import { toBrandViewProps } from "../lib/mgr/brand-view";
import { toCustomerViewProps } from "../lib/mgr/customer-view";
import { changedOrderDetails, orderLineCents, previewOrderLines, toOrderViewProps, type OrderSnapshot } from "../lib/mgr/order-view";
import type { OrderCogs } from "../lib/commands/orders";

// The Order screen's live body; the order page and the order sheet both mount it.
const PAGE = "app/(app)/orders/[id]/order-detail.tsx";

describe("Order pallet fit", () => {
  const sixtel = { name: "⅙ bbl keg", package_type: "keg", keg_size: "sixth_bbl", units_per_case: null, pallet_fit: 20 };
  const withFits: OrderSnapshot = { ...orderConfirmedWholesale, lines: orderConfirmedWholesale.lines.map((l, i) => ({ ...l, skus: { name: l.skus!.name, formats: i < 2 ? sixtel : null } })) };

  it("adds every line's package into pallet units while the order can still change, and draws the block", () => {
    // 4 + 3 sixtels across two brands; the third line's format has no fit.
    const model = toOrderViewProps(withFits);
    expect(model.palletFit.map((g) => [g.label, g.text])).toEqual([["⅙ bbl kegs", "7 of 20"]]);
    const view = createElement(OrderView, { model });
    expect(helpTexts(view).Layers).toBe("How full each layer is, the way the brewery loads. A guide only.");
    const html = renderToStaticMarkup(view);
    expect(html).toContain("Layers");
    expect(html).toContain("7 of 20");
  });

  it("drops the block once the order has shipped or was cancelled, and when no format has a fit", () => {
    for (const status of ["shipped", "cancelled"] as const) expect(toOrderViewProps({ ...withFits, order: { ...withFits.order, status } }).palletFit).toEqual([]);
    expect(toOrderViewProps(orderConfirmedWholesale).palletFit).toEqual([]);
    expect(renderToStaticMarkup(createElement(OrderView, { model: toOrderViewProps(orderConfirmedWholesale) }))).not.toContain("Pallet fit");
  });
});

describe("Order view loop", () => {
  it("shows the shared pickup switch only when supplied, with its saved value, busy state and failure", () => {
    const model = toOrderViewProps(orderConfirmedWholesale);
    const read = renderToStaticMarkup(createElement(OrderView, { model }));
    expect(read).not.toContain('aria-label="Pickup"');
    const editable = renderToStaticMarkup(createElement(OrderView, { model, pickup: { value: true, busy: true, error: "Order is shipped" } }));
    expect(editable).toContain('aria-label="Pickup"');
    expect(editable).toContain('aria-checked="true"');
    expect(editable).toContain("disabled");
    expect(editable).toContain("Order is shipped");
    expect(editable).toContain("Invoiced when shipped, and never on a route");
  });

  it.each([true, false])("describes a pickup change to %s in order history", pickup => {
    const model = toOrderViewProps({
      ...orderConfirmedWholesale,
      events: [{ id: "pickup", event: "pickup_changed", actor: "staff", payload: { before: !pickup, pickup }, created_at: "2026-10-30T12:00:00Z" }],
    });
    expect(model.events[0]).toMatchObject({ event: "Pickup changed", detail: pickup ? "Delivery to pickup" : "Pickup to delivery" });
  });

  it("names what a date or PO change moved in order history, and blanks as the facts name them", () => {
    const detail = (payload: Record<string, unknown>) => toOrderViewProps({
      ...orderConfirmedWholesale,
      events: [{ id: "moved", event: "details_changed", actor: "staff", payload, created_at: "2026-10-30T12:00:00Z" }],
    }).events[0];
    expect(detail({ before: { requested_ship_date: "2026-11-02", po_number: "PO-1" }, requested_ship_date: "2026-11-09", po_number: "PO-1" }))
      .toMatchObject({ event: "Details changed", detail: "Requested ship date Nov 2, 2026 to Nov 9, 2026" });
    expect(detail({ before: { requested_ship_date: "2026-11-02", po_number: null }, requested_ship_date: null, po_number: "PO-2" }).detail)
      .toBe("Requested ship date Nov 2, 2026 to Not scheduled; Customer PO Not specified to PO-2");
    const kept = { requested_ship_date: "2026-11-02", po_number: "PO-1" };
    expect(detail({ before: { ...kept, ship_to: "Dock" }, ...kept, ship_to: "Cellar" }).detail).toBe("Ship-to Dock to Cellar");
    expect(detail({ before: { ...kept, note: "Call Jo" }, ...kept, note: "Use dock" }).detail).toBe("Note Call Jo to Use dock");
    expect(detail({ before: { ...kept, note: "Call Jo" }, ...kept, note: null }).detail).toBe("Note Call Jo to Not specified");
  });

  it("draws the date and PO edit beside Order details only when supplied", () => {
    const model = toOrderViewProps(orderConfirmedWholesale);
    expect(renderToStaticMarkup(createElement(OrderView, { model, detailsEdit: "Edit date and PO" }))).toContain("Edit date and PO");
    expect(renderToStaticMarkup(createElement(OrderView, { model }))).not.toContain("Edit date and PO");
  });

  it("offers refused-beer recovery only when a shipped wholesale order has refused quantities", () => {
    const refused: OrderSnapshot = { ...orderConfirmedWholesale, order: { ...orderConfirmedWholesale.order, status: "shipped" },
      lines: orderConfirmedWholesale.lines.map((line, index) => ({ ...line, qty_refused: index === 0 ? 2 : 0 })) };
    const model = toOrderViewProps(refused);
    expect(model.canReorderRefused).toBe(true);
    expect(toOrderViewProps({ ...refused, order: { ...refused.order, status: "confirmed" } }).canReorderRefused).toBe(false);
    expect(toOrderViewProps({ ...refused, lines: refused.lines.map(line => ({ ...line, qty_refused: 0 })) }).canReorderRefused).toBe(false);
    // Once reordered, the history names the draft and the verb is gone.
    const reordered = toOrderViewProps({ ...refused, events: [...refused.events,
      { id: "e9", event: "reorder_created", actor: "Ted", payload: { order_id: "o-2", order_no: 12 }, created_at: "2026-09-03T10:00:00.000Z" }] });
    expect(reordered.canReorderRefused).toBe(false);
    expect(reordered.events.at(-1)).toMatchObject({ event: "Reorder created", detail: "ORD-0012" });
  });

  it("shows every buyer confirmation outcome, with acceptance distinct from inbox delivery", () => {
    const emailStatuses: OrderSnapshot["emailStatuses"] = [
      { state: "pending", last_error: null },
      { state: "pending", last_error: "provider_uncertain" },
      { state: "pending", last_error: "provider_uncertain" },
      { state: "sending", last_error: null },
      { state: "accepted", last_error: null },
      { state: "blocked", last_error: "provider_rejected" },
      { state: "blocked", last_error: "retry_window_expired" },
      { state: "blocked", last_error: "no_recipient" },
      { state: "suppressed", last_error: "recipient_changed" },
    ];
    const model = toOrderViewProps({ ...orderConfirmedWholesale, emailStatuses });
    const value = model.facts.find(fact => fact.label === "Confirmation email")?.value;
    expect(value).toBe("1 × Queued · 2 × Retry pending: provider outcome uncertain · 1 × Sending · 1 × Accepted by provider (not proof of inbox delivery) · 1 × Blocked: provider rejected the email · 1 × Blocked: retry window expired; investigate before resending · 1 × Blocked: no linked portal buyer · 1 × Suppressed: buyer removed or email changed");
    const html = renderToStaticMarkup(createElement(OrderView, { model }));
    expect(html).toContain("Confirmation email");
    expect(html).toContain("2 × Retry pending");
    expect(html).toContain("Blocked: retry window expired");
  });

  it("warns on an open order when MGR gave up on a confirmation email, not when the customer has no portal buyer", () => {
    type Email = NonNullable<OrderSnapshot["emailStatuses"]>[number];
    const html = (last_error: string, status: "confirmed" | "picked" | "shipped" | "cancelled" = "confirmed", state: Email["state"] = "blocked") =>
      renderToStaticMarkup(createElement(OrderView, { model: toOrderViewProps({ ...orderConfirmedWholesale,
        order: { ...orderConfirmedWholesale.order, status }, emailStatuses: [{ state: "accepted", last_error: null }, { state, last_error }] }) }));
    const warning = "then tell the buyer the order is confirmed";
    for (const reason of ["provider_rejected", "retry_window_expired"]) {
      expect(html(reason)).toContain(warning);
      expect(html(reason, "picked")).toContain(warning);
      expect(html(reason, "shipped")).not.toContain(warning);
      expect(html(reason, "cancelled")).not.toContain(warning);
    }
    expect(html("no_recipient")).not.toContain(warning);
    expect(html("provider_uncertain", "confirmed", "pending")).not.toContain(warning);
    expect(html("recipient_changed", "confirmed", "suppressed")).not.toContain(warning);
    expect(html("order_cancelled", "cancelled", "suppressed")).toContain("Suppressed: order was cancelled first");
  });

  it("distinguishes no recorded confirmation from unauthorized diagnostics and internal transfers", () => {
    expect(toOrderViewProps({ ...orderConfirmedWholesale, emailStatuses: [] }).facts)
      .toContainEqual({ label: "Confirmation email", value: "No confirmation email recorded", wide: true });
    const hidden = toOrderViewProps({ ...orderConfirmedWholesale, emailStatuses: undefined });
    expect(renderToStaticMarkup(createElement(OrderView, { model: hidden }))).not.toContain("Confirmation email");
    const transfer = toOrderViewProps({ ...orderConfirmedWholesale, order: { ...orderConfirmedWholesale.order, kind: "taproom_transfer" }, emailStatuses: [] });
    expect(transfer.facts.some(fact => fact.label === "Confirmation email")).toBe(false);
  });

  it("draws Ordered as the shared number field, plus Reason, when lines can be adjusted in place", () => {
    const model = toOrderViewProps(orderConfirmedWholesale);
    const read = renderToStaticMarkup(createElement(OrderView, { model }));
    expect(read).not.toMatch(/aria-label="Decrease/);
    const key = model.lines[0].key;
    const edit = renderToStaticMarkup(createElement(OrderView, { model, quantities: { [key]: "7" }, onQuantity: () => {}, reason: "", onReason: () => {} }));
    // Desktop table and phone list each draw one field per line.
    expect(edit.match(/aria-label="Decrease /g)).toHaveLength(model.lines.length * 2);
    expect(edit).toMatch(/value="7"/);
    expect(edit).toMatch(/Reason/);
    expect(renderToStaticMarkup(createElement(OrderView, { model, lineActions: "WARNINGS" }))).toContain("WARNINGS");
  });

  it("asks for a reason code and a note when a confirmed order's lines change", () => {
    const model = toOrderViewProps(orderConfirmedWholesale);
    const edit = renderToStaticMarkup(createElement(OrderView, { model, quantities: {}, onQuantity: () => {}, reason: "", onReason: () => {}, reasonCode: "damaged", onReasonCode: () => {} }));
    expect(edit).toMatch(/>Reason</);
    expect(edit).toMatch(/>Damaged</);
    expect(edit).toMatch(/>Note</);
  });

  it("adds and removes lines in place: ✕ on each line, Add line, and an added line's SKU picker (#1503)", () => {
    const model = toOrderViewProps(orderConfirmedWholesale);
    const lineEdit = { skus: [{ id: "new-sku", label: "Pils · case" }], added: [{ key: "n1", skuId: "" }] };
    const html = renderToStaticMarkup(createElement(OrderView, { model, quantities: { n1: "4" }, onQuantity: () => {}, lineEdit }));
    // Saved and added lines, each once in the desk table and once in the phone list.
    expect(html.match(/aria-label="Remove [^"]+"/g)).toHaveLength((model.lines.length + 1) * 2);
    expect(html).toMatch(/>Add line</);
    expect(html.match(/Select SKU/g)?.length).toBeGreaterThanOrEqual(2);
    expect(html).toMatch(/value="4"/);
    expect(html).toContain(`${model.lines.length + 1} lines`);
    // A single line cannot be removed: the order keeps at least one.
    const one = { ...model, lines: model.lines.slice(0, 1) };
    expect(renderToStaticMarkup(createElement(OrderView, { model: one, onQuantity: () => {}, lineEdit: { skus: [], added: [] } }))).not.toMatch(/aria-label="Remove /);
    expect(renderToStaticMarkup(createElement(OrderView, { model }))).not.toMatch(/Add line|aria-label="Remove /);
  });

  it("shows an added line's price, stock and amount in the table and the phone list (#2875)", () => {
    const line = { key: "n1", skuId: "new-sku", detail: "$48.00 each · 4 available across all locations", amount: "$96.00" };
    const html = renderToStaticMarkup(createElement(OrderView, { model: toOrderViewProps(orderConfirmedWholesale), quantities: { n1: "2" }, onQuantity: () => {},
      lineEdit: { skus: [{ id: "new-sku", label: "Pils · case" }], added: [line] } }));
    expect(html.split(line.detail)).toHaveLength(3);
    expect(html.split(">$96.00<")).toHaveLength(3);
  });

  it("draws lineActions without a Reason, for the saved-lines ATP warnings (#1503)", () => {
    const html = renderToStaticMarkup(createElement(OrderView, { model: toOrderViewProps(orderConfirmedWholesale), lineActions: "LINES SAVED" }));
    expect(html).toContain("LINES SAVED");
    expect(html).not.toMatch(/>Reason</);
  });

  it("names who made each history entry: staff by name, a portal buyer by email", () => {
    const events = [
      { id: "e1", event: "submitted", actor: "buyer-id", payload: {}, created_at: "2026-10-16T13:02:00.000Z" },
      { id: "e2", event: "lines_adjusted", actor: "staff-id", payload: { before: {}, lines: [], reason: "call" }, created_at: "2026-10-16T13:04:00.000Z" },
      { id: "e3", event: "confirmed", actor: "gone-id", payload: {}, created_at: "2026-10-16T13:05:00.000Z" },
    ];
    const model = toOrderViewProps({ ...orderPickedRestock, events, actorNames: { "buyer-id": "buyer@bar.com", "staff-id": "Ted Brewer" } });
    expect(model.events.map((e) => e.by)).toEqual(["buyer@bar.com", "Ted Brewer", "a user not on the team"]);
    expect(renderToStaticMarkup(createElement(OrderView, { model }))).toContain("Lines adjusted by Ted Brewer");
  });

  it.each([null, "", "   ", "\t\n"])("names an absent Customer PO %j", po_number => {
    const model = toOrderViewProps({ ...orderPickedRestock, order: { ...orderPickedRestock.order, po_number } });
    expect(model.facts).toContainEqual({ label: "Customer PO", value: "Not specified" });
  });

  it.each(["", "   ", "\t\n", "\u00a0\u2003"])("omits the separator for a historical blank cancellation reason %j", reason => {
    const model = toOrderViewProps({
      ...orderPickedRestock,
      events: [{ id: "cancelled", event: "cancelled", actor: "staff", payload: { reason }, created_at: "2026-10-25T12:00:00.000Z" }],
      actorNames: { staff: "QA Staff" },
    });
    expect(model.events[0].detail).toBe("");
    const markup = renderToStaticMarkup(createElement(OrderView, { model }));
    expect(markup).toContain("Cancelled by QA Staff");
    expect(markup).not.toContain(" · </span>");
  });

  it("maps the shared fixture through the adapter", () => {
    const model = toOrderViewProps(orderPickedRestock);
    expect(model.title).toBe("ORD-0229");
    expect(model.customer).toBe("Al’s Bar");
    expect(model.kind).toBe("Wholesale");
    expect(model.currentState).toBe("Picked · restock pending");
    expect(model.next).toBe("Next: Put back");
    expect(model.facts).toContainEqual({ label: "Customer PO", value: "4471" });
    expect(model.facts).toContainEqual({ label: "Fulfillment source", value: "Warehouse" });
    expect(model.facts).toContainEqual({ label: "Ship-to", value: "Main · Columbus, OH" });
    // The orders list says "Not scheduled" for the same missing date; the page agrees.
    expect(model.facts).toContainEqual({ label: "Requested ship date", value: "Not scheduled" });
    expect(model.putBackHref).toBe("#");
    expect(model.lines[0]).toMatchObject({ ordered: "4", picked: "4", shipped: "Not recorded", atp: "11", unitPrice: "$150.00", amount: "$600.00" });
    // get_order asks the atp view for every line's SKU, so a SKU it has no row for has none available.
    expect(model.lines[1]).toMatchObject({ atp: "0", warning: "Picked 10, more than ordered" });
    expect(model.events.at(-1)).toMatchObject({ event: "Lines adjusted", detail: "Pils · 16 oz case 10 to Pils · 16 oz case 7 (customer cut)" });
  });

  it.each(["", "   ", "\t\r\n", "\u00a0\u2003"])("omits empty parentheses for historical adjustment reason %j", reason => {
    const events = orderPickedRestock.events.map(event => event.event === "lines_adjusted"
      ? { ...event, payload: { ...event.payload, reason } } : event);
    expect(toOrderViewProps({ ...orderPickedRestock, events }).events.at(-1)?.detail)
      .toBe("Pils · 16 oz case 10 to Pils · 16 oz case 7");
  });

  it("trims historical padded adjustment reasons for display", () => {
    const events = orderPickedRestock.events.map(event => event.event === "lines_adjusted"
      ? { ...event, payload: { ...event.payload, reason: " \tcustomer cut\n " } } : event);
    expect(toOrderViewProps({ ...orderPickedRestock, events }).events.at(-1)?.detail)
      .toBe("Pils · 16 oz case 10 to Pils · 16 oz case 7 (customer cut)");
  });

  it("names a SKU the order no longer has from the names get_order returns for its history", () => {
    const events = orderPickedRestock.events.map(event => event.event === "lines_adjusted"
      ? { ...event, payload: { ...event.payload, before: { gone: 5 } } } : event);
    const eventSkus = [{ id: "gone", name: "Old", brands: { name: "Stout" }, formats: { name: "Sixtel" } }];
    expect(toOrderViewProps({ ...orderPickedRestock, events, eventSkus }).events.at(-1)?.detail).toMatch(/^Stout · Sixtel 5 to /);
  });

  it("names a change after confirm by its reason code, then its note", () => {
    const detail = (payload: Record<string, unknown>) => toOrderViewProps({ ...orderPickedRestock, events: orderPickedRestock.events.map(event => event.event === "lines_adjusted"
      ? { ...event, payload: { ...event.payload, ...payload } } : event) }).events.at(-1)?.detail;
    expect(detail({ reason_code: "damaged", reason: null })).toBe("Pils · 16 oz case 10 to Pils · 16 oz case 7 (Damaged)");
    expect(detail({ reason_code: "other", reason: "Forklift" })).toBe("Pils · 16 oz case 10 to Pils · 16 oz case 7 (Other: Forklift)");
  });

  it("preserves negative availability and flags the line", () => {
    const line = orderConfirmedWholesale.lines[0];
    const model = toOrderViewProps({
      ...orderConfirmedWholesale,
      lines: [line],
      atp: [{ sku_id: line.sku_id, qty: -2 }],
    });
    expect(model.lines[0].atp).toBe("-2");
    expect(model.lines[0].warning).toBeTruthy();
  });

  it("names a shipped order by its delivery stop, and the page passes the stop's outcome (#1483)", () => {
    const shipped = { ...orderPickedRestock.order, status: "shipped" as const, needs_restock: false };
    const delivered = toOrderViewProps({ ...orderPickedRestock, order: shipped, deliveryOutcome: "delivered" });
    expect([delivered.currentState, delivered.next]).toEqual(["Delivered", "Next: None"]);
    const open = toOrderViewProps({ ...orderPickedRestock, order: shipped, deliveryOutcome: null });
    expect([open.currentState, open.next]).toEqual(["Shipped", "Next: Delivered or returned"]);
    expect(readFileSync(PAGE, "utf8")).toMatch(/deliveryOutcome: shipment\?\.deliveries\[0\]\?\.outcome \?\? null/);
  });

  it("prints the requested ship date in the one date format (#991)", () => {
    const model = toOrderViewProps({ ...orderPickedRestock, order: { ...orderPickedRestock.order, requested_ship_date: "2026-09-14" } });
    expect(model.facts).toContainEqual({ label: "Requested ship date", value: "Sep 14, 2026" });
  });

  it("lists keg charges: each deposit, and the one-way fee per one-way keg line (frozen at submit)", () => {
    const lines = orderPickedRestock.lines.map((l) => l.id === "l-stout" ? { ...l, one_way_fee_cents: 1000 } : l);
    const deposits = [{ order_line_id: "l-hazy", description: "Example Brewing kegs deposit", qty_ordered: 4, unit_price_cents: 3000, amount_cents: 12000 }];
    const model = toOrderViewProps({ ...orderPickedRestock, lines, deposits });
    expect(model.kegCharges).toEqual([
      { key: "deposit-l-hazy", name: "Example Brewing kegs deposit · Hazy IPA · ½ bbl keg", detail: "4 × $30.00 · captured on the order", amount: "$120.00" },
      { key: "fee-l-stout", name: "One-way keg fee · Stout · ⅙ bbl keg", detail: "2 × $10.00 · captured on the order", amount: "$20.00" },
    ]);
    expect(toOrderViewProps({ ...orderPickedRestock, lines: orderPickedRestock.lines.map(l => ({ ...l, one_way_fee_cents: null })), deposits: [] }).kegCharges).toEqual([]);
    const html = renderToStaticMarkup(createElement(OrderView, { model, footer: null }));
    expect(html).toContain("Keg charges");
    expect(html).toContain("One-way keg fee");
  });

  it("shows a line's shortage reason to staff (#624)", () => {
    const lines = orderPickedRestock.lines.map((l) => l.id === "l-pils" ? { ...l, short_reason: "one case crushed" } : l);
    const model = toOrderViewProps({ ...orderPickedRestock, lines });
    expect(model.lines[1]?.shortReason).toBe("one case crushed");
    expect(model.lines[0]?.shortReason).toBeUndefined();
    expect(renderToStaticMarkup(createElement(OrderView, { model }))).toContain("Short: one case crushed");
  });

  it("marks an order changed after pick (#811) and draws nothing when it was not", () => {
    const changed = { ...orderPickedRestock, order: { ...orderPickedRestock.order, status: "confirmed" as const, needs_restock: false, repick_since: "2026-09-02T14:00:00.000Z" } };
    const model = toOrderViewProps(changed);
    expect(model.repickNote).toMatch(/^Changed after pick/);
    const html = renderToStaticMarkup(createElement(OrderView, { model }));
    expect(html).toContain("changed after pick");
    expect(html).toContain("the rest is already staged");
    expect(toOrderViewProps(orderPickedRestock).repickNote).toBeUndefined();
    expect(renderToStaticMarkup(createElement(OrderView, { model: toOrderViewProps(orderPickedRestock) }))).not.toContain("changed after pick");
  });

  it("names a foreign ship-to's country and never prints a missing part as null", () => {
    const jp = { ...orderPickedRestock, order: { ...orderPickedRestock.order, ship_tos: { label: "Main", country: "JP", city: null, state: null } } };
    expect(toOrderViewProps(jp).facts).toContainEqual({ label: "Ship-to", value: "Main · Japan" });
    expect(JSON.stringify(toOrderViewProps(jp))).not.toContain("null");
  });

  it("says Pickup on a pickup order and nothing otherwise", () => {
    const pickup = { ...orderPickedRestock, order: { ...orderPickedRestock.order, pickup: true } };
    expect(toOrderViewProps(pickup).facts).toContainEqual({ label: "Ship-to", value: "Pickup" });
    expect(renderToStaticMarkup(createElement(OrderView, { model: toOrderViewProps(pickup) }))).toContain("Pickup");
    expect(renderToStaticMarkup(createElement(OrderView, { model: toOrderViewProps(orderPickedRestock) }))).not.toContain("Pickup");
  });

  it("a cancelled order that was changed after pick carries no re-pick note (#811)", () => {
    const cancelled = { ...orderPickedRestock, order: { ...orderPickedRestock.order, status: "cancelled" as const, repick_since: "2026-09-02T14:00:00.000Z" } };
    expect(toOrderViewProps(cancelled).repickNote).toBeUndefined();
  });

  describe("Cost line (#810 PR2)", () => {
    const shipped = { ...orderPickedRestock, order: { ...orderPickedRestock.order, status: "shipped" as const, needs_restock: false } };
    const costLine = (cogs?: OrderCogs, snapshot: OrderSnapshot = shipped) =>
      toOrderViewProps({ ...snapshot, cogs }).costLine;

    it("shows cost and margin on a shipped order", () => {
      expect(costLine({ cost_cents: 150000, revenue_cents: 360000, uncosted_qty: 0, margin_pct: 58.3, has_sale_movements: true })).toBe("$1,500.00 · margin 58.3%");
      const html = renderToStaticMarkup(createElement(OrderView, { model: toOrderViewProps({ ...shipped, cogs: { cost_cents: 150000, revenue_cents: 360000, uncosted_qty: 0, margin_pct: 58.3, has_sale_movements: true } }) }));
      expect(html).toContain("$1,500.00 · margin 58.3%");
    });

    it.each([[1, "1 unit"], [2, "2 units"], [1.5, "1.5 units"]] as const)("withholds the margin and names %s uncosted units (#1382)", (uncosted_qty, label) => {
      const line = costLine({ cost_cents: 1000, revenue_cents: 24000, uncosted_qty, margin_pct: null, has_sale_movements: true });
      expect(line).toContain("$10.00");
      expect(line).toMatch(new RegExp(`\\b${label.replace(".", "\\.")}\\b`));
      expect(line).toMatch(/margin.*withheld/i);
    });

    it("says no shipped stock was recorded only when sale movements are absent", () => {
      expect(costLine({ cost_cents: 0, revenue_cents: 0, uncosted_qty: 0, margin_pct: null, has_sale_movements: false })).toBe("No shipped stock recorded");
    });

    it("shows zero net cost, not missing stock, after a full return or a zero-cost zero-price shipment", () => {
      expect(costLine({ cost_cents: 0, revenue_cents: 0, uncosted_qty: 0, margin_pct: null, has_sale_movements: true })).toBe("$0.00");
    });

    it("names uncosted stock even when a real shipment has zero revenue and cost", () => {
      expect(costLine({ cost_cents: 0, revenue_cents: 0, uncosted_qty: 2, margin_pct: null, has_sale_movements: true })).toBe("$0.00 · 2 units without cost, margin withheld");
    });

    it("shows cost without a margin for a zero-price shipment and a true zero cost with a margin when there is revenue", () => {
      expect(costLine({ cost_cents: 1000, revenue_cents: 0, uncosted_qty: 0, margin_pct: null, has_sale_movements: true })).toBe("$10.00");
      expect(costLine({ cost_cents: 0, revenue_cents: 24000, uncosted_qty: 0, margin_pct: 100, has_sale_movements: true })).toBe("$0.00 · margin 100%");
    });

    it("does not display sale cost or margin on a completed taproom transfer, even if supplied", () => {
      const transfer: OrderSnapshot = { ...shipped, order: { ...shipped.order, kind: "taproom_transfer" },
        cogs: { cost_cents: 0, revenue_cents: 0, uncosted_qty: 0, margin_pct: null, has_sale_movements: false } };
      const model = toOrderViewProps(transfer);
      expect(model.costLine).toBeUndefined();
      expect(renderToStaticMarkup(createElement(OrderView, { model }))).not.toContain("Cost and margin");
    });

    it("names the day a shipped order shipped, in the brewery's time zone", () => {
      const model = toOrderViewProps({ ...shipped, timeZone: "America/New_York", order: { ...shipped.order, shipped_at: "2026-11-12T02:30:00Z" } });
      expect(model.facts).toContainEqual({ label: "Shipped", value: "Nov 11, 2026" });
      expect(toOrderViewProps(orderPickedRestock).facts.map(f => f.label)).not.toContain("Shipped");
    });

    it("draws nothing without get_order_cogs data or before the order ships", () => {
      expect(costLine(undefined)).toBeUndefined();
      expect(costLine({ cost_cents: 1000, revenue_cents: 24000, uncosted_qty: 0, margin_pct: 95.8, has_sale_movements: true }, orderPickedRestock)).toBeUndefined();
      expect(renderToStaticMarkup(createElement(OrderView, { model: toOrderViewProps(shipped) }))).not.toContain("margin");
    });

    it("the live page asks only roles that may run get_order_cogs", () => {
      expect(readFileSync(PAGE, "utf8")).toMatch(/canRun\(ctx, "get_order_cogs"\)/);
    });
  });

  it("a confirmed order with staged beer still offers Put back (#811)", () => {
    const mixed = { ...orderPickedRestock, order: { ...orderPickedRestock.order, status: "confirmed" as const, repick_since: "2026-09-02T14:00:00.000Z" } };
    const model = toOrderViewProps(mixed);
    expect(model.putBackHref).toBe("#");
    expect(model.next).toBe("Next: Put back");
  });

  it("a cancelled order holding staged beer offers Put back on its own page", () => {
    const cancelled = { ...orderPickedRestock, order: { ...orderPickedRestock.order, status: "cancelled" as const } };
    const model = toOrderViewProps(cancelled);
    expect(model.putBackHref).toBe("#");
    expect(model.next).toBe("Next: Put back");
  });


  it("shows in-place editing verbs and restock copy", () => {
    const html = renderToStaticMarkup(createElement(OrderView, {
      model: toOrderViewProps(orderPickedRestock),
      lineEdit: { skus: [], added: [] },
      actions: createElement("a", { href: `/orders/${orderPickedRestock.order.id}/ship` }, "Ship"),
    }));
    expect(html).toMatch(/>Add line</);
    // Lines add and remove in place (#1503): one ✕ per line in the desktop table and again in the phone list.
    expect(html.match(/aria-label="Remove [^"]+"/g)).toHaveLength(6);
    expect(html).not.toMatch(/>Adjust</);
    expect(html).toMatch(/ORD-0229/);
    expect(html).toMatch(/Picked · restock pending/);
    expect(html).toMatch(/>Ship</);
    expect(html).not.toMatch(/Cancel order/);
  });

  it("the live Order page mounts OrderView via the adapter, with no second E.* tree", () => {
    // page.tsx adapts get_order; order-lines-form.tsx mounts the drawing with in-place quantities.
    const src = readFileSync(PAGE, "utf8");
    const form = readFileSync("app/(app)/orders/[id]/order-lines-form.tsx", "utf8");
    expect(src).toMatch(/from "@\/lib\/mgr\/order-view"/);
    expect(src).toMatch(/<OrderLinesForm\b/);
    // An added line offers what New order offers, filtered in the query (#1503).
    expect(src).toMatch(/runCommand\("list_skus", order\.kind === "wholesale" \? \{ saleChannelId: order\.sale_channel_id \} : \{ active: true \}/);
    expect(form).toMatch(/from "@\/components\/mgr\/views\/order"/);
    expect(form).toMatch(/<OrderView\b/);
    for (const file of [src, form]) {
      expect(file).not.toMatch(/from "@\/components\/mgr\/e"/);
      expect(file).not.toMatch(/\bE\.(back|row|ttl|fld|act|tape|btn)\b/);
    }
  });

  describe("line columns follow the order's state (#1506)", () => {
    const at = (status: OrderSnapshot["order"]["status"], lines: OrderSnapshot["lines"] = orderPickedRestock.lines.map(l => ({ ...l, qty_picked: null })), atp = [{ sku_id: orderPickedRestock.lines[0]!.sku_id, qty: -2 }]) =>
      toOrderViewProps({ ...orderPickedRestock, order: { ...orderPickedRestock.order, status, needs_restock: false }, lines, atp });
    const labels = (model: ReturnType<typeof toOrderViewProps>) => model.columns.map(([label]) => label);
    const picked = orderPickedRestock.lines;
    const shipped = picked.map(l => ({ ...l, qty_shipped: l.qty_picked }));

    it("shows Picked and Shipped only once a line records them", () => {
      expect(labels(at("draft"))).toEqual(["Ordered", "Unit price"]);
      expect(labels(at("submitted"))).toEqual(["Ordered", "Available (all locations)", "Unit price"]);
      expect(labels(at("confirmed"))).toEqual(["Ordered", "Available (all locations)", "Unit price"]);
      expect(labels(at("picked", picked))).toEqual(["Ordered", "Picked", "Unit price"]);
      expect(labels(at("shipped", shipped))).toEqual(["Ordered", "Picked", "Shipped", "Unit price"]);
    });

    it("keeps Picked on a confirmed order re-opened after its pick, and on one cancelled after it", () => {
      expect(labels(at("confirmed", picked))).toEqual(["Ordered", "Picked", "Available (all locations)", "Unit price"]);
      expect(labels(at("cancelled", picked))).toEqual(["Ordered", "Picked", "Unit price"]);
    });

    it("flags availability below zero only while the order is submitted or confirmed", () => {
      expect(at("submitted").lines[0]?.warning).toBe("Available is below zero");
      expect(at("confirmed").lines[0]?.warning).toBe("Available is below zero");
      for (const model of [at("draft"), at("picked", picked), at("shipped", shipped), at("cancelled")]) {
        expect(model.lines.map(l => l.warning)).not.toContain("Available is below zero");
      }
    });

    it("draws the phone records from the same columns, without standing legends", () => {
      const out = renderToStaticMarkup(createElement(OrderView, { model: at("shipped", shipped), footer: null }));
      expect(out).not.toContain("Available (all locations)");
      expect(out).toMatch(/<dt[^>]*>Shipped<\/dt>/);
      expect(out).not.toContain("Not supplied does not mean zero");
      const draft = renderToStaticMarkup(createElement(OrderView, { model: at("draft") }));
      expect(draft).not.toMatch(/<(th|dt)\b[^>]*>(Picked|Shipped)</);
      expect(draft).not.toContain("Not recorded");
      expect(draft).not.toContain("Cancellation requires a reason and confirmation.");
    });
  });

  describe("Price summary (#976)", () => {
    const html = (snapshot: OrderSnapshot) => renderToStaticMarkup(createElement(OrderView, { model: toOrderViewProps(snapshot), footer: null }));

    it("rounds each line to the nearest cent, half up, in integer cents", () => {
      expect(orderLineCents(0.5, 1)).toBe(1);
      expect(orderLineCents(1.15, 50)).toBe(58); // 1.15 * 50 is 57.4999… in binary floating point
      expect(orderLineCents(0.33, 150)).toBe(50);
      expect(orderLineCents(4, 12500)).toBe(50000);
      expect(orderLineCents(2.5, 0)).toBe(0);
    });

    it("sums the rounded lines, so two half-cent lines make 2 cents", () => {
      const lines = [0, 1].map((n) => ({ ...orderConfirmedWholesale.lines[0]!, id: `half-${n}`, sku_id: `sku-${n}`, qty_ordered: 0.5, unit_price_cents: 1, one_way_fee_cents: null }));
      const model = toOrderViewProps({ ...orderConfirmedWholesale, lines, deposits: [] });
      expect(model.lines.map((l) => l.amount)).toEqual(["$0.01", "$0.01"]);
      expect(model.summary.rows[0]).toEqual({ label: "Ordered items", value: "$0.02" });
      expect(model.summary.total?.value).toBe("$0.02");
    });

    it("a confirmed wholesale order adds items, frozen deposits and per-unit fees before tax", () => {
      const model = toOrderViewProps(orderConfirmedWholesale);
      expect(model.lines.map((l) => l.amount)).toEqual(["$500.00", "$240.00", "$288.00"]);
      expect(model.summary.rows).toEqual([
        { label: "Ordered items", value: "$1,028.00" },
        { label: "Returnable keg deposits", value: "$120.00" },
        { label: "One-way keg fees", value: "$24.00" },
      ]);
      expect(model.summary.total).toEqual({ label: "Order amount · before tax", value: "$1,172.00" });
      expect(model.summary.note).toBe("Not an invoice. The invoiced amount can differ.");
      expect(html(orderConfirmedWholesale).match(/\$1,172\.00/g)).toHaveLength(1);
    });

    it("leaves out a keg charge row that comes to $0", () => {
      const lines = orderConfirmedWholesale.lines.map((l) => ({ ...l, one_way_fee_cents: null }));
      const { summary } = toOrderViewProps({ ...orderConfirmedWholesale, lines, deposits: [] });
      expect(summary.rows).toEqual([{ label: "Ordered items", value: "$1,028.00" }]);
      expect(summary.total?.value).toBe("$1,028.00");
    });

    it("uses each deposit's frozen amount_cents verbatim", () => {
      const deposits = orderConfirmedWholesale.deposits!.map((d) => ({ ...d, amount_cents: 11999 }));
      expect(toOrderViewProps({ ...orderConfirmedWholesale, deposits }).summary.rows[1]?.value).toBe("$119.99");
    });

    it("a draft is an items estimate; deposits and fees are not finalized", () => {
      const draft = { ...orderConfirmedWholesale, order: { ...orderConfirmedWholesale.order, status: "draft" as const }, deposits: [] };
      const { summary } = toOrderViewProps(draft);
      expect(summary.total).toEqual({ label: "Items estimate", value: "$1,028.00" });
      expect(summary.rows).toEqual([{ label: "Keg deposits and fees", value: "Not finalized until submission" }]);
      expect(summary.note).toBe("Prices and one-way keg fees are from the last save.");
      expect(html(draft)).not.toContain("Order amount");
    });

    it("withholds the total while a charge collection was not supplied", () => {
      const noDeposits = { ...orderConfirmedWholesale, deposits: undefined };
      const noFees = { ...orderConfirmedWholesale, lines: orderConfirmedWholesale.lines.map((l) => ({ ...l, one_way_fee_cents: undefined })) };
      for (const snapshot of [noDeposits, noFees]) {
        const { summary } = toOrderViewProps(snapshot);
        expect(summary.total).toBeUndefined();
        expect(summary.rows).toEqual([{ label: "Ordered items", value: "$1,028.00" }]);
        expect(summary.note).toBe("Order amount unavailable: complete charge and line data required.");
      }
    });

    it("a shipped order keeps the ordered basis and says it is not the invoiced amount", () => {
      const shipped = { ...orderConfirmedWholesale, order: { ...orderConfirmedWholesale.order, status: "shipped" as const } };
      const { summary } = toOrderViewProps(shipped);
      expect(summary.total).toEqual({ label: "Order amount · before tax", value: "$1,172.00" });
      // The invoice bills what shipped. One written at delivery leaves out refused beer; one issued at shipment bills it until Return and credit.
      expect(summary.note).toBe("What was ordered. The invoiced amount can differ.");
    });

    it("submitted and picked orders carry the same before-tax total", () => {
      for (const status of ["submitted", "picked"] as const) {
        const { summary } = toOrderViewProps({ ...orderConfirmedWholesale, order: { ...orderConfirmedWholesale.order, status } });
        expect(summary.total).toEqual({ label: "Order amount · before tax", value: "$1,172.00" });
      }
    });

    it("withholds the total on a shipped or cancelled order without deposits, and a draft stays an estimate", () => {
      for (const status of ["shipped", "cancelled"] as const) {
        const { summary } = toOrderViewProps({ ...orderConfirmedWholesale, order: { ...orderConfirmedWholesale.order, status }, deposits: undefined });
        expect(summary.total).toBeUndefined();
        expect(summary.note).toBe("Order amount unavailable: complete charge and line data required.");
      }
      const draft = toOrderViewProps({ ...orderConfirmedWholesale, order: { ...orderConfirmedWholesale.order, status: "draft" }, deposits: undefined });
      expect(draft.summary.total).toEqual({ label: "Items estimate", value: "$1,028.00" });
    });

    it("rounds a fractional fee line per unit: 1.15 × 50¢ is 58¢", () => {
      const lines = [{ ...orderConfirmedWholesale.lines[1]!, qty_ordered: 1.15, unit_price_cents: 0, one_way_fee_cents: 50 }];
      const model = toOrderViewProps({ ...orderConfirmedWholesale, lines, deposits: [] });
      expect(model.summary.rows[1]).toEqual({ label: "One-way keg fees", value: "$0.58" });
      expect(model.kegCharges[0]?.amount).toBe("$0.58");
      expect(model.summary.total?.value).toBe("$0.58");
    });

    it("a draft cancelled before submit stays an items estimate: its charges were never frozen", () => {
      const cancelledDraft = { ...orderConfirmedWholesale, order: { ...orderConfirmedWholesale.order, status: "cancelled" as const }, deposits: [],
        events: [{ id: "e1", event: "created", actor: "Ted", payload: {}, created_at: "2026-10-16T13:02:00.000Z" }, { id: "e2", event: "cancelled", actor: "Ted", payload: { reason: "dup" }, created_at: "2026-10-16T13:04:00.000Z" }] };
      const { summary } = toOrderViewProps(cancelledDraft);
      expect(summary.total).toEqual({ label: "Items estimate", value: "$1,028.00" });
      expect(summary.rows).toEqual([{ label: "Keg deposits and fees", value: "Not finalized until submission" }]);
    });

    it("a cancelled order's amount is history, not an amount to collect", () => {
      const cancelled = { ...orderConfirmedWholesale, order: { ...orderConfirmedWholesale.order, status: "cancelled" as const } };
      const { summary } = toOrderViewProps(cancelled);
      expect(summary.total).toEqual({ label: "Cancelled order amount · before tax", value: "$1,172.00" });
      expect(summary.note).toBe("Not an amount to collect.");
    });

    it("a taproom transfer is not a customer charge", () => {
      const transfer = { ...orderConfirmedWholesale, order: { ...orderConfirmedWholesale.order, kind: "taproom_transfer" as const, customers: null, to_location: { name: "Main Taproom" }, ship_tos: null } };
      const model = toOrderViewProps(transfer);
      expect(model.customer).toBe("Taproom transfer to Main Taproom");
      expect(model.summary).toEqual({ rows: [], note: "Taproom transfer · not a customer charge. No invoice or balance due." });
      expect(html(transfer)).not.toMatch(/before tax|Items estimate/);
    });

    it("keeps 0 as 0, an unrecorded count as Not recorded, and a SKU with no availability row as 0", () => {
      const zero = { ...orderConfirmedWholesale, lines: [{ ...orderConfirmedWholesale.lines[1]!, qty_picked: 0, qty_shipped: 0 }] };
      expect(toOrderViewProps(zero).lines[0]).toMatchObject({ ordered: "3", picked: "0", shipped: "0", atp: "0" });
      expect(toOrderViewProps(orderConfirmedWholesale).lines[2]).toMatchObject({ picked: "Not recorded", shipped: "Not recorded", atp: "0" });
      expect(toOrderViewProps({ ...orderConfirmedWholesale, lines: [{ ...orderConfirmedWholesale.lines[0]!, qty_ordered: 2.25 }] }).lines[0]?.ordered).toBe("2.25");
    });

    it("draws a desktop table and labeled phone records from the same lines", () => {
      const out = html(orderConfirmedWholesale);
      for (const header of ["SKU", "Ordered", "Available (all locations)", "Unit price", "Line amount"]) expect(out).toContain(`>${header}<`);
      expect(out).toMatch(/<dt[^>]*>Line amount<\/dt>/);
      expect(out).toContain("Price summary");
      expect(out).toContain("3 lines");
    });
  });
});

describe("#1517 order ↔ invoice", () => {
  it("names a shipped order's invoice as a fact, linked on the live page", () => {
    const invoice = { id: "invoice-1", invoice_no: 2 };
    expect(toOrderViewProps({ ...orderPickedRestock, invoice, backHref: "/orders" }).facts).toContainEqual({ label: "Invoice", value: "INV-0002", href: "/invoices/invoice-1" });
    expect(toOrderViewProps({ ...orderPickedRestock, invoice }).facts).toContainEqual({ label: "Invoice", value: "INV-0002" });
    expect(toOrderViewProps({ ...orderPickedRestock, backHref: "/orders" }).facts.map((f) => f.label)).not.toContain("Invoice");
  });
  it("get_order reads the shipment's invoice, and the page passes it", () => {
    expect(readFileSync("lib/commands/orders.ts", "utf8")).toMatch(/from\("shipments"\)\.select\("\*, deliveries\(outcome\), invoices\(id, invoice_no\)"\)/);
    expect(readFileSync(PAGE, "utf8")).toMatch(/invoice: shipment\?\.invoices\[0\] \?\? null/);
  });
});

describe("order header channel", () => {
  it("names a wholesale order's sale channel, since the channel sets prices and the one-way keg fee", () => {
    const snap = { ...orderConfirmedWholesale, order: { ...orderConfirmedWholesale.order, sale_channels: { name: "Export" } } };
    expect(toOrderViewProps(snap).kind).toBe("Export");
  });

  it("falls back to Wholesale when the read carries no channel", () => {
    expect(toOrderViewProps(orderConfirmedWholesale).kind).toBe("Wholesale");
  });
});

describe("ordered line names", () => {
  it("names a line by its brand then its format, with the brand's alias apart", () => {
    const [first, ...rest] = orderConfirmedWholesale.lines;
    const lines = [{ ...first, skus: { name: "Animal #33 · Case", brands: { name: "White Lion", alias: "Animal #33" }, formats: { name: "Case" } } }, ...rest];
    const model = toOrderViewProps({ ...orderConfirmedWholesale, lines });
    expect(model.lines[0]).toMatchObject({ name: "White Lion · Case", alias: "Animal #33" });
    // The alias sits muted on its own line under the brand and format.
    expect(renderToStaticMarkup(createElement(OrderView, { model }))).toContain('<span class="flex flex-col"><span>White Lion · Case</span><span class="text-xs font-normal text-muted-foreground">Animal #33</span></span>');
  });

  it("keeps the SKU name when the read carries no brand and format", () => {
    const [first] = orderConfirmedWholesale.lines;
    expect(toOrderViewProps(orderConfirmedWholesale).lines.find(l => l.key === first.id)?.name).toBe(first.skus?.name);
  });
});

describe("Order page quantity correction", () => {
  it("draws an edited Ordered quantity's correction under its field, on desk and phone", () => {
    const model = toOrderViewProps(orderConfirmedWholesale);
    const key = model.lines[0]!.key;
    const html = renderToStaticMarkup(createElement(OrderView, { model, quantities: { [key]: "-3" }, quantityErrors: { [key]: "Enter a quantity above zero." }, onQuantity: () => {} }));
    // The table (desk) and the list (phone) each draw the field.
    expect(html.match(/Enter a quantity above zero\./g)).toHaveLength(2);
  });
});

it("previews incremental availability and half-up cents while the price summary stays saved", () => {
  const line = { ...orderConfirmedWholesale.lines[0], qty_ordered: 1, qty_picked: null, unit_price_cents: 50 };
  const model = toOrderViewProps({ ...orderConfirmedWholesale, lines: [line], atp: [{ sku_id: line.sku_id, qty: 0.1 }] });
  const preview = (qty: string, error?: string) => previewOrderLines(model, { qtys: { [line.id]: qty }, qtyErrors: error ? { [line.id]: error } : {}, removed: [] });
  const shortage = preview("1.15");
  expect(shortage.lines[0]).toMatchObject({ atp: "-0.05", amount: "$0.58", warning: "Available is below zero" });
  expect(shortage.summary.rows).toEqual(model.summary.rows);
  expect(shortage.summary.note).toContain("From the last save");
  expect(preview("1.10").lines[0]).toMatchObject({ atp: "0", amount: "$0.55", warning: undefined });
  expect(preview("0.9").lines[0].atp).toBe("0.2");
  expect(preview("", "Enter a quantity above zero.").lines[0]).toEqual(model.lines[0]);
  expect(preview("3.456", "Enter at most two decimal places.").lines[0]).toEqual(model.lines[0]);
});

describe("changedOrderDetails", () => {
  const opened = { date: "2030-01-10", po: "PO-1", shipTo: "dock", note: "Call", openedDate: "2030-01-10", openedPo: "PO-1", openedShipTo: "dock", openedNote: "Call" };
  it("sends only the field that was changed, so the other keeps what is saved", () => {
    expect(changedOrderDetails({ ...opened, date: "2030-01-17" })).toEqual({ requestedShipDate: "2030-01-17" });
    expect(changedOrderDetails({ ...opened, po: "PO-2" })).toEqual({ poNumber: "PO-2" });
    expect(changedOrderDetails({ ...opened, shipTo: "cellar" })).toEqual({ shipToId: "cellar" });
    expect(changedOrderDetails({ ...opened, note: "Ring bell" })).toEqual({ note: "Ring bell" });
    expect(changedOrderDetails({ ...opened, note: "" })).toEqual({ note: "" });
    expect(changedOrderDetails(opened)).toEqual({});
  });
  it("clears a field that was emptied", () => {
    expect(changedOrderDetails({ ...opened, date: "", po: "" })).toEqual({ requestedShipDate: null, poNumber: "" });
  });
});

describe("printed order (#2874)", () => {
  const hiddenInPrint = readFileSync("app/globals.css", "utf8").match(/@media print \{\s*([^{]+)\{\s*display: none;/)?.[1].split(",").map((selector) => selector.trim());
  const html = renderToStaticMarkup(createElement(OrderView, {
    model: { ...toOrderViewProps(orderConfirmedWholesale), confirmHref: "/confirm" }, quantities: {}, onQuantity: () => {}, lineEdit: { skus: [], added: [] },
    detailsEdit: createElement(Button, null, "Edit"), footer: createElement(OrderCancelRow, null, createElement(CancelOrderButton)),
  }));

  it("hides the app bar by its role, so a page's own title block prints", () => {
    expect(hiddenInPrint).toEqual(expect.arrayContaining(['[role="banner"]', "nav", '[data-slot="sidebar"]']));
    expect(hiddenInPrint).not.toContain("header");
    expect(readFileSync("components/mgr/app-shell.tsx", "utf8")).toContain('<header role="banner"');
  });

  it("still hides the guide's two bars, by the names Fumadocs gives them", () => {
    const docs = (file: string) => readFileSync(`node_modules/fumadocs-ui/dist/layouts/docs/${file}`, "utf8");
    expect(hiddenInPrint).toEqual(expect.arrayContaining(["#nd-subnav", "[data-toc-popover]"]));
    expect(docs("slots/header.js")).toContain('id: "nd-subnav"');
    expect(docs("page/slots/toc.js")).toContain('"data-toc-popover": ""');
  });

  it("prints the number, status, customer and kind, without the order's buttons", () => {
    const [, title, verbs] = html.match(/<header[^>]*>([\s\S]*?)(<div class="[^"]*print:hidden[^"]*">[\s\S]*?)<\/header>/) ?? [];
    for (const text of ["ORD-", "Confirmed", orderConfirmedWholesale.order.customers!.name, "Wholesale"]) expect(title).toContain(text);
    expect(verbs).toContain("Review and confirm");
    expect(html).toMatch(/<button[^>]*print:hidden[^>]*>Add line</);
    expect(html).toMatch(/<div id="cancel-order" class="[^"]*print:hidden[^"]*">/);
    // A line's ✕, its − and +, and Edit beside Order details.
    expect(html.match(/<button[^>]*print:hidden[^>]*>✕</g)).toHaveLength(orderConfirmedWholesale.lines.length * 2);
    expect(html).toMatch(/<div class="[^"]*print:\[&amp;_button\]:hidden[^"]*">(?:(?!<\/div>)[\s\S])*aria-label="Decrease /);
    expect(html).toMatch(/<div class="[^"]*print:\[&amp;_button\]:hidden[^"]*"><h2 id="order-details"[^>]*>Order details<\/h2><button[^>]*>Edit</);
    // Every ⓘ on the order, by the marker HelpTip gives it: beside History, and beside Layers when there is a pallet fit.
    expect(html).toMatch(/^<div class="[^"]*print:\[&amp;_button\[data-help\]\]:hidden/);
    expect(html).toMatch(/<h2 id="order-history"[^>]*>History<\/h2><button[^>]*data-help/);
  });

  // Paper cannot show the switch as off, so a delivery order would say Pickup. Ship-to says it when it is one.
  it.each([true, false])("leaves the Pickup switch (%s) off paper", value => {
    const drawn = renderToStaticMarkup(createElement(OrderView, { model: toOrderViewProps(orderConfirmedWholesale), pickup: { value, busy: false, error: null, onChange: () => {} } }));
    expect(drawn).toMatch(/<div class="mt-4 print:hidden"><fieldset>(?:(?!<\/fieldset>)[\s\S])*Pickup/);
  });

  it.each([
    ["order", html, "Orders"],
    ["customer", renderToStaticMarkup(createElement(CustomerView, { model: toCustomerViewProps(customerRidgeline) })), "Customers"],
    ["brand", renderToStaticMarkup(createElement(BrandView, { model: toBrandViewProps(brandHazy) })), "Catalog"],
  ])("starts the %s with its name, not the link back to its list", (_record, drawn, list) => {
    const title = drawn.match(/<(?:header|div) class="[^"]*print:\[&amp;_:is\(a,button\)\]:hidden[^"]*">([\s\S]*?)<h1/)?.[1];
    expect(title).toContain(`${list}</a>`);
  });

  it("prints a brand's pinned Save bar in its place, where it covers no package", () => {
    expect(renderToStaticMarkup(createElement(BrandView, { model: toBrandViewProps(brandHazy) }))).toMatch(/<footer data-brand-footer="true" class="sticky [^"]*print:static/);
  });

  // The proof that every line reaches the paper is a PDF; this keeps the rule and the sheet it names together.
  it("prints a record opened over its list as its own page, and only that sheet (#2910)", () => {
    expect(hiddenInPrint).toEqual(expect.arrayContaining([':root:has([data-record-sheet]) [data-slot="sidebar-wrapper"]', '[data-slot="sheet-overlay"]:has(+ [data-record-sheet])', '[data-record-sheet] > [data-slot="sheet-close"]']));
    expect(readFileSync("app/globals.css", "utf8").split("@media print {")[1]).toMatch(/\n {2}\[data-record-sheet\] \{\s*all: revert;\s*outline: none;\s*--popover: var\(--background\);\s*\}/);
    expect(readFileSync("components/mgr/record-sheet.tsx", "utf8")).toMatch(/<SheetContent [^>]*data-record-sheet=""/);
    expect(readFileSync("components/ui/sheet.tsx", "utf8")).not.toContain("data-record-sheet");
  });

  it("keeps the open Ask MGR panel's own header off paper, as before", () => {
    expect(renderToStaticMarkup(createElement(ComposerConversationView, { messages: [] }))).toMatch(/<header class="[^"]*print:hidden/);
  });
});
