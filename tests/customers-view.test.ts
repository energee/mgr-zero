// tests/customers-view.test.ts — Customers list, Customer detail, and
// Ship-to form share adapters with list_customers / get_customer snapshots.
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { E } from "@/components/mgr/e";
import { helpTexts } from "./help-texts";
import { CustomerView } from "../components/mgr/views/customer";
import { CustomersView } from "../components/mgr/views/customers";
import { ShipToView } from "../components/mgr/views/ship-to";
import { customerRidgeline, customersList, shipToMain } from "./fixtures/customers";
import { ALS, RIDGELINE } from "./fixtures/demo";
import { releaseDelayError, releaseShareError, toCustomerViewProps } from "../lib/mgr/customer-view";
import { upsertCustomerInput } from "../app/(app)/customers/customer-form";
import { CUSTOMER_TYPES } from "../lib/mgr/enums";
import { toCustomersViewProps } from "../lib/mgr/customers-view";
import { shipToAddress, shipToFormFields, toShipToViewProps } from "../lib/mgr/ship-to-view";

// The live row opens the customer sheet through the address (components/mgr/order-sheet-link.tsx).
vi.mock("next/navigation", () => ({ usePathname: () => "/customers", useSearchParams: () => new URLSearchParams("q=al"), useRouter: () => ({ replace: vi.fn() }) }));

const html = (node: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(node);

describe("Customers list", () => {
  it("maps list_customers onto one fact per column, with portal-user and remit copy as the note", () => {
    const model = toCustomersViewProps(customersList);
    expect(model.rows.map((r) => r.title)).toEqual([RIDGELINE.name, ALS.name]);
    expect(model.rows[0]).toMatchObject({ type: "Retailer", region: "PA", channel: "Wholesale", terms: "Net 30", note: "2 portal users" });
    expect(model.rows[1]).toMatchObject({ region: "OH", note: "brewery remits", warning: true });
  });

  it("draws the list as a table headed by its facts, as Orders does", () => {
    const markup = html(createElement(CustomersView, { model: toCustomersViewProps(customersList), linkRows: true }));
    for (const head of ["Customer", "Type", "Region", "Channel", "Terms"]) expect(markup).toContain(`>${head}<`);
    expect(markup).toContain("<table");
  });

  it("offers New customer and links customer names without an Open verb (#996, #1026)", () => {
    const markup = html(createElement(CustomersView, { model: toCustomersViewProps(customersList), linkRows: true }));
    expect(markup).toMatch(/>New customer</);
    expect(readFileSync("app/(app)/customers/customer-form.tsx", "utf8")).toContain('"New customer"');
    expect(markup).not.toMatch(/>Open</);
    expect(markup).toContain(`href="/customers?q=al&amp;customer=${customersList.customers[0].id}"`);
  });

  it("a live customer name opens the customer sheet over the list, keeping its search", () => {
    const model = toCustomersViewProps(customersList);
    const markup = html(createElement(CustomersView, { model, linkRows: true, createAction: null, search: null }));
    expect(markup).toContain(`href="/customers?q=al&amp;customer=${model.rows[0]!.key}"`);
    expect(markup).not.toMatch(/>Open</);
  });

  it("the live Customers page mounts CustomersView with no second E.* tree", () => {
    const src = readFileSync("app/(app)/customers/page.tsx", "utf8");
    expect(src).toMatch(/<CustomersView\b/);
    expect(src).not.toMatch(/from "@\/components\/mgr\/e"/);
    expect(src).toMatch(/<CustomerForm\b/);
    expect(src).toMatch(/backHref="/);
  });
});

describe("Customer detail", () => {
  it("lets Pricing Manager save only the sale channel without account or activity controls", () => {
    const model = toCustomerViewProps({ ...customerRidgeline, portalUsers: [], openBalance: undefined });
    const markup = html(createElement(CustomerView, {
      model, canWrite: false, canPrice: true, deleteAction: null,
      detail: { portalUsers: null, shipTos: [] },
    }));
    expect(markup).toContain(">Save sale channel</button>");
    expect(markup).not.toContain(">Save customer</button>");
    expect(markup).not.toContain('aria-label="Customer activity"');
    expect(markup).not.toContain('aria-label="Portal users"');
    expect(markup).not.toContain("Delete customer");
    const name = markup.match(/<input[^>]*aria-label="Customer name"[^>]*>/)?.[0];
    expect(name).toContain('disabled=""');
    const channel = markup.match(/<button[^>]*aria-label="Sale channel"[^>]*>/)?.[0];
    expect(channel).toBeDefined();
    expect(channel).not.toContain('disabled=""');
  });

  it("lets Sales edit account details but disables sale-channel selection", () => {
    const markup = html(createElement(CustomerView, {
      model: toCustomerViewProps(customerRidgeline), canWrite: true, canPrice: false, deleteAction: null,
    }));
    expect(markup).toContain(">Save customer</button>");
    expect(markup.match(/<input[^>]*aria-label="Customer name"[^>]*>/)?.[0]).not.toContain('disabled=""');
    expect(markup.match(/<button[^>]*aria-label="Sale channel"[^>]*>/)?.[0]).toContain('disabled=""');
  });

  it.each(["", "   ", "\t\n", "\u00a0\u2003"])("holds Save and marks an empty customer name %j", name => {
    const model = toCustomerViewProps(customerRidgeline);
    model.editValues.name = name;
    const markup = html(createElement(CustomerView, { model }));
    expect(markup).toContain("Name required");
    expect(markup.match(/<input[^>]*aria-label="Customer name"[^>]*>/)?.[0]).toContain('aria-invalid="true"');
    expect(markup.match(/<button[^>]*>Save customer<\/button>/)?.[0]).toContain('disabled=""');
  });

  it("keeps padded and 250-character customer names available to save without a name cap", () => {
    for (const name of [" \tValid account\n ", "N".repeat(250)]) {
      const model = toCustomerViewProps(customerRidgeline);
      model.editValues.name = name;
      const markup = html(createElement(CustomerView, { model }));
      expect(markup.match(/<button[^>]*>Save customer<\/button>/)?.[0]).not.toContain('disabled=""');
      expect(markup.match(/<input[^>]*aria-label="Customer name"[^>]*>/)?.[0]).not.toContain("maxLength");
    }
  });

  it("associates distributed edit fields with one save form and disables read-only access", () => {
    const model = toCustomerViewProps(customerRidgeline);
    const editable = html(createElement(CustomerView, { model }));
    const formId = editable.match(/<form id="([^"]+)"/)?.[1];
    expect(formId).toBeTruthy();
    expect(editable.match(new RegExp(`form="${formId}"`, "g"))?.length).toBeGreaterThanOrEqual(3);
    const readonly = html(createElement(CustomerView, { model, canWrite: false, footer: null, deleteAction: null }));
    expect(readonly).toContain("disabled");
    expect(readonly).not.toContain(">Save customer<");
    expect(readonly).not.toContain(">Delete customer<");
  });

  it("maps get_customer onto edits, ship-tos, kegs, and orders", () => {
    const model = toCustomerViewProps(customerRidgeline);
    expect(model.name).toBe(RIDGELINE.name);
    expect(model.type).toBe("Retailer");
    expect(model.license).toBe("PA R-55821");
    expect(model.shipTos).toBe("Main · Dock");
    expect(model.kegBalance).toMatch(/38 out/);
    expect(model.orders).toBe("3 open · 42 total");
  });

  it("shows Save customer, Invite and ship-tos", () => {
    const markup = html(createElement(CustomerView, { model: toCustomerViewProps(customerRidgeline) }));
    expect(markup).toMatch(/>Save customer</);
    expect(markup).toMatch(/>Invite</);
    expect(markup).toMatch(/Ship-tos/);
  });

  it("draws an invited buyer once, as an invitation that says whether it still works", () => {
    const sentAt = "2026-12-02T02:00:00Z"; // still Dec 1 in New York
    const invited = customerRidgeline.portalUsers![0]!;
    const model = toCustomerViewProps({ ...customerRidgeline, timeZone: "America/New_York", invitations: [
      { userId: invited.userId, inviteId: null, email: invited.email, sentAt, expired: false },
      { userId: null, inviteId: "i1", email: "has-login@example.test", sentAt, expired: false },
      { userId: null, inviteId: "i2", email: "late@example.test", sentAt, expired: true },
    ] });
    expect(model.portalUsers.map(u => u.email)).toEqual(["orders@ridgelinetap.com"]);
    expect(model.invitations).toEqual([
      { key: invited.userId, email: invited.email, detail: "Invited by email · sent Dec 1, 2026", expired: false },
      { key: "i1", email: "has-login@example.test", detail: "Invited Dec 1, 2026 · accepts after signing in, no email sent", expired: false },
      { key: "i2", email: "late@example.test", detail: "Invitation expired · sent Dec 1, 2026", expired: true },
    ]);
    const markup = html(createElement(CustomerView, { model: { ...model, portalUsers: [] }, detail: { invitationActions: { i2: "Resend it" } } }));
    expect(markup).toMatch(/late@example\.test[\s\S]*Invitation expired · sent Dec 1, 2026[\s\S]*Resend it/);
    expect(markup).not.toContain("No portal users yet");
  });

  it("the live customer page and sheet share one body, which mounts CustomerView with no second E.* tree", () => {
    expect(readFileSync("app/(app)/customers/[id]/page.tsx", "utf8")).toMatch(/<CustomerDetail\b/);
    expect(readFileSync("app/(app)/customers/customer-sheet.tsx", "utf8")).toMatch(/<CustomerDetail\b/);
    expect(readFileSync("app/(app)/customers/page.tsx", "utf8")).toMatch(/sheet=\{/);
    const src = readFileSync("app/(app)/customers/[id]/customer-detail.tsx", "utf8");
    expect(src).toMatch(/<CustomerDetailForm\b/);
    expect(src).not.toMatch(/from "@\/components\/mgr\/e"/);
    expect(src).toMatch(/detail=\{/);
    expect(src).toContain("canWrite={canWrite}");
    expect(src).toMatch(/backHref: "\/customers"/);
    expect(src).toMatch(/<InviteForm\b/);
  });

  it("a detail slot preserves the shared customer editing controls", () => {
    const markup = html(createElement(CustomerView, {
      model: toCustomerViewProps(customerRidgeline),
      detail: { shipTos: [{ key: "s1", title: "Main", detail: "dock" }], kegHref: "/kegs/x" },
    }));
    expect(markup).toMatch(/Type/);
    expect(markup).toMatch(/Retailer/);
    expect(markup).toMatch(/Main/);
    // The keg balance row only navigates: one row link, not an Open verb (#1026).
    expect(markup).toMatch(/<a[^>]*href="\/kegs\/x"[^>]*>[\s\S]*?Customer keg balance/);
    expect(markup).not.toMatch(/>Open</);
    expect(markup).not.toContain("New order"); // a live viewer who may not create orders
    const sales = html(createElement(CustomerView, { model: toCustomerViewProps(customerRidgeline), detail: { newOrderHref: "/orders/new?customerId=c" } }));
    expect(sales).toMatch(/<a[^>]*href="\/orders\/new\?customerId=c"[^>]*>[\s\S]*?New order/);
    expect(sales).not.toContain("Customer keg balance");
    expect(markup).toMatch(/>Save customer</);
    expect(markup).toMatch(/Customer name/);
  });
});

describe("Ship-to form", () => {
  it("maps a ship-to snapshot onto Main as default", () => {
    const model = toShipToViewProps(shipToMain);
    expect(model.label).toBe("Main");
    expect(model.city).toBe("Phoenixville");
    expect(model.isDefault).toBe(true);
    expect(toShipToViewProps({ ...shipToMain, address2: "Dock 2" }).address2).toBe("Dock 2");
  });

  it("shows Save ship-to", () => {
    expect(html(createElement(ShipToView, { model: toShipToViewProps(shipToMain) }))).toMatch(/>Save ship-to</);
  });
});

it("distinguishes a resolved missing-email review from an empty customer book", () => {
  const model = toCustomersViewProps({ customers: [], missingPortalEmail: true });
  expect(model.empty?.title).toBe("All customers have a portal login email");
  const markup = html(createElement(CustomersView, { model, createAction: null, search: null }));
  expect(markup).toContain("use Invite to add a buyer");
  expect(markup).not.toContain("No customers yet");
});

// #994: an empty search is not an empty customer book.
it("says no customers match, not no customers yet, when a search is on", () => {
  expect(toCustomersViewProps({ customers: [], filtered: true }).empty).toEqual({ title: "No customers match" });
  expect(toCustomersViewProps({ customers: [], missingPortalEmail: true, filtered: true }).empty?.title).toBe("No customers match");
  expect(toCustomersViewProps({ customers: [] }).empty?.title).toBe("No customers yet");
});

// docs/plans/lolev-orders.md task 3: a country pick, a state only for US, and
// a staff-only alias on the customer and ship-to forms.
describe("country and alias", () => {
  const jp = { ...customerRidgeline, customer: { ...customerRidgeline.customer, name: "Maple Imports", country: "JP", state: null, alias: "Tokyo" } };

  it("the list titles a customer with its alias and reads its country when it is not the US", () => {
    const model = toCustomersViewProps({ customers: [
      { ...customersList.customers[0], alias: "Evergreen" },
      { ...customersList.customers[1], country: "JP", state: null },
    ] });
    expect(model.rows[0]?.title).toBe(`${RIDGELINE.name} · Evergreen`);
    expect(model.rows[0]?.region).toBe("PA");
    expect(model.rows[1]?.region).toBe("Japan");
  });

  it("customer detail keeps State in place, required only for a US customer (#1306)", () => {
    const us = toCustomerViewProps(customerRidgeline);
    expect(us.editValues).toMatchObject({ country: "US", state: "PA", alias: "" });
    const usMarkup = html(createElement(CustomerView, { model: us }));
    expect(usMarkup).toContain(">Country<");
    expect(usMarkup).toContain(">United States<");
    // The shared required marker adds " (required)" after the label; the label itself says State once.
    expect(usMarkup).toContain(">State<");
    expect(usMarkup).not.toContain("State (required)");
    const usState = usMarkup.match(/<button[^>]*aria-label="State"[^>]*>/)?.[0];
    expect(usState).toContain('aria-required="true"');
    expect(usState).not.toContain('disabled=""');
    // What the alias is for stays one tap away while typing; a placeholder would be gone (#1131).
    expect(usMarkup).not.toContain('placeholder="Staff only"');
    expect(usMarkup).toContain('aria-label="About Alias"');
    const foreign = toCustomerViewProps(jp);
    expect(foreign.editValues).toMatchObject({ country: "JP", state: "", alias: "Tokyo" });
    const jpMarkup = html(createElement(CustomerView, { model: foreign }));
    expect(jpMarkup).toContain(">Japan<");
    expect(jpMarkup).toContain(">State<");
    const jpState = jpMarkup.match(/<input[^>]*aria-label="State"[^>]*>/)?.[0];
    expect(jpState).toContain('disabled=""');
    expect(jpState).toContain('value="Not applicable"');
    expect(jpState).not.toContain('required=""');
  });

  it("does not duplicate customer type choices", () => {
    expect(new Set(CUSTOMER_TYPES).size).toBe(CUSTOMER_TYPES.length);
  });

  it("explains the channel abbreviation and separates export pricing from export tax (#1261)", () => {
    const model = toCustomerViewProps(customerRidgeline);
    model.editValues.saleChannelId = model.channelOptions.find(channel => channel.name === "DTC")!.id;
    const help = vi.spyOn(E, "help");
    const markup = html(createElement(CustomerView, { model }));
    expect(markup).toContain("Direct to consumer (DTC)");
    expect(help).toHaveBeenCalledWith("Sets prices and the default tax treatment. An Export channel does not override a customer’s own tax treatment.", "About Sale channel");
    expect(help).toHaveBeenCalledWith(expect.stringContaining("Export means shipped outside the US without payment of tax."), "About Tax treatment");
    help.mockRestore();
  });

  it("the save input sends country and alias, a state only for US, and drops a blank alias", async () => {
    const { upsertCustomerInput } = await import("../app/(app)/customers/customer-form");
    const base = { name: "X", type: "retailer", saleChannelId: "c", licenseNumber: "", paymentTerms: "net30", taxTreatment: "" };
    expect(upsertCustomerInput({ ...base, country: "US", state: "pa", alias: "" })).toMatchObject({ country: "US", state: "PA", alias: undefined });
    expect(upsertCustomerInput({ ...base, country: "JP", state: "PA", alias: " Tokyo " })).toMatchObject({ country: "JP", state: undefined, alias: " Tokyo " });
  });

  it("the ship-to form draws State only for a US address", () => {
    const us = html(createElement(ShipToView, { model: toShipToViewProps(shipToMain) }));
    expect(us).toContain(">Country<");
    expect(us).toContain(">State<");
    const foreign = toShipToViewProps({ label: "Main", country: "JP", address1: null, city: null, state: null, zip: null });
    expect(foreign).toMatchObject({ country: "JP", address: "", city: "", state: "", zip: "" });
    const markup = html(createElement(ShipToView, { model: foreign }));
    expect(markup).toContain(">Japan<");
    expect(markup).not.toContain(">State<");
  });
});

it("a new ship-to starts in the customer's country; an edited one keeps its own", () => {
  expect(shipToFormFields(undefined, "JP")).toEqual({ label: "", country: "JP", address1: "", address2: "", city: "", state: "", zip: "", isDefault: false });
  expect(shipToFormFields(undefined, "US", "PA")).toMatchObject({ country: "US", state: "PA" });
  expect(shipToFormFields(undefined, "JP", null).state).toBe("");
  const edited = { label: "Dock", country: "US", address1: "1 Main St", address2: null, city: "Phila", state: "PA", zip: "19107", is_default: true };
  expect(shipToFormFields(edited, "US", "OH")).toEqual({ label: "Dock", country: "US", address1: "1 Main St", address2: "", city: "Phila", state: "PA", zip: "19107", isDefault: true });
  expect(shipToFormFields({ ...edited, country: "JP", state: null }, "US", "OH").state).toBe("");
});

it("a ship-to reads as one address line; missing parts drop out and a foreign one names its country", () => {
  expect(shipToAddress({ country: "US", address1: "1 Main St", address2: "Dock 2", city: "Phila", state: "PA", zip: "19107" })).toBe("1 Main St, Dock 2 · Phila, PA 19107");
  expect(shipToAddress({ country: "JP", address1: null, address2: null, city: null, state: null, zip: null })).toBe("Japan");
  expect(shipToAddress({ country: "NL", address1: null, address2: null, city: "Amsterdam", state: null, zip: "1011" })).toBe("Amsterdam 1011 · Netherlands");
  // The short form (city and state only) the order, portal and delivery screens use.
  expect(shipToAddress({ country: "US", city: "Columbus", state: "OH" })).toBe("Columbus, OH");
  expect(shipToAddress({ country: "JP", city: null, state: null })).toBe("Japan");
});

describe("Release share (%)", () => {
  it("seeds the field from the customer, saves a number, and removes the typed share when blank", () => {
    const model = toCustomerViewProps({ ...customerRidgeline, customer: { ...customerRidgeline.customer, release_share_pct: 25 } });
    expect(model.editValues.releaseSharePct).toBe("25");
    expect(toCustomerViewProps(customerRidgeline).editValues.releaseSharePct).toBe("");
    expect(upsertCustomerInput({ ...model.editValues, releaseSharePct: "12.5" }, "c1")).toMatchObject({ releaseSharePct: 12.5 });
    expect(upsertCustomerInput({ ...model.editValues, releaseSharePct: "" }, "c1")).toMatchObject({ releaseSharePct: null });
    // The create dialog has no field: the input leaves it out.
    expect(upsertCustomerInput({ ...model.editValues, releaseSharePct: undefined })).not.toHaveProperty("releaseSharePct");
    for (const ok of ["", "0.5", "100"]) expect(releaseShareError(ok)).toBeUndefined();
    for (const bad of ["0", "101", "-5", "1.234", "half"]) expect(releaseShareError(bad)).toMatch(/above 0 up to 100/);
  });
});

describe("Release delay (days)", () => {
  it("seeds the field from the customer, saves it as a whole number, and names a value out of range", () => {
    const model = toCustomerViewProps({ ...customerRidgeline, customer: { ...customerRidgeline.customer, release_delay_days: 3 } });
    expect(model.editValues.releaseDelayDays).toBe("3");
    expect(toCustomerViewProps(customerRidgeline).editValues.releaseDelayDays).toBe("0");
    expect(upsertCustomerInput({ ...model.editValues, releaseDelayDays: "5" }, "c1")).toMatchObject({ releaseDelayDays: 5 });
    // The create dialog has no field: the input leaves it out, so the database default (0) applies.
    expect(upsertCustomerInput({ ...model.editValues, releaseDelayDays: undefined })).not.toHaveProperty("releaseDelayDays");
    expect(releaseDelayError("0")).toBeUndefined();
    expect(releaseDelayError("60")).toBeUndefined();
    for (const bad of ["61", "-1", "1.5", ""]) expect(releaseDelayError(bad)).toMatch(/0 to 60/);
  });

  it("draws the field with its help under Trading terms", () => {
    const view = createElement(CustomerView, { model: toCustomerViewProps(customerRidgeline) });
    expect(renderToStaticMarkup(view)).toMatch(/Release delay \(days\)/);
    expect(helpTexts(view)["Release delay (days)"]).toBe("Releases appear for this customer this many days after they open. 0 = right away.");
  });
});
