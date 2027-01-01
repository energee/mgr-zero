import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolveTestEnv } from "../scripts/test-env.mjs";
import { localApp } from "./local-app";

const PORT = 3104;
const BASE = `http://127.0.0.1:${PORT}`;
Object.assign(process.env, resolveTestEnv({}, readFileSync(".env.test.local", "utf8")), { APP_URL: BASE });
const SHOTS = "/tmp/mgr-remainder-evidence";
mkdirSync(SHOTS, { recursive: true });
const { browser: ab, open, close } = localApp("inventory-reversal", BASE);
const hasReversal = "Array.from(document.querySelectorAll('button')).some(b => b.textContent.startsWith('Reverse movement'))";
function noOverflow() {
  assert.equal(ab("eval", "document.documentElement.scrollWidth <= document.documentElement.clientWidth").result, true);
}
async function main() {
  const { makeBrewery, makeStaff, asUser, seedCatalog, seedLocation, sql } = await import("../tests/helpers");
  const { runCommand } = await import("../lib/commands/registry");
  await import("../lib/commands/all");
  const brewery = await makeBrewery("Exact reversal browser");
  const staff = await makeStaff(brewery.id);
  const sales = await makeStaff(brewery.id, "sales");
  const ctx = { db: await asUser(staff.email), userId: staff.id, breweryId: brewery.id, roles: ["admin" as const] };
  const cat = await seedCatalog(brewery.id, { sku: "Browser exact keg", packageType: "keg", bblPerUnit: 0.5 });
  const loc = await seedLocation(brewery.id);
  const originals: string[] = [];
  for (const [qty, type] of [[5, "adjustment"], [-1, "loss"]] as const) {
    const row = await runCommand("record_movement", { skuId: cat.skuId, locationId: loc.id, binId: loc.binId, qty, type }, ctx) as { id: string };
    originals.push(row.id);
  }
  // Restore enough stock and leave one reversible entry for the Sales check.
  const remaining = await runCommand("record_movement", { skuId: cat.skuId, locationId: loc.id, binId: loc.binId, qty: 1, type: "adjustment" }, ctx) as { id: string };
  const server = spawn("bun", ["run", "dev", "--", "--hostname", "127.0.0.1", "-p", String(PORT)], { detached: true, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
  let serverLog = "";
  server.stdout?.on("data", data => { serverLog += data.toString(); });
  server.stderr?.on("data", data => { serverLog += data.toString(); });
  const login = (email: string) => {
    ab("open", `${BASE}/login`); ab("snapshot", "-i");
    ab("find", "label", "Email", "fill", email);
    ab("find", "label", "Password", "fill", "test-password-1", "--exact");
    ab("find", "role", "button", "click", "--name", "Sign in", "--exact");
    ab("wait", "--url", "**/");
  };
  try {
    const until = Date.now() + 60000;
    let ready = false;
    while (Date.now() < until) {
      try { if ((await fetch(`${BASE}/login`)).status < 500) { ready = true; break; } } catch { /* server starting */ }
      await new Promise(r => setTimeout(r, 500));
    }
    assert(ready, "server did not start");
    assert(serverLog.includes(BASE), "verify owned server port");
    // Compile the protected routes before the browser's sign-in and navigation deadlines.
    for (const path of ["/", "/inventory", `/inventory/${cat.skuId}`]) {
      const response = await fetch(`${BASE}${path}`, { redirect: "manual" });
      assert(response.status < 500, `Cannot load ${path}: ${response.status}`);
      await response.body?.cancel();
    }
    login(staff.email);
    ab("set", "viewport", "1440", "900");
    open("/inventory");
    ab("click", `table a[href="/inventory/${cat.skuId}"]`);
    ab("wait", `#movement-${remaining.id} button`);
    for (const [index, width] of [1440, 375].entries()) {
      ab("set", "viewport", String(width), "900"); ab("snapshot", "-i"); noOverflow();
      ab("screenshot", `${SHOTS}/reversal-${width}-detail.png`, "--full");
      ab("click", `#movement-${originals[index]} button`); ab("snapshot", "-i");
      ab("find", "label", "Correction note", "fill", `Browser exact ${width}`);
      noOverflow(); ab("screenshot", `${SHOTS}/reversal-${width}-form.png`, "--full");
      ab("find", "role", "button", "click", "--name", "Confirm reversal", "--exact");
      ab("wait", `#movement-${originals[index]} a`); ab("snapshot", "-i");
      const readback = sql(`select qty||':'||bbl||':'||package_type||':'||coalesce(lot_id::text,'NULL')||':'||bin_id from inventory_movements where compensates_id='${originals[index]}'`);
      assert.equal(readback.length, 1);
      assert(readback[0].startsWith(index ? "1.00:0.50000000:keg:NULL:" : "-5.00:-2.50000000:keg:NULL:"));
      assert(readback[0].endsWith(loc.binId));
      writeFileSync(`${SHOTS}/reversal-${width}-readback.txt`, readback.join("\n"));
    }
    assert.equal(ab("eval", hasReversal).result, true);
    ab("click", `#movement-${originals[0]} a`);
    ab("wait", "--url", `**/inventory/${cat.skuId}?movement=${originals[0]}`);
    ab("wait", "--text", "Open original");
    close(); login(sales.email);
    open(`/inventory/${cat.skuId}`);
    ab("wait", `#movement-${remaining.id}`);
    assert.match(ab("get", "text", `#movement-${remaining.id}`).text, /Read only/);
    assert.equal(ab("eval", hasReversal).result, false);
    noOverflow(); ab("screenshot", `${SHOTS}/reversal-sales.png`, "--full");
    console.log("Passed desktop/phone exact reversal, linked history, Sales readonly, no overflow and SQL readback.");
  } catch (error) {
    writeFileSync(`${SHOTS}/reversal-browser-failure.txt`, JSON.stringify(ab("snapshot")));
    ab("screenshot", `${SHOTS}/reversal-browser-failure.png`, "--full");
    throw error;
  } finally {
    try { close(); } catch { /* close owned browser */ }
    if (server.pid) { try { process.kill(-server.pid, "SIGTERM"); } catch { /* already stopped */ } }
    writeFileSync(`${SHOTS}/reversal-server.log`, serverLog);
  }
}
await main();
