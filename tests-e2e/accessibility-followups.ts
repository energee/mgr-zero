// bun tests-e2e/accessibility-followups.ts <local-origin>
// Uses seeded forms without saving; desktop-chat checks require explicit existing local superadmin credentials.
import assert from "node:assert/strict";
import { localApp } from "./local-app";

const { browser: ab, open, signIn, wait, close } = localApp("accessibility");

function focusedCalendarDay() {
  return ab("eval", `(() => {
    const active = document.activeElement;
    const popup = active.closest('[data-slot=popover-content]');
    if (!popup || !active.dataset.day) return null;
    const rect = active.getBoundingClientRect(), bounds = popup.getBoundingClientRect();
    return {
      day: active.dataset.day, scrollTop: popup.scrollTop,
      insidePopup: rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1 && rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1,
      insideViewport: rect.left >= -1 && rect.right <= innerWidth + 1 && rect.top >= -1 && rect.bottom <= innerHeight + 1,
    };
  })()`).result;
}

function checkDesktopTab(direction: "Tab" | "Shift+Tab") {
  ab("find", "role", "button", "click", "--name", "Ask MGR", "--exact");
  // The Settings list reaches under the panel on the right; Team, on the left, stays uncovered.
  ab("focus", '[data-mgr-page-scroll] a[href="/settings/team"]');
  assert.equal(ab("eval", "document.querySelector('button[aria-keyshortcuts]').getAttribute('aria-expanded')").result, "true", "Uncovered page controls must remain usable beside desktop chat");
  const bounds = ab("eval", "document.querySelector('[data-mgr-composer]').getBoundingClientRect().toJSON()").result;
  for (let stop = 0; stop < 80; stop++) {
    ab("press", direction);
    const focus = ab("eval", `(async () => {
      const { promise, resolve } = Promise.withResolvers();
      requestAnimationFrame(() => requestAnimationFrame(resolve));
      await promise;
      const active = document.activeElement;
      const rect = active.getBoundingClientRect();
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      const top = document.elementFromPoint(x, y);
      return {
        open: document.querySelector('button[aria-keyshortcuts]').getAttribute('aria-expanded') === 'true',
        x, y, visible: top === active || active.contains(top),
        name: active.getAttribute('aria-label') || active.textContent.trim(),
      };
    })()`).result;
    if (!focus.open) {
      assert(focus.x >= bounds.left && focus.x <= bounds.right && focus.y >= bounds.top && focus.y <= bounds.bottom, `${direction} must actually reach a control previously covered by the panel`);
      assert(focus.visible, `${direction} must leave the reached control visible and focused`);
      console.log(`${direction}: Ask MGR yielded to covered control ${focus.name}`);
      return;
    }
  }
  assert.fail(`${direction} did not reach a page control covered by Ask MGR`);
}

try {
  ab("set", "viewport", "1440", "1000");
  signIn("/settings/production");
  wait("document.querySelector('form[aria-label=\"Production defaults\"]')");
  for (const label of ["Reading overdue after (hours)", "Days to package"]) {
    const selector = `input[aria-label=${JSON.stringify(label)}]`;
    const before = Number(ab("get", "value", selector).value);
    ab("find", "role", "button", "click", "--name", `Increase ${label}`, "--exact");
    wait(`Number(document.querySelector(${JSON.stringify(selector)}).value) === ${before + 1}`);
    ab("find", "role", "button", "click", "--name", `Decrease ${label}`, "--exact");
    wait(`Number(document.querySelector(${JSON.stringify(selector)}).value) === ${before}`);
  }
  open("/settings/fulfillment");
  wait("document.querySelector('#portal-warehouse')");
  const snapshot = ab("snapshot").snapshot;
  assert.match(snapshot, /combobox "Portal fulfillment warehouse"/);
  const requiredMarker = ab("eval", `getComputedStyle(document.querySelector('#portal-warehouse').closest('[data-slot=field]').querySelector('[data-slot=field-label]'), '::after').content`).result;
  assert.match(requiredMarker, /required/, "Required picker must have a visible label marker");
  ab("set", "viewport", "320", "256");
  open("/settings/brewery");
  wait("document.querySelector('form[aria-label=\"Brewery details\"]')");
  assert(ab("eval", "document.documentElement.scrollWidth <= document.documentElement.clientWidth").result, "Brewery details must reflow at the 320 CSS-pixel viewport used for 400% zoom");
  assert(ab("eval", "Array.from(document.querySelectorAll('[data-mgr-page-scroll]')).every(x => x.scrollWidth <= x.clientWidth)").result, "Brewery details content must not require horizontal scrolling");
  ab("find", "role", "button", "click", "--name", "Books opened on");
  wait("document.querySelector('[data-slot=popover-content]')?.contains(document.activeElement)");
  let calendarFocus = focusedCalendarDay();
  for (let stop = 0; !calendarFocus && stop < 8; stop++) {
    ab("press", "Tab");
    calendarFocus = focusedCalendarDay();
  }
  assert(calendarFocus, "Tab must reach a calendar day");
  let calendarScrolled = false;
  for (let week = 0; week < 6; week++) {
    const previous = calendarFocus;
    ab("keydown", "ArrowDown");
    try {
      wait(`document.activeElement?.dataset.day !== ${JSON.stringify(previous.day)}`);
      calendarFocus = focusedCalendarDay();
      if (!calendarFocus?.insidePopup || !calendarFocus.insideViewport) {
        assert.fail(`Focused calendar day must stay inside both popup and viewport: ${JSON.stringify(calendarFocus)}`);
      }
      calendarScrolled ||= calendarFocus.scrollTop !== previous.scrollTop;
    } finally {
      ab("keyup", "ArrowDown");
    }
  }
  assert(calendarScrolled, "Native calendar keyboard navigation must scroll to keep weeks reachable");
  ab("press", "Escape");
  wait("!document.querySelector('[data-slot=popover-content]')");
  ab("set", "viewport", "1440", "1000");
  open("/settings/channels");
  wait("document.querySelector('[data-mgr-page-scroll] button')");
  ab("find", "role", "button", "click", "--name", "Add channel", "--exact");
  const fee = 'input[aria-label="One-way keg fee ($)"]';
  wait(`document.querySelector(${JSON.stringify(fee)})`);
  const feeBefore = Number(ab("get", "value", fee).value);
  ab("find", "role", "button", "click", "--name", "Increase One-way keg fee ($)", "--exact");
  wait(`Number(document.querySelector(${JSON.stringify(fee)}).value) === ${feeBefore + 1}`);
  ab("find", "role", "button", "click", "--name", "Decrease One-way keg fee ($)", "--exact");
  wait(`Number(document.querySelector(${JSON.stringify(fee)}).value) === ${feeBefore}`);
  open("/catalog");
  ab("wait", "--text", "New format");
  ab("find", "role", "button", "click", "--name", "New format", "--exact");
  ab("find", "role", "combobox", "click", "--name", "Container", "--exact");
  ab("find", "role", "option", "click", "--name", "Can", "--exact");
  wait("document.querySelector('[role=radiogroup][aria-label=\"Size of one container unit\"]')");
  ab("find", "role", "radio", "click", "--name", "bbl", "--exact");
  wait("document.querySelector('[role=radio][value=bbl]')?.getAttribute('aria-checked') === 'true'");
  assert.equal(new URL(ab("get", "url").url).pathname, "/catalog", "A unit choice must keep the live format editor open");
  assert.equal(ab("eval", "document.activeElement?.getAttribute('role') === 'radio' && document.activeElement?.getAttribute('value')").result, "bbl", "Selecting a unit must retain the chosen radio's focus for arrow-key navigation");
  ab("keydown", "ArrowLeft");
  try {
    wait("document.querySelector('[role=radio][value=gal]')?.getAttribute('aria-checked') === 'true'");
  } finally {
    ab("keyup", "ArrowLeft");
  }
  close();
  signIn("/settings", "superadmin");
  ab("set", "viewport", "1440", "1000");
  checkDesktopTab("Tab");
  checkDesktopTab("Shift+Tab");
  console.log("Accessibility passed on live forms: contextual one-step quantities, required picker label, forward/reverse Tab past desktop chat, unit-radio focus, and 320 CSS-pixel Brewery details/calendar reflow.");
} finally {
  close();
}
