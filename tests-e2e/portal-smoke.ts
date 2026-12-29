// tests-e2e/portal-smoke.ts — local-only E2E smoke: a customer portal user
// logs in, adds a sku to the cart, submits an order, and sees it on the
// orders list. Seeds its own brewery/customer via the admin client (same
// pattern as tests/commands-portal.test.ts); not part of the vitest suite
// or CI — run with `bun run test:e2e` against the isolated local test stack
// (API 54351, database 54352) set up by scripts/test-db.sh.
//
// Drives the browser with `agent-browser` (Vercel's browser automation
// CLI, https://www.npmjs.com/package/agent-browser) instead of Playwright.
// Chrome-only: agent-browser's bundled Chrome is the sole engine tried on a
// normal run. Lightpanda is NOT attempted — its `fill`/`type` don't reliably
// drive React's controlled-input state here (the DOM value updates but the
// qty state gating Review order never does), so trying it first was pure
// latency (Lightpanda currently cannot drive React controlled inputs (checked 2026-08-31)).
//
// The engine list is still a loop, so re-testing a newer lightpanda nightly
// is `E2E_ENGINES=lightpanda,chrome bun run test:e2e`: each engine gets a
// fresh seed and the full flow, on ANY failure (connect error, crash, page
// error, or failed assertion) it moves to the next, and the name of the
// engine that satisfied every assertion is printed.
//
// Starts its own `next dev` on port 3100 (not 3000, so it never collides
// with another worktree's dev server checked out from the same repo).
// Refuses an occupied port or nonlocal test credentials before seeding,
// and stops its own app/browser on success, failure or interruption.
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { isUuid } from "../lib/uuid";
import { resolveTestEnv } from "../scripts/test-env.mjs";

const PORT = 3100;
const BASE_URL = `http://localhost:${PORT}`;
const SESSION_PREFIX = `portal-smoke-${process.pid}`;

type Engine = "lightpanda" | "chrome";
type AbResult = { success: boolean; data: unknown; error: string | null };

/** Run one agent-browser command against `session`, returning its `data` on success and throwing on any failure (non-zero exit, `success:false`, or non-JSON output). */
function ab(session: string, args: string[], engine?: Engine): unknown {
  const engineArgs = engine ? ["--engine", engine] : [];
  const argv = ["agent-browser", "--session", session, ...engineArgs, ...args, "--json"];
  let out: string;
  try {
    out = execFileSync("bunx", argv, { encoding: "utf8", timeout: 35000, stdio: ["ignore", "pipe", "pipe"] });
  } catch (err) {
    // execFileSync throws on non-zero exit; agent-browser still writes its
    // JSON error envelope to stdout in that case, so surface it if we can.
    const stdout = (err as { stdout?: string }).stdout;
    let message = err instanceof Error ? err.message : String(err);
    if (stdout) {
      try {
        const parsed = JSON.parse(stdout) as AbResult;
        if (parsed.error) message = parsed.error;
      } catch {
        // stdout wasn't JSON (e.g. the bunx/spawn error itself); keep the raw message
      }
    }
    throw new Error(`agent-browser ${args.join(" ")} failed: ${message}`);
  }
  let parsed: AbResult;
  try {
    parsed = JSON.parse(out);
  } catch {
    throw new Error(`agent-browser ${args.join(" ")} produced non-JSON output: ${out.slice(0, 500)}`);
  }
  if (!parsed.success) {
    throw new Error(`agent-browser ${args.join(" ")} failed: ${parsed.error}`);
  }
  return parsed.data;
}

function closeSession(session: string) {
  try {
    execFileSync("bunx", ["agent-browser", "--session", session, "close", "--json"], {
      encoding: "utf8",
      timeout: 15000,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    // best-effort cleanup; the daemon's own idle timeout reaps it otherwise
  }
}

async function assertPortAvailable() {
  const server = createServer();
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  server.once("error", () => reject(new Error(`Port ${PORT} is occupied; refusing to reuse an unknown app`)));
  server.listen(PORT, () => server.close(error => error ? reject(error) : resolve()));
  await promise;
}

async function seed() {
  // These modules bind their Supabase clients at import time, after main pins the test environment.
  const { makeBrewery, makeStaffCtx, makeCustomerUser, priceSku, seedCatalog, seedCustomer, seedLocation } = await import("../tests/helpers");
  const { runCommand } = await import("../lib/commands/registry");
  await import("../lib/commands/all");

  const b = await makeBrewery();
  const staff = await makeStaffCtx(b.id, "admin");
  const catalog = await seedCatalog(b.id, { sku: "IPA case", format: "24-can case" });
  const location = await seedLocation(b.id);
  const customer = await seedCustomer(b.id);
  await priceSku(b.id, { saleChannelId: customer.saleChannelId, brandId: catalog.brandId, formatId: catalog.formatId, cents: 3600 });
  await runCommand("set_portal_fulfillment_source", { locationId: location.id }, staff);
  await runCommand("record_movement", {
    skuId: catalog.skuId, locationId: location.id, binId: location.binId,
    qty: 100, type: "opening_balance",
  }, staff);
  const custUser = await makeCustomerUser(customer.customerId);
  return { customerEmail: custUser.email };
}

/** Drives the real buyer controls; eval only reads the rendered DOM for assertions. */
function runFlow(session: string, engine: Engine, customerEmail: string) {
  ab(session, ["open", `${BASE_URL}/login`], engine);
  ab(session, ["find", "label", "Email", "fill", customerEmail, "--exact"]);
  ab(session, ["find", "label", "Password", "fill", "test-password-1", "--exact"]);
  ab(session, ["find", "role", "button", "click", "--name", "Sign in", "--exact"]);
  ab(session, ["wait", "--url", "**/portal"]);

  const quantityLabel = "IPA 24-can case";
  ab(session, ["wait", `input[aria-label="${quantityLabel}"]`]);
  const catalog = ab(session, ["get", "text", `[data-row]:has(input[aria-label="${quantityLabel}"])`]) as { text: string };
  assert(catalog.text.includes("24-can case") && catalog.text.includes("$36.00"),
    `Catalog missing the seeded package or its price: ${catalog.text}`);
  assertReviewEnabled(session, false);

  ab(session, ["find", "label", quantityLabel, "fill", "2", "--exact"]);
  const quantity = ab(session, ["get", "value", `input[aria-label="${quantityLabel}"]`]) as { value: string };
  assert.equal(quantity.value, "2", "Catalog quantity did not retain the buyer's input");
  assertReviewEnabled(session, true);

  // Removing the only line must gate review again, not leave a stale cart.
  ab(session, ["find", "label", quantityLabel, "fill", "0", "--exact"]);
  assertReviewEnabled(session, false);
  ab(session, ["find", "label", quantityLabel, "fill", "2", "--exact"]);
  assertReviewEnabled(session, true);

  ab(session, ["find", "role", "button", "click", "--name", "Review order", "--exact"]);
  ab(session, ["wait", '[role="dialog"]']);
  const reviewQuantity = ab(session, ["get", "value", '[role="dialog"] input[aria-label="IPA · 24-can case quantity"]']) as { value: string };
  assert.equal(reviewQuantity.value, "2", "Review must quote the actual two-unit cart");
  const review = ab(session, ["get", "text", '[role="dialog"]']) as { text: string };
  assert(review.text.includes("$72.00"), `Review missing the seeded two-unit subtotal: ${review.text}`);
  assert(review.text.includes("1 Main St"), `Review missing the seeded delivery address: ${review.text}`);

  const field = '[role="dialog"] input[aria-label="IPA · 24-can case quantity"]';
  const click = (name: string) => ab(session, ["find", "role", "button", "click", "--name", name, "--exact"]);
  const press = (key: string) => ab(session, ["press", key]);
  const selectQuantity = () => {
    ab(session, ["click", field]);
    press("Home");
    press("Shift+End");
  };
  const expectQuantity = (qty: string) => {
    const input = ab(session, ["get", "value", field]);
    assert(input && typeof input === "object" && "value" in input);
    assert.equal(input.value, qty);
  };
  const openReview = () => {
    ab(session, ["wait", '[role="dialog"]', "--state", "detached"]);
    click("Review order");
    ab(session, ["wait", field]);
  };
  const expectBlocked = () => {
    const place = ab(session, ["eval", `Array.from(document.querySelectorAll('[role="dialog"] button'))
      .find(button => button.textContent.startsWith("Place order"))?.disabled`]) as { result: boolean };
    assert.equal(place.result, true, "A pending quantity must block the old quote");
  };

  click("Back to edit");
  ab(session, ["wait", '[role="dialog"]', "--state", "detached"]);
  for (const [width, height] of [["390", "844"], ["430", "932"], ["1440", "900"]]) {
    ab(session, ["set", "viewport", width, height]);
    ab(session, ["find", "label", quantityLabel, "fill", "2", "--exact"]);
    press("Tab");
    openReview();
    expectQuantity("2");
    selectQuantity();
    press("1");
    expectQuantity("1");
    expectBlocked();
    press("2");
    expectQuantity("12");
    press("Tab");
    expectBlocked();
    click("Apply quantity");
    openReview();
    expectQuantity("12");
    const total = ab(session, ["get", "text", '[aria-label="Order total"]']) as { text: string };
    assert.match(total.text, /Before tax\s*\$432\.00/);

    ab(session, ["wait", "--fn", `document.querySelector('[role="dialog"]').getAnimations().length === 0`]);
    for (const [verb, expected] of [["Increase", "14"], ["Decrease", "10"]]) {
      const button = `[role="dialog"] button[aria-label="${verb} IPA · 24-can case quantity"]`;
      const before = ab(session, ["get", "box", button]) as { x: number; y: number };
      ab(session, ["dblclick", button]);
      expectQuantity(expected);
      const after = ab(session, ["get", "box", button]) as { x: number; y: number };
      assert(after.x === before.x && after.y === before.y, `${verb} moved during repeated taps at ${width}px`);
      click("Cancel change");
      expectQuantity("12");
    }
    selectQuantity();
    press("Backspace");
    expectQuantity("");
    expectBlocked();
    const description = `document.getElementById(document.querySelector('${field}').getAttribute('aria-describedby'))?.textContent`;
    const empty = ab(session, ["eval", description]) as { result: string };
    assert.equal(empty.result, "Enter a quantity or use zero to remove.");
    press("1");
    press(".");
    press("5");
    const fractional = ab(session, ["eval", description]) as { result: string };
    assert.equal(fractional.result, "Enter a whole number of zero or more.");
    press("Enter");
    expectBlocked();
    click("Cancel change");
    expectQuantity("12");
    selectQuantity();
    press("Backspace");
    if (width !== "1440") {
      press("0");
      press("Enter");
      ab(session, ["wait", '[role="dialog"]', "--state", "detached"]);
      assertReviewEnabled(session, false);
    } else {
      press("2");
      press("4");
      press("Enter");
      openReview();
      expectQuantity("24");
    }
  }

  // Match the accessible action's stable prefix, not its variable amount or
  // optional "before tax" suffix. The role excludes unrelated page copy.
  ab(session, ["find", "role", "button", "click", "--name", "Place order ·"]);
  try {
    ab(session, ["wait", "--url", "**/portal/orders/*"]);
  } catch (err) {
    const page = ab(session, ["get", "text", "body"]) as { text: string };
    throw new Error(`${err instanceof Error ? err.message : String(err)}; page: ${page.text.slice(-1500)}`);
  }

  const submitted = ab(session, ["get", "url"]) as { url: string };
  const orderPath = new URL(submitted.url).pathname;
  const orderId = orderPath.split("/").at(-1);
  assert(isUuid(orderId) && orderPath === `/portal/orders/${orderId}`, `Submission did not open an order detail: ${submitted.url}`);
  const heading = ab(session, ["find", "role", "heading", "text", "--name", "ORD-"]) as { text: string };
  // The heading also holds the status badge.
  const orderNumber = heading.text.match(/ORD-\d+/)?.[0];
  assert(orderNumber, `Submitted order must have an assigned order number: ${heading.text}`);

  // The shell has another Order history link. Use the detail's exact
  // accessible link from its scoped snapshot, not an arbitrary first match.
  const detail = ab(session, ["snapshot", "-i", "-s", "#main"]) as { snapshot: string };
  const historyLinks = [...detail.snapshot.matchAll(/^\s*- link "Order history" \[ref=(e\d+)\]/gm)];
  assert.equal(historyLinks.length, 1, `Order detail must expose its Order history back link: ${detail.snapshot}`);
  ab(session, ["click", `@${historyLinks[0][1]}`]);
  ab(session, ["wait", "--url", "**/portal/orders"]);
  ab(session, ["wait", `a[href="${orderPath}"]`]);
  const history = ab(session, [
    "eval",
    `(() => {
      const links = Array.from(document.querySelectorAll(${JSON.stringify(`#main a[href="${orderPath}"]`)}));
      return links.map(link => ({
        title: link.querySelector('[data-slot="item-title"]')?.textContent.trim(),
        detail: link.querySelector('[data-slot="item-description"]')?.textContent.trim(),
      }));
    })()`,
  ]) as { result: { title: string; detail: string }[] };
  assert.equal(history.result.length, 1, `History must link exactly once to submitted order ${orderPath}: ${JSON.stringify(history)}`);
  assert.equal(history.result[0].title, orderNumber, "History must show the submitted order number on its own row");
  assert.match(history.result[0].detail, /^Placed(?: ·|$)/, `Submitted order ${orderNumber} has the wrong history status`);
  console.log(`[test:e2e] verified ${orderNumber} (${orderId}) in Order history: ${history.result[0].detail}`);
}

function assertReviewEnabled(session: string, expected: boolean) {
  const state = ab(session, [
    "eval",
    `Array.from(document.querySelectorAll('button'))
      .filter(button => button.textContent.trim() === 'Review order')
      .map(button => !button.disabled)`,
  ]) as { result: boolean[] };
  assert(state.result.length > 0 && state.result.every(enabled => enabled === expected),
    `Review order must be ${expected ? "enabled for the two-unit cart and default ship-to" : "disabled for an empty cart"}: ${JSON.stringify(state)}`);
}

async function isServerUp(): Promise<boolean> {
  try {
    const res = await fetch(`${BASE_URL}/login`, { signal: AbortSignal.timeout(2000) });
    return res.status < 500;
  } catch {
    return false;
  }
}

async function waitForServer(child: ChildProcess, timeoutMs = 60000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    assert(child.exitCode === null && child.signalCode === null, "Owned next dev exited before becoming ready");
    if (await isServerUp()) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`next dev did not become ready on ${BASE_URL} within ${timeoutMs}ms`);
}

function startDevServer(): ChildProcess {
  // detached so the process group (bun + the `next` it spawns) can be
  // killed together via a negative pid, instead of leaking `next`'s child.
  return spawn("bun", ["run", "dev", "--", "--hostname", "127.0.0.1", "-p", String(PORT)], {
    stdio: ["ignore", "inherit", "inherit"],
    detached: true,
  });
}

function stopDevServer(child: ChildProcess) {
  if (child.pid) {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      // already dead
    }
  }
}

async function main() {
  let dev: ChildProcess | null = null;
  let activeSession: string | null = null;
  const cleanup = () => {
    if (activeSession) closeSession(activeSession);
    if (dev) stopDevServer(dev);
  };
  process.on("SIGINT", () => {
    cleanup();
    process.exit(130);
  });
  process.on("SIGTERM", () => {
    cleanup();
    process.exit(143);
  });

  let passedEngine: Engine | null = null;
  let lastError: unknown = null;

  try {
    // Pin both the seed helpers and Next to the disposable stack. Never
    // accept inherited app credentials, even when CI is set in the shell.
    const local = existsSync(".env.test.local") ? readFileSync(".env.test.local", "utf8") : undefined;
    Object.assign(process.env, resolveTestEnv({}, local), { APP_URL: BASE_URL });
    await assertPortAvailable();
    console.log(`[test:e2e] starting next dev on port ${PORT}...`);
    dev = startDevServer();
    await waitForServer(dev);

    // Chrome-only by default: lightpanda's nightly can't drive React
    // controlled inputs yet (checked 2026-08-31), so the attempt is pure overhead. E2E_ENGINES=lightpanda,chrome re-enables
    // the fallback chain for re-testing newer nightlies.
    // ?? only covers undefined: E2E_ENGINES="" yielded [""] and the suite ran once
    // against a nameless engine, failing deep inside agent-browser. Trim too, so
    // "lightpanda, chrome" does not pass " chrome".
    const engines = (process.env.E2E_ENGINES || "chrome")
      .split(",")
      .map((e) => e.trim())
      .filter(Boolean) as Engine[];
    for (const engine of engines) {
      console.log(`[test:e2e] trying engine: ${engine}`);
      const session = `${SESSION_PREFIX}-${engine}`;
      activeSession = session;
      try {
        // Fresh seed per attempt: a partially-completed prior attempt can
        // never leave state (e.g. a submitted order) for this one to trip
        // over or false-positive on.
        const { customerEmail } = await seed();
        runFlow(session, engine, customerEmail);
        passedEngine = engine;
        break;
      } catch (err) {
        lastError = err;
        console.error(`[test:e2e] ${engine} engine failed: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        closeSession(session);
        activeSession = null;
      }
    }
  } finally {
    cleanup();
  }

  if (!passedEngine) {
    console.error(
      `[test:e2e] FAILED — every engine failed. Last error: ${lastError instanceof Error ? lastError.message : String(lastError)}`
    );
    process.exitCode = 1;
    return;
  }

  console.log(`[test:e2e] PASSED using engine: ${passedEngine}`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
