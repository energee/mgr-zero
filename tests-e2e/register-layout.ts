// bun tests-e2e/register-layout.ts <local-origin>
// Seeded admin plus explicit existing local superadmin credentials; no database writes or AI prompts.
import assert from "node:assert/strict";
import { localApp } from "./local-app";

const { browser, signIn, open, wait, close } = localApp("register-layout");

try {
  signIn("/batches");
  assert.equal(browser("eval", "document.querySelector('button[aria-keyshortcuts]')").result, null, "Ordinary admin must not receive Ask MGR controls");
  close();
  signIn("/batches", "superadmin");
  for (const [name, path] of [["Batches", "/batches"], ["Price groups", "/pricing"]]) {
    // 110%, 250%, and 300% equivalents of a 1280 × 800 desktop, plus a phone.
    for (const [width, height] of [[1280, 800], [1164, 727], [512, 320], [427, 267], [390, 844]]) {
      browser("set", "viewport", String(width), String(height));
      open(path);
      browser("wait", "--text", name);
      browser("find", "role", "button", "text", "--name", "Ask MGR", "--exact");
      const result = browser("eval", `(() => {
        const page = document.querySelector('[data-mgr-page-scroll]');
        const rect = page.getBoundingClientRect();
        const handle = document.querySelector('button[aria-keyshortcuts]');
        const h = handle.getBoundingClientRect();
        const nav = document.querySelector('nav[aria-label=Tabs]');
        const n = nav.getBoundingClientRect();
        const strip = page.querySelector('[role=tablist]');
        const tables = [...page.querySelectorAll('[data-slot=table-container]')].filter(e => e.getBoundingClientRect().width > 0);
        return {
          documentOverflow: document.documentElement.scrollWidth > innerWidth,
          pageOverflow: page.scrollWidth > page.clientWidth,
          tableOverflows: tables.map(e => e.scrollWidth - e.clientWidth),
          pageBottom: rect.bottom, navTop: n.top,
          bottomBand: innerHeight - rect.bottom,
          handleReachable: handle.contains(document.elementFromPoint(h.x+h.width/2,h.y+h.height/2)),
          strip: strip && { overflowY: getComputedStyle(strip).overflowY, scrollbarWidth: getComputedStyle(strip).scrollbarWidth, role: strip.getAttribute('role') },
        };
      })()`).result;
      console.log(JSON.stringify({ name, width, height, ...result }));
      assert.equal(result.documentOverflow, false, `${name} ${width}: document overflow`);
      if (name === "Batches") {
        assert.equal(result.pageOverflow, false, `${name} ${width}: page overflow`);
        assert.ok(result.tableOverflows.every((overflow: number) => overflow <= 1), `${name} ${width}: fitting tables must not scroll horizontally`);
      } else {
        assert.equal(result.strip.overflowY, "hidden", "Pricing channel strip is horizontal only");
        assert.equal(result.strip.scrollbarWidth, "none", "Pricing channel strip hides native scrollbar chrome");
        assert.equal(result.strip.role, "tablist");
      }
      assert.equal(result.handleReachable, true, `${name} ${width}: header conversation control is reachable`);
      if (width < 768) {
        assert.ok(result.bottomBand <= 50, `${name} ${width}: only one bottom row is reserved`);
        assert.ok(Math.abs(result.pageBottom - result.navTop) <= 1, "Page ends above navigation");
      }
    }
  }
  browser("focus", 'button[aria-keyshortcuts]');
  browser("press", "Enter");
  wait("document.querySelector('[data-mgr-composer]') && getComputedStyle(document.querySelector('[data-mgr-composer]')).display !== 'none'");
  browser("find", "role", "button", "click", "--name", "Back to page", "--exact");
  wait("getComputedStyle(document.querySelector('[data-mgr-composer]')).display === 'none'");
  assert.equal(browser("eval", "document.activeElement.textContent.trim()").result, "Ask MGR", "Closing the conversation returns focus to its header trigger");
  console.log("Register layout passed: real batch/pricing pages, reflow, reachable header conversation, keyboard open/close and return focus.");
} finally {
  close();
}
