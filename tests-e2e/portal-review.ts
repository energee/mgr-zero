// Run against this worktree's app on the isolated test stack:
// bun tests-e2e/portal-review.ts http://localhost:<worktree-port>
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolveTestEnv } from "../scripts/test-env.mjs";
import { localApp } from "./local-app";
import { formatDate } from "../lib/date-format";

Object.assign(process.env, resolveTestEnv({}, readFileSync(".env.test.local", "utf8")));
// These modules bind database clients at import time, so the isolated test environment must be pinned first.
const { admin, ins, makeBrewery, makeStaffCtx, makeCustomerUser, priceSku, seedCatalog, seedCustomer, seedLocation } = await import("../tests/helpers");
const { runCommand } = await import("../lib/commands/registry");
await import("../lib/commands/all");

const releaseDate = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
const requestedDate = new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10);
const pastDate = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);

async function fixture(preorder: boolean) {
  const brewery = await makeBrewery();
  const staff = await makeStaffCtx(brewery.id);
  const customer = await seedCustomer(brewery.id);
  const defaultAddress = await admin.from("ship_tos").update({ is_default: true }).eq("id", customer.shipToId);
  assert.equal(defaultAddress.error, null);
  const location = await seedLocation(brewery.id);
  const keg = await seedCatalog(brewery.id, { product: "Review IPA", packageType: "keg", bblPerUnit: 0.5, format: "Half keg" });
  const cans = await seedCatalog(brewery.id, { product: "Review Pils", format: "Case" });
  const pool = await ins("keg_pools", { brewery_id: brewery.id, name: "Review owned kegs", kind: "owned", deposit_cents: 3000 });
  const updated = await admin.from("skus").update({ container_source: "owned_fleet", keg_pool_id: pool.id }).eq("id", keg.skuId);
  assert.equal(updated.error, null);
  for (const [item, cents] of [[keg, 15000], [cans, 3600]] as const) {
    await priceSku(brewery.id, { saleChannelId: customer.saleChannelId, ...item, cents });
    await runCommand("record_movement", { skuId: item.skuId, locationId: location.id, binId: location.binId, qty: 100, type: "opening_balance" }, staff);
  }
  await runCommand("set_portal_fulfillment_source", { locationId: location.id }, staff);
  if (preorder) {
    const batch = await ins("batches", { brewery_id: brewery.id, intended_brand_id: keg.brandId, planned_on: releaseDate, planned_bbl: 10, created_by: staff.userId });
    await runCommand("release_sku", { batchId: batch.id, shipsFrom: releaseDate, lines: [{ skuId: keg.skuId, qty: 20 }] }, staff);
  }
  await ins("ship_tos", { brewery_id: brewery.id, customer_id: customer.customerId, label: "Dock", address1: "2 Dock St", city: "Town", state: "PA", zip: "19100" });
  const buyer = await makeCustomerUser(customer.customerId);
  return { brewery, customer, keg, buyer };
}

for (const width of [390, 1280]) for (const preorder of [false, true]) {
  const f = await fixture(preorder);
  const app = localApp(`portal-review-${width}-${preorder ? "preorder" : "stock"}`);
  const ab = app.browser;
  const text = (selector: string) => ab("get", "text", selector).text as string;
  const click = (name: string) => ab("find", "role", "button", "click", "--name", name, "--exact");
  const review = () => {
    click("Review order");
    app.wait("document.querySelector('[role=dialog][data-state=open] h2')?.textContent === 'Review order'");
  };
  const edit = () => {
    const activeDialog = '[role="dialog"][data-state="open"]';
    const surface = ab("get", "count", activeDialog).count ? activeDialog : 'aside[aria-label="Your order"]';
    const snapshot = ab("snapshot", "-i", "-s", surface).snapshot as string;
    const button = snapshot.match(/button "Edit delivery" \[[^\]]*ref=(e\d+)\]/)?.[1];
    assert(button, snapshot);
    ab("click", `@${button}`);
    app.wait("Array.from(document.querySelectorAll('[role=dialog][data-state=open] h2')).some(heading => heading.textContent === 'Delivery details')");
  };
  const chooseDate = (iso: string) => {
    ab("find", "role", "button", "click", "--name", "Requested date (optional)");
    const day = new Date(`${iso}T00:00:00`);
    const selector = `button[data-day="${day.toLocaleDateString("en-US")}"]`;
    for (let month = 0; month < 12 && ab("get", "count", selector).count === 0; month++) {
      const visible = ab("eval", "Array.from(document.querySelectorAll('button[data-day]')).map(button => button.dataset.day)").result as string[];
      assert(visible.length > 0, "The real calendar must show its day buttons");
      const middle = new Date(visible[Math.floor(visible.length / 2)]);
      click(day > middle ? "Go to the Next Month" : "Go to the Previous Month");
    }
    ab("click", selector);
  };
  const summaryEdit = () => {
    app.wait("!document.querySelector('[role=dialog]')");
    if (width === 390) ab("find", "role", "button", "click", "--name", "Show your order:");
    edit();
  };
  const closeSummary = () => {
    app.wait("!Array.from(document.querySelectorAll('[role=dialog] h2')).some(heading => heading.textContent === 'Delivery details')");
    if (width === 390) click("Close");
    app.wait("!document.querySelector('[role=dialog]')");
  };
  try {
    ab("set", "viewport", String(width), "844");
    app.open("/login");
    ab("find", "label", "Email", "fill", f.buyer.email, "--exact");
    ab("find", "label", "Password", "fill", "test-password-1", "--exact");
    click("Sign in");
    app.wait("location.pathname === '/portal'");
    if (preorder) app.open("/portal/pre-order");
    ab("wait", 'input[aria-label="Review IPA Half keg"]');
    ab("find", "label", "Review IPA Half keg", "fill", "1", "--exact");
    ab("press", "Tab");
    review();
    let total = text('section[aria-label="Order total"]');
    assert.match(total, /Review owned kegs deposit/);
    assert.equal(total.match(/Review owned kegs deposit/g)?.length, 1);
    assert(!total.includes("Keg deposit"));
    assert(total.includes("$150.00") && total.includes("$30.00") && total.includes("$180.00"), total);

    // A price change while editing proves Done requests a fresh quote, not the old model.
    edit();
    await priceSku(f.brewery.id, { saleChannelId: f.customer.saleChannelId, ...f.keg, cents: 17500 });
    ab("find", "label", "PO number", "fill", "REVIEW-2509", "--exact");
    chooseDate(requestedDate);
    ab("find", "role", "combobox", "click", "--name", "Ship to", "--exact");
    ab("find", "role", "option", "click", "--name", "Dock");
    click("Done");
    app.wait("document.querySelector('[role=dialog][data-state=open] h2')?.textContent === 'Review order'");
    const delivery = text('section[aria-label="Delivery"]');
    assert(delivery.includes("REVIEW-2509") && delivery.includes(formatDate(requestedDate)) && delivery.includes("2 Dock St"), delivery);
    total = text('section[aria-label="Order total"]');
    assert(total.includes("$175.00") && total.includes("$30.00") && total.includes("$205.00"), total);
    console.log("Review screenshot", width, preorder, ab("screenshot"));

    // A past date closes details without quoting or pretending an order was placed.
    edit();
    chooseDate(pastDate);
    click("Done");
    app.wait("!document.querySelector('[role=dialog]')");
    assert(text("#main").includes("Choose a requested date of today or later."));
    summaryEdit();
    chooseDate(requestedDate);
    click("Done");
    closeSummary();
    review();

    // Refuse a real quote by removing only this synthetic tenant's price.
    edit();
    const removed = await admin.from("channel_prices").delete().eq("brewery_id", f.brewery.id).eq("sale_channel_id", f.customer.saleChannelId).eq("format_id", f.keg.formatId);
    assert.equal(removed.error, null);
    click("Done");
    app.wait("!document.querySelector('[role=dialog]') && Array.from(document.querySelectorAll('[role=alert]')).some(el => el.textContent.length > 0)");
    assert.match(text("#main"), /price|available|offered/i);
    console.log("Refused quote", width, preorder, text('[role="alert"]').trim());
    await priceSku(f.brewery.id, { saleChannelId: f.customer.saleChannelId, ...f.keg, cents: 17500 });
    review();
    // Close and Escape use the same lifecycle as Done.
    edit();
    click("Close");
    app.wait("document.querySelector('[role=dialog][data-state=open] h2')?.textContent === 'Review order'");
    edit();
    ab("press", "Escape");
    app.wait("document.querySelector('[role=dialog][data-state=open] h2')?.textContent === 'Review order'");
    click("Back to edit");
    summaryEdit();
    ab("find", "label", "PO number", "fill", "REGULAR-EDIT", "--exact");
    click("Done");
    closeSummary();
    review();
    assert(text('section[aria-label="Delivery"]').includes("REGULAR-EDIT"));
    total = text('section[aria-label="Order total"]');
    ab("find", "role", "button", "click", "--name", "Place order ·");
    app.wait("location.pathname.startsWith('/portal/orders/')");
    const placed = text('section[aria-label="Order total"]');
    assert.equal(placed.match(/Review owned kegs deposit/g)?.length, 1, placed);
    assert(placed.includes("$175.00") && placed.includes("$30.00") && placed.includes("$205.00"), placed);
    console.log("Matched priced keg review/order", width, preorder, total, placed);

    // A can order has no deposit in either review or the placed order.
    app.open("/portal");
    ab("wait", 'input[aria-label="Review Pils Case"]');
    ab("find", "label", "Review Pils Case", "fill", "1", "--exact");
    ab("press", "Tab");
    review();
    const noDeposit = text('section[aria-label="Order total"]');
    assert(!/deposit/i.test(noDeposit), noDeposit);
    assert(noDeposit.includes("$36.00"), noDeposit);
    ab("find", "role", "button", "click", "--name", "Place order ·");
    app.wait("location.pathname.startsWith('/portal/orders/')");
    const noDepositPlaced = text('section[aria-label="Order total"]');
    assert(!/deposit/i.test(noDepositPlaced) && noDepositPlaced.includes("$36.00"), noDepositPlaced);
    console.log("PASS portal review", width, preorder ? "Pre-order" : "Order now");
  } catch (error) {
    console.error("Portal review failure page", text("body"));
    throw error;
  } finally {
    app.close();
  }
}
