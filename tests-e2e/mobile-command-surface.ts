// bun tests-e2e/mobile-command-surface.ts <local-origin>
// Set MGR_E2E_OCCUPANCY_ID, MGR_E2E_STARTED_RUN_ID, MGR_E2E_CLOSED_RUN_ID from the local seed output.
// Opens real forms and edits unsaved fields only. Never records a reading/count or closes/corrects a run.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { localApp } from "./local-app";

const { browser, open, signIn, wait, close } = localApp("mobile-surface");
const occupancyId = process.env.MGR_E2E_OCCUPANCY_ID;
const startedRunId = process.env.MGR_E2E_STARTED_RUN_ID;
const closedRunId = process.env.MGR_E2E_CLOSED_RUN_ID;
assert(occupancyId && startedRunId && closedRunId, "Pass active occupancy, started packaging run, and correction-eligible closed run IDs from the local seed output via MGR_E2E_OCCUPANCY_ID, MGR_E2E_STARTED_RUN_ID, MGR_E2E_CLOSED_RUN_ID");
const shots = process.env.MGR_E2E_SCREENSHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const forms: readonly (readonly [string, string, string])[] = [
  ["Fermentation reading", `/cellar/${occupancyId}/reading`, "Save reading"],
  ["Cycle count", "/materials", "Record count"],
];
const runs: readonly (readonly [string, string])[] = [["Started run", startedRunId], ["Closed run", closedRunId]];

try {
  for (const coarse of [false, true]) {
    if (coarse) close();
    // The launch flag asks Chromium for native coarse-pointer sizing; viewport alone does not.
    browser("set", "viewport", "390", "844", "--args", `--blink-settings=primaryPointerType=${coarse ? 2 : 4}`);
    signIn();
    for (const [name, path, action] of forms) {
      for (const [width, height] of [[390, 844], [390, 500], [1024, 768]]) {
        browser("set", "viewport", String(width), String(height));
        open(path);
        if (name === "Cycle count") {
          // Wait for the phone sheet to replace the server-rendered dialog before clicking.
          const count = width < 768
            ? 'main [role=listitem] dd button[data-slot=sheet-trigger]:last-child'
            : 'main tbody td button[data-slot=dialog-trigger]:last-child';
          wait(`document.querySelector('${count}')?.textContent.trim() === "Count"`);
          browser("find", "first", count, "click");
        }
        browser("wait", "--text", action);
        wait("document.querySelector('[data-slot=sheet-content],[data-slot=dialog-content]')");
        wait("!document.querySelector('[data-slot=sheet-content],[data-slot=dialog-content]').getAnimations().some(animation => animation.playState === 'running')");
        if (name === "Cycle count") {
          browser("find", "role", "combobox", "click", "--name", "Location", "--exact");
          wait("document.querySelector('[role=listbox]')");
          const popup = browser("eval", `(() => {
            const list = document.querySelector('[role=listbox]');
            const surface = document.querySelector('[data-slot=sheet-content],[data-slot=dialog-content]');
            const item = list.querySelector('[role=option]:not([data-disabled])');
            const i = item.getBoundingClientRect();
            const hit = document.elementFromPoint(i.x + i.width / 2, i.y + i.height / 2);
            return Number(getComputedStyle(list.parentElement).zIndex) >= Number(getComputedStyle(surface).zIndex) && (hit === item || item.contains(hit));
          })()`).result;
          assert.equal(popup, true, "Count Location Select opens above the real command surface");
          browser("press", "Escape");
          assert.equal(browser("eval", "[...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Record count').disabled").result, true, "An untouched real count must not be recordable");
          const system = browser("eval", "document.querySelector('[role=dialog] [role=group][aria-label]').textContent.match(/system ([\\d,.]+)/)?.[1]").result;
          assert(system, "Count preview must show the bin's real system quantity");
          browser("fill", '[role=dialog] input[type=number]', system.replaceAll(",", ""));
          wait("[...document.querySelectorAll('button')].some(button => button.textContent.trim() === 'Record count' && !button.disabled)");
          browser("focus", '[role=dialog] input[type=number]');
        } else {
          browser("find", "label", "Temperature (°F)", "fill", "68");
        }
        // Reduced viewport represents keyboard space, not a claim about the physical OS keyboard.
        const result: { coarse: boolean; visible: boolean; covering: string[]; reachable: boolean } = browser("eval", `(() => {
          const button = [...document.querySelectorAll('button')].find(e => e.textContent.trim() === ${JSON.stringify(action)});
          const surface = button.closest('[data-slot=sheet-content],[data-slot=dialog-content]');
          const body = [...surface.children].find(e => getComputedStyle(e).overflowY === 'auto');
          if (!body) throw new Error('Command surface is missing its scroll body');
          body.scrollTop = body.scrollHeight;
          const r = button.getBoundingClientRect();
          const z = Number(getComputedStyle(surface).zIndex);
          const covering = [...document.querySelectorAll('nav[aria-label=Tabs],[data-mgr-composer]')].filter(e => {
            const c = e.getBoundingClientRect();
            return c.width > 0 && c.height > 0 && c.left < r.right && c.right > r.left && c.top < r.bottom && c.bottom > r.top && Number(getComputedStyle(e).zIndex) > z;
          });
          const points = [[r.x+r.width/2,r.y+r.height/2],[r.left+2,r.y+r.height/2],[r.right-2,r.y+r.height/2],[r.x+r.width/2,r.top+2],[r.x+r.width/2,r.bottom-2]];
          return { coarse: matchMedia('(pointer: coarse)').matches, visible: r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight, covering: covering.map(e => e.getAttribute('aria-label') || e.dataset.slot), reachable: points.every(([x,y]) => { const hit = document.elementFromPoint(x,y); return hit === button || button.contains(hit); }) };
        })()`).result;
        assert.equal(result.coarse, coarse, "Pointer emulation must match scenario");
        assert.equal(result.visible, true, `${name} ${width}x${height}: action outside viewport`);
        assert.deepEqual(result.covering, [], `${name} ${width}x${height}: chrome paints above action`);
        assert.equal(result.reachable, true, `${name} ${width}x${height}: action hit target`);
        if (shots) browser("screenshot", join(shots, `${name === "Cycle count" ? "count" : "reading"}-${width}x${height}-${coarse ? "coarse" : "fine"}.png`));
        console.log(JSON.stringify({ name, width, height, ...result }));
      }
    }
    // Packaging controls are inline, rather than CommandForm modals.
    for (const [name, runId] of runs) {
      browser("set", "viewport", "1280", "577");
      open(`/packaging/${runId}`);
      browser("wait", "--text", name === "Started run" ? "Finished goods bin" : "Correction reason");
      if (name === "Started run") {
        wait(`document.querySelector('[aria-label="Finished goods location"]:enabled')`);
        browser("find", "role", "combobox", "click", "--name", "Finished goods location", "--exact");
        browser("find", "role", "option", "click", "--name", "Demo Warehouse", "--exact");
        wait("!document.querySelector('[role=listbox]')");
      } else {
        wait(`document.querySelector('input[aria-label="Correction reason"]:enabled')`);
        browser("find", "label", "Correction reason", "fill", "Review observed material loss");
      }
      const measurement: { coarse: boolean; disabled: boolean; chatVisible: boolean; reachable: boolean; contained: boolean; overflow: boolean } = browser("eval", `(() => {
        const control = ${name === "Started run" ? "document.querySelector('[aria-label=\"Finished goods bin\"]')" : "[...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Correct material actuals')"};
        const scroller = document.querySelector('[data-mgr-page-scroll]');
        control.scrollIntoView({ block: 'center' });
        const bounds = scroller.getBoundingClientRect();
        const r = control.getBoundingClientRect();
        const composer = document.querySelector('[data-mgr-composer]')?.getBoundingClientRect();
        const points = [[r.x+r.width/2,r.y+r.height/2],[r.left+2,r.y+r.height/2],[r.right-2,r.y+r.height/2],[r.x+r.width/2,r.top+2],[r.x+r.width/2,r.bottom-2]];
        return {
          coarse: matchMedia('(pointer: coarse)').matches, disabled: control.disabled,
          chatVisible: Boolean(composer && composer.width > 0 && composer.height > 0),
          reachable: points.every(([x,y]) => { const hit = document.elementFromPoint(x,y); return hit === control || control.contains(hit); }),
          contained: r.top >= bounds.top && r.bottom <= bounds.bottom,
          overflow: document.documentElement.scrollWidth > innerWidth,
        };
      })()`).result;
      assert.equal(measurement.coarse, coarse);
      assert.equal(measurement.disabled, false, `${name}: control is enabled`);
      assert.equal(measurement.chatVisible, false, `${name}: closed chat must not cover page controls`);
      assert.equal(measurement.contained, true, `${name}: control within page scroll region`);
      assert.equal(measurement.reachable, true, `${name}: control center and edges are reachable`);
      assert.equal(measurement.overflow, false, `${name}: no document overflow`);
      if (name === "Started run") {
        browser("find", "role", "combobox", "click", "--name", "Finished goods bin", "--exact");
        wait("document.querySelector('[role=listbox] [role=option]')");
        browser("press", "ArrowDown");
        browser("press", "Enter");
        wait("!document.querySelector('[role=listbox]')");
      }
      // Unlike the former simulator, correction would post a real ledger write: do not click it.
      if (shots) browser("screenshot", join(shots, `packaging-${name === "Started run" ? "started" : "closed"}-${coarse ? "coarse" : "fine"}.png`));
      console.log(JSON.stringify({ name, ...measurement }));
    }
  }
  browser("set", "viewport", "390", "844");
  open("/");
  wait("document.querySelector('nav[aria-label=Tabs] a')");
  const tabs = browser("eval", `(() => {
    const nav = document.querySelector('nav[aria-label=Tabs]');
    const chat = document.querySelector('[data-mgr-composer]')?.getBoundingClientRect();
    return { navZ: Number(getComputedStyle(nav).zIndex), chatVisible: Boolean(chat && chat.width > 0 && chat.height > 0), reachable: [...nav.querySelectorAll('a')].every(a => { const r = a.getBoundingClientRect(); const hit = document.elementFromPoint(r.right-12,r.y+r.height/2); return a === hit || a.contains(hit); }) };
  })()`).result;
  assert.equal(tabs.chatVisible, false, "Closed chat must not cover phone navigation");
  assert.ok(tabs.navZ < 50, "Phone navigation stays below modal forms");
  assert.equal(tabs.reachable, true, "Phone tabs remain usable");
  console.log("Mobile surfaces passed: reading/count actions, Location popup, inline packaging bin/correction controls, fine/coarse pointers and phone navigation on real seeded records.");
} finally {
  close();
}
