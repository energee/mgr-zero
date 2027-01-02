import { KegEventFields } from "@/components/mgr/views/keg-event-form";
// tests/kegs-view.test.ts — Keg fleet, Customer keg balance, and Keg event
// history. Views own no sample data. Live PoolForm / KegEventForm wrap the
// shared KegPoolFields / KegEventFields in their command forms.
import { readFileSync } from "node:fs";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { helpTexts } from "./help-texts";
import { KegBalanceView } from "../components/mgr/views/keg-balance";
import { KegFleetView, KegPoolFields } from "../components/mgr/views/keg-fleet";
import { KegHistoryView } from "../components/mgr/views/keg-history";
import { KEG_EVENT_REASONS } from "../lib/mgr/enums";
import { kegEventOptions, kegEventValue, kegFleet, kegHistoryLedger } from "./fixtures/kegs";
import { kegDepositRows } from "../lib/keg-deposits";
import { kegCounts, toKegBalanceViewProps } from "../lib/mgr/keg-balance-view";
import { kegEventFieldErrors, kegEventReason, kegOnHand, kegPoolFieldErrors, kegPoolInput, kegShortageText, toKegFleetViewProps, withLocationBin, type KegPoolValue } from "../lib/mgr/keg-fleet-view";
import { REASON_EFFECT, REASON_LABEL } from "../lib/mgr/keg-labels";
import { numberedHistoryPage } from "../lib/mgr/history-page";
import { kegEventPlace, kegHistoryScope, toKegHistoryViewProps } from "../lib/mgr/keg-history-view";
import { kegBalanceBack } from "../lib/mgr/record-empties-link";
import { formatDate } from "../lib/date-format";
import { activeTab, STAFF_NAV } from "../lib/mgr/nav";

const htmlOf = (node: ReactNode) => renderToStaticMarkup(createElement("div", null, node));
const src = (file: string) => readFileSync(file, "utf8");

describe("Keg fleet", () => {
  const pool: KegPoolValue = { name: "Owned", kind: "owned", vendorId: "", perFill: "", deposit: "", active: true };

  it("clears a deposit without turning an unset per-fill cost into zero", () => {
    expect(kegPoolInput(pool, "p1")).toEqual({ poolId: "p1", name: "Owned", active: true, depositCents: 0 });
    expect(kegPoolInput(pool)).toEqual({ name: "Owned", kind: "owned", depositCents: 0 });
    expect(kegPoolInput({ ...pool, deposit: "30.00" }, "p1").depositCents).toBe(3000);
  });

  it.each(["-5", "1.234", "1e1", "nope"])("#1381 rejects invalid deposit %s", (deposit) => {
    const value = { ...pool, deposit };
    expect(kegPoolFieldErrors(value).deposit).toBeTruthy();
  });

  it("#1479 names the int-cent limit for pool money", () => {
    expect(kegPoolFieldErrors({ ...pool, deposit: "99999999999" }).deposit).toBe("Enter an amount no greater than $21,474,836.47.");
    expect(kegPoolFieldErrors({ ...pool, kind: "pay_per_fill", vendorId: "v", perFill: "21474836.48" }).perFill).toBe("Enter an amount no greater than $21,474,836.47.");
    expect(kegPoolFieldErrors({ ...pool, deposit: "21474836.47" })).toEqual({});
  });

  it.each(["0.00", "5.25", ""])("#1381 accepts deposit %s without making it required", (deposit) => {
    const value = { ...pool, deposit };
    expect(kegPoolFieldErrors(value)).toEqual({});
  });

  it.each(["owned", "leased", "pay_per_fill"] as const)("#1381 validates per-fill cost for %s pools", (kind) => {
    const value = { ...pool, kind, vendorId: "vendor" };
    expect(Boolean(kegPoolFieldErrors(value).perFill)).toBe(kind === "pay_per_fill");
    for (const perFill of ["-1", "1.234", "1e1"]) {
      expect(kegPoolFieldErrors({ ...value, perFill }).perFill).toBeTruthy();
    }
    expect(kegPoolFieldErrors({ ...value, perFill: "0.00" })).toEqual({});
    expect(kegPoolFieldErrors({ ...value, perFill: "5.25" })).toEqual({});
  });
  it("#1381 links pool money errors to each input after an attempt", () => {
    const value = { ...pool, deposit: "-5", perFill: "1.234" };
    const html = htmlOf(createElement(KegPoolFields, { value, vendors: [], onChange: () => {}, attempted: true }));
    for (const id of ["pool-deposit", "pool-per-fill"]) {
      const input = new RegExp(`<input\\b[^>]*id="${id}"[^>]*>`).exec(html)?.[0];
      expect(input).toContain('aria-invalid="true"');
      const descriptions = /aria-describedby="([^"]+)"/.exec(input!)?.[1].split(/\s+/);
      expect(descriptions).toContain(`${id}-error`);
      expect(html).toContain(`id="${id}-error"`);
    }
  });

  it("#815 prints each saved location shortage with its pool and size", () => {
    const shortages = [{ pool: "Owned", keg_size: "half_bbl", location: "Warehouse", short: 2 }];
    const model = toKegFleetViewProps({ ...kegFleet, shortages: shortages.map(kegShortageText) });
    expect(model.shortages).toEqual(["Owned ½ bbl · Warehouse: 2 kegs short · check your other locations, then record Acquired kegs"]);
    expect(htmlOf(createElement(KegFleetView, { model }))).toContain(model.shortages![0]);
  });
  it("shows the empty pool state without inventing actions", () => {
    const html = htmlOf(createElement(KegFleetView, { model: toKegFleetViewProps({ pools: [], navRows: [] }), eventForm: null }));
    expect(html).toContain("No keg pools yet");
    expect(html).not.toContain("Record keg event");
    expect(html).not.toContain("Selected pool");
    expect(html).not.toContain("Customer keg balance");
  });

  it("#1584 Record keg event is the header action and Add keg pool sits below the pools", () => {
    const pools = [{ key: "owned", title: "Owned pool", detail: "Owned · 4 on hand", bins: [] }];
    const live = htmlOf(createElement(KegFleetView, { model: toKegFleetViewProps({ pools, navRows: [] }),
      createAction: createElement("button", null, "Add keg pool"), eventForm: createElement("button", null, "Record keg event") }));
    expect(live.indexOf("Record keg event")).toBeLessThan(live.indexOf("Owned pool"));
    expect(live.indexOf("Add keg pool")).toBeGreaterThan(live.indexOf("Owned pool"));
    const unavailable = htmlOf(createElement(KegFleetView, { model: toKegFleetViewProps({ pools, navRows: [], eventUnavailable: "Recording a keg event needs a location." }), eventForm: null }));
    expect(unavailable.indexOf("Recording a keg event needs a location.")).toBeLessThan(unavailable.indexOf("Owned pool"));
    // No bordered buttons: a row's Edit is ghost, like the other row Edits; Add keg pool is filled.
    expect(readFileSync("app/(app)/kegs/pool-form.tsx", "utf8")).toContain('trigger={pool ? editTrigger(pool.name) : <Button size="sm">Add keg pool</Button>}');
  });

  it("renders pool stock and real fleet navigation", () => {
    const html = htmlOf(createElement(KegFleetView, { model: toKegFleetViewProps(kegFleet) }));
    expect(html).toContain("36 on hand · Walk-in");
    expect(html).toContain("40 on hand · Cold");
    for (const row of kegFleet.navRows) expect(html).toContain(`href="${row.href}"`);
  });

  it("#974 Reason is a labeled select stating the chosen reason's effect, for each of the six manual reasons", () => {
    expect(Object.keys(REASON_EFFECT)).toEqual([...KEG_EVENT_REASONS]);
    // Returned refuses a keg written off at a customer, so Found must claim it (#2815).
    expect(REASON_EFFECT.found).toContain("previously marked Lost that a customer brings back");
    for (const reason of KEG_EVENT_REASONS) {
      const html = htmlOf(createElement(KegEventFields, { value: { ...kegEventValue, reason }, options: kegEventOptions, onChange: () => {} }));
      expect(html, reason).toMatch(/<label[^>]*for="keg-reason"[^>]*>Reason<\/label>/);
      const trigger = html.match(/<button[^>]*id="keg-reason"[^>]*>/)?.[0] ?? "";
      expect(trigger, reason).toContain('role="combobox"');
      expect(trigger, reason).toContain('aria-describedby="keg-reason-effect"');
      expect(html, reason).toContain(`>${REASON_LABEL[reason]}</span>`);
      expect(html.match(/<p[^>]*id="keg-reason-effect"[^>]*>(.*?)<\/p>/)?.[1]?.replaceAll("&#x27;", "'"), reason).toBe(REASON_EFFECT[reason]);
      expect(html, reason).not.toContain("toggle-group-item");
    }
  });


  it("#2749 explains Found recovery without promising to erase a customer loss or deposit mismatch", () => {
    const html = htmlOf(createElement(KegEventFields, { value: { ...kegEventValue, reason: "found" }, options: kegEventOptions, onChange: () => {} }));
    expect(html).toContain("previously marked Lost");
    expect(html).toContain("Use Returned for kegs still on");
    expect(html).toContain("does not change customer Lost history or resolve a deposit mismatch");
    expect(html).not.toContain("Returned, not Found");
  });

  it("#1110 the live back link goes to the nav group that holds Kegs", () => {
    const parent = activeTab(STAFF_NAV, "/kegs")!;
    expect(parent.label).toBe("Beer");
    expect(src("app/(app)/kegs/page.tsx")).toContain(`backHref: "${parent.href}"`);
    const html = htmlOf(createElement(KegFleetView, { model: toKegFleetViewProps({ ...kegFleet, backHref: parent.href }) }));
    expect(html).toMatch(new RegExp(`<a[^>]*href="${parent.href}"[^>]*>.*?Beer</a>`));
  });

});

describe("Customer keg balance", () => {

  it("maps live balance rows without inventing an overdue row", () => {
    const model = toKegBalanceViewProps({
      customer: "Ridgeline Tap Room",
      kegs: "2 kegs",
      deposits: "$60.00 deposits held",
      rows: [{ key: "p1-half_bbl", title: "Owned ½ bbl", detail: "2 out", trailing: "$60.00" }],
    });
    expect(model.rows).toHaveLength(1);
    expect(model.rows[0]?.verb).toBeUndefined();
  });

  // The ⓘ names Record return, which only a row with kegs out carries.
  it("says how kegs come back only when a row is listed", () => {
    const base = { customer: "Ridgeline Tap Room", kegs: "0 kegs", deposits: "$0.00 deposits held" };
    const empty = htmlOf(createElement(KegBalanceView, { model: toKegBalanceViewProps(base) }));
    expect(empty).toContain("No kegs currently out");
    expect(empty).not.toContain("About this page");
    const listed = createElement(KegBalanceView, { model: toKegBalanceViewProps({ ...base, rows: [{ key: "p1-half_bbl", title: "Owned ½ bbl", detail: "2 out", trailing: "$60.00" }] }) });
    const help = helpTexts(listed)["this page"];
    expect(help).toContain("Record return takes back empty kegs and leaves their deposit held.");
    expect(help).toContain("Return on the invoice refunds the deposit and can check in the empty kegs with it.");
    expect(help).toContain("Beer coming back uses Return shipment.");
  });

  // Each case ships four kegs with their deposits; `out` is what the customer still has.
  it.each([
    { name: "every keg still out", out: 4, onDeposit: 4, lost: 0, refunded: false, text: "4 out" },
    { name: "one returned, no refund", out: 3, onDeposit: 4, lost: 0, refunded: false, text: "3 out · 4 on deposit" },
    { name: "one lost", out: 3, onDeposit: 4, lost: 1, refunded: false, text: "3 out · 4 on deposit" },
    { name: "all returned, no refund", out: 0, onDeposit: 4, lost: 0, refunded: false, text: "0 out · 4 on deposit" },
    { name: "one returned and refunded", out: 3, onDeposit: 3, lost: 0, refunded: true, text: "3 out" },
    { name: "a flagged row whose counts match", out: 3, onDeposit: 3, lost: 1, refunded: true, text: "3 out · 3 on deposit" },
  ])("#2526 shows kegs on deposit beside kegs out: $name", ({ out, onDeposit, lost, refunded, text }) => {
    const keg = (qty: number) => ({ customer_id: "c", pool_id: "p", keg_size: "half_bbl", qty });
    const [row] = kegDepositRows([keg(out)], [{ customer_id: "c", keg_pool_id: "p", keg_size: "half_bbl", kegs_on_deposit: onDeposit, deposit_cents: onDeposit * 3000, refunded }], [keg(lost)]);
    expect(kegCounts(row)).toBe(text);
  });

  it("the live customer keg page mounts KegBalanceView", () => {
    const page = src("app/(app)/kegs/customers/[customerId]/page.tsx");
    expect(page).toMatch(/<KegBalanceView\b/);
    expect(page).toContain("detail: kegCounts(r)");
  });
});

describe("Record keg event", () => {
  it("#1401 explains shell counts once, beside Kegs, and never as a warning", () => {
    const view = createElement(KegEventFields, { value: kegEventValue, options: kegEventOptions });
    const html = htmlOf(view);
    expect(html.match(/aria-label="About Kegs"/g)).toHaveLength(1);
    expect(helpTexts(view).Kegs).toContain("Shell counts only; no beer stock or credit changes.");
    expect(helpTexts(view).Kegs).toContain("Use Found afterward for a previously Lost shell missing from the bin count.");
    expect(html).not.toContain("bg-warning");
  });

  it.each(["1.5", "1e1", "0", "", "-1", "9007199254740992"])("#1381 rejects invalid keg count %s", (qty) => {
    const value = { ...kegEventValue, poolId: "pool", locationId: "location", binId: "bin", customerId: "customer", qty };
    expect(kegEventReason(value)).toBeTruthy();
    expect(kegEventReason(value)).not.toContain("exponent notation");
    expect(kegEventFieldErrors(value).qty).toBeTruthy();
  });

  it("#1381 accepts a whole positive count and preserves required choices", () => {
    const value = { ...kegEventValue, poolId: "pool", locationId: "location", binId: "bin", customerId: "customer", qty: "3" };
    expect(kegEventReason(value)).toBeNull();
    expect(kegEventFieldErrors(value)).toEqual({});
    expect(kegEventReason({ ...value, binId: "" })).toBeTruthy();
    expect(kegEventReason({ ...value, reason: "shipped", customerId: "" })).toBeTruthy();
  });

  it("#1479 holds a count leaving the bin to the kegs it holds", () => {
    const value = { ...kegEventValue, poolId: "pool", locationId: "location", binId: "cold", reason: "lost" as const, customerId: "", qty: "9" };
    const options = { ...kegEventOptions, bins: [{ value: "cold", label: "Cold" }], onHand: 8 };
    expect(kegEventFieldErrors(value, options).qty).toBe("Enter at most 8 kegs in Cold.");
    expect(kegEventReason(value, options)).toBe("Still needed: at most 8 kegs in Cold.");
    expect(kegEventFieldErrors({ ...value, qty: "8" }, options)).toEqual({});
    expect(kegEventFieldErrors({ ...value, reason: "retired" }, options).qty).toBe("Enter at most 8 kegs in Cold.");
    expect(kegEventFieldErrors({ ...value, reason: "shipped", customerId: "customer" }, options).qty).toBe("Enter at most 8 kegs in Cold.");
    // Incoming kegs do not leave the bin.
    for (const reason of ["acquired", "found"] as const) expect(kegEventFieldErrors({ ...value, reason }, options)).toEqual({});
  });

  it("#1479 holds a count returned or lost at a customer to the kegs that customer holds", () => {
    const value = { ...kegEventValue, poolId: "pool", locationId: "location", binId: "cold", reason: "returned" as const, customerId: "ridge", qty: "5" };
    const options = { ...kegEventOptions, bins: [{ value: "cold", label: "Cold" }], customers: [{ value: "ridge", label: "Ridgeline" }], onHand: 4 };
    expect(kegEventFieldErrors(value, options).qty).toBe("Enter at most 4 kegs at Ridgeline.");
    expect(kegEventReason(value, options)).toBe("Still needed: at most 4 kegs at Ridgeline.");
    expect(kegEventFieldErrors({ ...value, reason: "lost" }, options).qty).toBe("Enter at most 4 kegs at Ridgeline.");
    expect(kegEventFieldErrors({ ...value, qty: "4" }, options)).toEqual({});
  });

  it("#1479 counts on hand from the customer's balance when kegs come from a customer, else from the bin", () => {
    const stock = [{ pool_id: "p", keg_size: "half_bbl", bin_id: "cold", qty: 8 }];
    const balances = [{ customer_id: "ridge", pool_id: "p", keg_size: "half_bbl", qty: 4 }, { customer_id: "ridge", pool_id: "p", keg_size: "sixth_bbl", qty: 9 }];
    const value = { ...kegEventValue, poolId: "p", kegSize: "half_bbl" as const, binId: "cold", customerId: "ridge", reason: "returned" as const };
    expect(kegOnHand(value, stock, balances)).toBe(4);
    expect(kegOnHand({ ...value, reason: "lost" }, stock, balances)).toBe(4);
    expect(kegOnHand({ ...value, customerId: "other" }, stock, balances)).toBe(0);
    expect(kegOnHand({ ...value, reason: "lost", customerId: "" }, stock, balances)).toBe(8);
    expect(kegOnHand({ ...value, reason: "shipped" }, stock, balances)).toBe(8);
    expect(kegOnHand({ ...value, reason: "retired", binId: "empty" }, stock, balances)).toBe(0);
    // Nothing chosen yet, or kegs coming in: no limit.
    expect(kegOnHand({ ...value, customerId: "" }, stock, balances)).toBeUndefined();
    expect(kegOnHand({ ...value, reason: "retired", binId: "" }, stock, balances)).toBeUndefined();
    expect(kegOnHand({ ...value, reason: "acquired" }, stock, balances)).toBeUndefined();
  });

  it("#1381 waits for blur or an attempt before drawing a fractional count error", () => {
    const props = { value: { ...kegEventValue, qty: "1.5" }, options: kegEventOptions, onChange: () => {} };
    expect(htmlOf(createElement(KegEventFields, props))).not.toContain('id="keg-qty-error"');
    const html = htmlOf(createElement(KegEventFields, { ...props, attempted: true }));
    expect(html).toContain('id="keg-qty-error"');
    expect(html).toMatch(/id="keg-qty"[^>]*aria-invalid="true"/);
  });
  it("#1381 preserves the shared exponent reason without drawing it twice", () => {
    const html = htmlOf(createElement(KegEventFields, {
      value: { ...kegEventValue, qty: "1e1" }, options: kegEventOptions, onChange: () => {}, attempted: true,
    }));
    expect(html.match(/data-slot="field-error"/g)).toHaveLength(1);
    expect(html).toContain('id="keg-qty-error"');
  });


  it("#1025 resets the bin when the location changes", () => {
    const value = kegEventValue;
    expect(withLocationBin(value, { ...value, locationId: "cold" }, () => "")).toMatchObject({ locationId: "cold", binId: "" });
    expect(withLocationBin(value, { ...value, locationId: "cold" }, (id) => `${id}-first`).binId).toBe("cold-first");
    expect(withLocationBin(value, { ...value, qty: "9" }, () => "")).toMatchObject({ binId: value.binId, qty: "9" });
  });
});

describe("Keg event history", () => {

  it("the live history page mounts KegHistoryView", () => {
    const page = src("app/(app)/kegs/history/page.tsx");
    expect(page).toMatch(/<KegHistoryView\b/);
  });

  it("#1025 prints inventory dates the way the live page does", () => {
    for (const row of kegHistoryLedger.rows!) {
      const day = row.detail.split(" · ")[0];
      // Live formats each event with formatDate ("Sep 3, 2026"); "9/03" was the old fixture.
      expect(formatDate(new Date(`${day} UTC`), "UTC"), row.key).toBe(day);
    }
  });

  const POOL = "11111111-1111-4111-8111-111111111111";
  const CUSTOMER = "22222222-2222-4222-8222-222222222222";
  const pools = [{ id: POOL, name: "Owned ½ bbl" }];
  const customers = [{ id: CUSTOMER, name: "Ridgeline" }];

  it("#1025 links each pool and customer option to the page with that scope changed", () => {
    const scope = kegHistoryScope({});
    expect(scope).toMatchObject({ poolId: undefined, customerId: undefined });
    expect(scope.poolOptions(pools).map((o) => o.href)).toEqual(["/kegs/history", `/kegs/history?pool=${POOL}`]);
    expect(scope.customerOptions(customers).map((o) => o.href)).toEqual(["/kegs/history", `/kegs/history?customer=${CUSTOMER}`]);
  });

  it("#1025 keeps the other filter when one changes, so the two combine", () => {
    const byCustomer = kegHistoryScope({ customer: CUSTOMER });
    expect(byCustomer.customerId).toBe(CUSTOMER);
    expect(byCustomer.poolOptions(pools).map((o) => o.href)).toEqual([`/kegs/history?customer=${CUSTOMER}`, `/kegs/history?customer=${CUSTOMER}&pool=${POOL}`]);
    const both = kegHistoryScope({ pool: POOL, customer: CUSTOMER });
    expect(both.customerOptions(customers)[0].href).toBe(`/kegs/history?pool=${POOL}`);
    expect(both.poolOptions(pools)[0].href).toBe(`/kegs/history?customer=${CUSTOMER}`);
  });

  it("#1025 ignores a scope that is not one uuid", () => {
    expect(kegHistoryScope({ pool: "nope", customer: ["x", "y"] })).toMatchObject({ poolId: undefined, customerId: undefined });
  });

  it("#972 labels the Keg pool and Customer controls, pool first, each showing its selection", () => {
    const model = toKegHistoryViewProps({
      pool: "sixth",
      poolOptions: [{ value: "all", label: "All pools" }, { value: "sixth", label: "Owned ⅙ bbl" }],
      customer: "ridgeline",
      customerOptions: [{ value: "all", label: "All customers" }, { value: "ridgeline", label: "Ridgeline Tap Room" }],
    });
    const html = htmlOf(createElement(KegHistoryView, { model }));
    // The visible label names the control it is for, and that control shows the pick.
    const control = (label: string) => {
      const id = new RegExp(`<label[^>]*for="([^"]+)"[^>]*>${label}</label>`).exec(html)?.[1];
      const at = id === undefined ? -1 : html.indexOf(`id="${id}"`);
      return at < 0 ? undefined : html.slice(at, html.indexOf("</button>", at)).replace(/<[^>]+>/g, "");
    };
    expect(control("Keg pool")).toContain("Owned ⅙ bbl");
    expect(control("Customer")).toContain("Ridgeline Tap Room");
    expect(html.indexOf(">Keg pool<")).toBeLessThan(html.indexOf(">Customer<"));
  });

  it("#2751 names where an event happened, except a keg lost at a customer, which never touched the bin", () => {
    const at = { locations: { name: "Warehouse" }, bins: { name: "Cold" } };
    expect(kegEventPlace({ ...at, reason: "returned", customer_id: CUSTOMER })).toBe("Warehouse / Cold");
    expect(kegEventPlace({ ...at, reason: "lost", customer_id: null })).toBe("Warehouse / Cold");
    expect(kegEventPlace({ ...at, reason: "lost", customer_id: CUSTOMER })).toBeUndefined();
    // A long place must not push the document number out of sight on a phone.
    const html = htmlOf(createElement(KegHistoryView, { model: toKegHistoryViewProps({ rows: [{ key: "e", title: "Returned", detail: "Warehouse / Cold · CM-0003" }] }) }));
    expect(html).toContain("line-clamp-none");
  });

  it("#1030 asks to widen the filter only when a filter is set", () => {
    expect(toKegHistoryViewProps({}).empty).toEqual({ title: "No keg events yet", action: "Record keg event" });
    const widen = { title: "No matching events" };
    expect(toKegHistoryViewProps({ pool: "sixth" }).empty).toEqual(widen);
    expect(toKegHistoryViewProps({ customer: "ridgeline" }).empty).toEqual(widen);
    expect(toKegHistoryViewProps({ rows: [{ key: "e", title: "Found", detail: "" }] }).empty).toBeUndefined();
  });

  it("#2803 offers the other pages, and a page past the end does not claim the ledger is empty", () => {
    const result = { rows: [], nextCursor: null, total: 120 };
    const filters = { pool: POOL, customer: undefined };
    const middle = htmlOf(createElement(KegHistoryView, { model: toKegHistoryViewProps({ rows: [{ key: "e", title: "Found", detail: "" }] }),
      pagination: numberedHistoryPage(result, "/kegs/history", 2, 50, filters).pagination }));
    expect(middle).toContain(`href="/kegs/history?pool=${POOL}&amp;page=3"`);
    const past = htmlOf(createElement(KegHistoryView, { model: toKegHistoryViewProps({ backHref: "/kegs" }),
      pagination: numberedHistoryPage(result, "/kegs/history", 9, 50, filters).pagination }));
    expect(past).toContain("No keg events on this page");
    expect(past).not.toContain("No keg events yet");
    // A new pick starts over at the first page.
    expect(kegHistoryScope({ pool: POOL, page: "3" }).customerOptions(customers)[1].href).toBe(`/kegs/history?pool=${POOL}&customer=${CUSTOMER}`);
  });

  it("#1517 an empty history opens Record keg event on Keg fleet", () => {
    expect(toKegHistoryViewProps({ backHref: "/kegs" }).empty?.href).toBe("/kegs?recordEvent=1");
    const html = htmlOf(createElement(KegHistoryView, { model: toKegHistoryViewProps({ backHref: "/kegs" }) }));
    expect(html).toMatch(/<a[^>]*href="\/kegs\?recordEvent=1"[^>]*>Record keg event<\/a>/);
  });

  it("#1517 ?recordEvent=1 opens the Record keg event sheet on Keg fleet", () => {
    expect(src("app/(app)/kegs/page.tsx")).toMatch(/autoOpen=\{recordEvent === "1"\}/);
    expect(src("app/(app)/kegs/event-form.tsx")).toMatch(/defaultOpen: autoOpen/);
  });

});

describe("#2529 Customer keg balance's way back", () => {
  const ID = "afffffff-ffff-4fff-8fff-ffffffffffff";
  const KEG_FLEET = { backHref: "/kegs" };

  it.each([
    [`/work/deliveries/${ID}`, { backTo: "Delivery stop", backHref: `/work/deliveries/${ID}` }],
    [`/routes/${ID}`, { backTo: "Delivery route", backHref: `/routes/${ID}` }],
    [undefined, KEG_FLEET],
    [[`/routes/${ID}`, `/routes/${ID}`], KEG_FLEET],
    ["https://example.com", KEG_FLEET],
    [`//example.com/routes/${ID}`, KEG_FLEET],
    [`/routes/${ID}/../../settings`, KEG_FLEET],
  ])("from %j", (from, back) => {
    expect(kegBalanceBack(from)).toEqual(back);
  });

  it("is the page's back link, even for a customer with no kegs out", () => {
    const back = kegBalanceBack(`/work/deliveries/${ID}`);
    const html = htmlOf(createElement(KegBalanceView, { model: toKegBalanceViewProps({ ...back, customer: "Ridgeline", kegs: "0 kegs", deposits: "$0.00 deposits held" }) }));
    expect(html).toMatch(new RegExp(`<a[^>]*href="${back.backHref}"[^>]*>.*?Delivery stop</a>`));
    expect(html).toContain("No kegs currently out");
    expect(src("app/(app)/kegs/customers/[customerId]/page.tsx")).toContain("...kegBalanceBack(from)");
  });
});
