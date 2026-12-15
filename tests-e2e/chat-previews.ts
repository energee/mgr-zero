// bun tests-e2e/chat-previews.ts <local-origin> [--connected]
// Default: seeded disconnected brewery. --connected requires an existing genuinely connected local brewery.
// Both modes are provider-free: no connect, send, or preference-save actions are invoked.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { CHAT_PREVIEW_FIXTURES } from "../lib/chat/preview-fixtures";
import { localApp } from "./local-app";

const { browser: ab, signIn, open, wait, close } = localApp("chat-previews");
const connected = process.argv.includes("--connected");
const shots = process.env.MGR_E2E_SCREENSHOTS;
if (shots) mkdirSync(shots, { recursive: true });

function assertNoOverflow() {
  assert.equal(ab("eval", "document.documentElement.scrollWidth === document.documentElement.clientWidth").result, true, "Chat settings must not overflow horizontally");
}

function traversePreviewsByKeyboard() {
  const first = CHAT_PREVIEW_FIXTURES[0];
  ab("focus", `input[value=${JSON.stringify(first.id)}]`);
  ab("press", "Space");
  for (let index = 0; index < CHAT_PREVIEW_FIXTURES.length; index++) {
    const fixture = CHAT_PREVIEW_FIXTURES[index];
    assert.equal(ab("eval", `document.querySelector('input[value=${JSON.stringify(fixture.id)}]')?.checked`).result, true, `${fixture.title} was not selected by keyboard`);
    assert.equal(ab("eval", "document.activeElement?.matches(':focus-visible')").result, true, `${fixture.title} lost visible keyboard focus`);
    assert.equal(ab("eval", "document.querySelector('[data-chat-preview] section[aria-labelledby] h3')?.textContent").result, fixture.title);
    assert.equal(ab("eval", "[...document.querySelectorAll('[data-chat-preview] section[aria-labelledby] button')].every(button => button.disabled && button.textContent.includes('Preview'))").result, true, `${fixture.title} has an interactive sample action`);
    if (index < CHAT_PREVIEW_FIXTURES.length - 1) ab("press", "ArrowRight");
  }
}

try {
  signIn("/settings/chat");
  ab("network", "requests", "--clear");
  for (const width of [375, 1440]) {
    ab("set", "viewport", String(width), "1000");
    open("/settings/chat");
    ab("wait", "--text", "My notification preferences");
    if (connected) {
      assert.equal(ab("eval", "Boolean(document.querySelector('[data-chat-preview]'))").result, true, "--connected requires a genuinely connected LOCAL brewery; no integration state is fabricated by this script");
      ab("click", "[data-chat-preview] summary");
      wait("document.querySelector('[data-chat-preview] input[type=radio]')");
      traversePreviewsByKeyboard();
      assert.equal(ab("eval", "document.querySelector('[role=dialog]') === null").result, true, "Preview gallery must not open a real modal");
      ab("focus", 'input[value="fermentation-gated"]'); ab("press", "Space");
      assert.equal(ab("eval", "document.querySelector('[data-chat-preview] button[aria-disabled=true]')?.firstChild?.textContent").result, "Record reading");
      assert.match(ab("get", "text", "body").text, /Open this reading in MGR for now/);
      ab("focus", 'input[value="order-confirm-gated"]'); ab("press", "Space");
      assert.equal(ab("eval", "document.querySelector('[data-chat-preview] button[aria-disabled=true]')?.firstChild?.textContent").result, "Confirm order");
      assert.match(ab("get", "text", "body").text, /This order needs the full MGR review/);
    } else {
      assert.match(ab("get", "text", "body").text, /Not connected/, "Seeded brewery must honestly report disconnected Slack");
      assert.equal(ab("eval", "document.querySelector('[data-chat-preview]')").result, null, "Connected-only gallery must not appear for a disconnected brewery");
    }
    assertNoOverflow();
    if (shots) ab("screenshot", join(shots, `chat-settings-${connected ? "connected" : "disconnected"}-${width}.png`), "--full");
  }
  if (!connected) {
    ab("find", "role", "link", "click", "--name", "My notification preferences Personal reminders and quiet hours Open", "--exact");
    wait("location.pathname === '/settings/chat/preferences'");
    assert.match(ab("get", "text", "body").text, /Slack isn’t connected for your brewery yet/);
    assertNoOverflow();
  }
  const requests = JSON.stringify(ab("network", "requests"));
  assert(!requests.toLowerCase().includes("slack.com"), `Unexpected Slack request: ${requests}`);
  console.log(`Chat settings ${connected ? "connected preview keyboard and gated-action" : "disconnected and personal-preferences"} walkthrough passed at phone/desktop widths without Slack requests.`);
} finally {
  close();
}
