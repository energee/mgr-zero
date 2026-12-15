// bun tests-e2e/ask-mgr-navigation.ts <local-origin>
// Requires explicit local superadmin credentials; never sends an AI prompt or a domain write.
import assert from "node:assert/strict";
import { localApp } from "./local-app";

const { browser, wait, signIn, close } = localApp("chat-navigation");
const evaluate = (expression: string) => browser("eval", expression).result;
const panel = 'document.querySelector("[data-mgr-composer]")';
const prompt = 'textarea[aria-label="Ask MGR"]';

try {
  browser("set", "viewport", "1280", "800");
  signIn();
  assert.equal(evaluate('document.querySelector("button[aria-keyshortcuts]")'), null, "Ordinary admin must not receive restricted Ask MGR controls");
  close();
  signIn("/", "superadmin");
  browser("wait", "--text", "Ask MGR");
  browser("find", "role", "button", "click", "--name", "Ask MGR", "--exact");
  browser("fill", prompt, "Keep this draft while I use the page");
  const pageWidth = evaluate('document.querySelector("[data-mgr-page-scroll]").getBoundingClientRect().width');
  browser("find", "role", "button", "click", "--name", "Back to page", "--exact");
  wait(`getComputedStyle(${panel}).display === "none"`);
  assert.equal(evaluate('document.querySelector("[data-mgr-page-scroll]").getBoundingClientRect().width'), pageWidth, "Chat must not resize the page");
  assert.equal(evaluate("document.activeElement.textContent"), "Ask MGR", "Closing chat returns focus to Ask MGR");
  browser("find", "role", "button", "click", "--name", "Ask MGR", "--exact");
  assert.equal(browser("get", "value", prompt).value, "Keep this draft while I use the page", "Closing chat must retain its unsent message");

  // Radix foreground modals and the Base UI chat panel receive the same Escape event.
  browser("find", "role", "button", "click", "--name", "Me", "--exact");
  wait('document.querySelector("[data-slot=dialog-content]")');
  browser("press", "Escape");
  wait('!document.querySelector("[data-slot=dialog-content]")');
  assert.notEqual(evaluate(`getComputedStyle(${panel}).display`), "none", "Escape must close only the foreground modal, not chat behind it");

  // A desktop user can focus the uncovered page before rotating to a modal phone layout.
  for (let stops = 0; stops < 20 && evaluate("document.activeElement.textContent.trim()") !== "Search"; stops++) {
    browser("press", "Shift+Tab");
  }
  assert.equal(evaluate("document.activeElement.textContent.trim()"), "Search", "Reverse Tab must reach the uncovered Search control");
  assert.equal(evaluate(`${panel}.contains(document.activeElement)`), false);
  browser("set", "viewport", "390", "844");
  wait(`${panel}.contains(document.activeElement)`);
  assert.equal(evaluate("document.activeElement.tagName"), "DIV", "Entering phone chat should focus the panel, not summon the keyboard");
  assert.equal(browser("get", "value", prompt).value, "Keep this draft while I use the page", "Responsive mode changes must not remount the conversation");
  browser("press", "Tab");
  assert.equal(evaluate("document.activeElement.textContent"), "Back to page", "Phone chat must restore reachable tab stops after desktop focus leaves the panel");
  browser("press", "Shift+Tab");
  assert.equal(evaluate(`${panel}.contains(document.activeElement)`), true, "Phone chat must contain keyboard focus");
  assert.equal(evaluate("document.documentElement.scrollWidth > innerWidth"), false, "Phone chat must fit the viewport");
  browser("find", "role", "button", "click", "--name", "Back to page", "--exact");
  wait(`getComputedStyle(${panel}).display === "none"`);
  assert.equal(evaluate("document.activeElement.textContent"), "Ask MGR");

  // A foreground form keeps accessibility and focus ownership across a breakpoint change.
  browser("set", "viewport", "1280", "800");
  browser("find", "role", "button", "click", "--name", "Ask MGR", "--exact");
  browser("find", "role", "button", "click", "--name", "Me", "--exact");
  wait('document.querySelector("[data-slot=dialog-content]")');
  browser("set", "viewport", "390", "844");
  assert.equal(evaluate('document.querySelector("[data-slot=dialog-content]").closest("[aria-hidden=true]") === null'), true, "Foreground Me must remain exposed to assistive technology");
  assert.equal(evaluate('document.querySelector("[data-slot=dialog-content]").contains(document.activeElement)'), true, "Foreground Me must retain focus");
  browser("press", "Escape");
  wait('!document.querySelector("[data-slot=dialog-content]")');
  wait(`${panel}.contains(document.activeElement)`);
  browser("press", "Tab");
  assert.equal(evaluate("document.activeElement.textContent"), "Back to page", "Closing the foreground form must restore usable phone chat");
  assert.equal(browser("get", "value", prompt).value, "Keep this draft while I use the page", "Foreground forms and responsive transitions must retain the draft");
  browser("find", "role", "button", "click", "--name", "Back to page", "--exact");
  wait(`getComputedStyle(${panel}).display === "none"`);

  console.log("Ask MGR navigation passed: ordinary-admin exclusion, draft retention, stable page width, foreground modal ownership, responsive tab navigation, mobile focus containment, and return focus.");
} finally {
  close();
}
