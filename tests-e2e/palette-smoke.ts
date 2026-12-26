// bun tests-e2e/palette-smoke.ts <local-origin>
// Exercises live authorized Search, SKU picker, and material Select without saving.
import assert from "node:assert/strict";
import { localApp } from "./local-app";

const { browser: ab, open, signIn, wait, close } = localApp("palette");
const sku = "Demo Lantern Pale Ale · 16 oz case";

function openSearch() {
  ab("find", "role", "button", "click", "--name", "Search", "--exact");
  wait("document.querySelector('[cmdk-input]')");
}

function luminance(rgb: number[]) {
  const [r, g, b] = rgb.map(value => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return r * 0.2126 + g * 0.7152 + b * 0.0722;
}
function contrast(a: number[], b: number[]) {
  const light = luminance(a);
  const dark = luminance(b);
  return (Math.max(light, dark) + 0.05) / (Math.min(light, dark) + 0.05);
}
function checkHighlight(selector: string) {
  wait(`document.querySelector(${JSON.stringify(selector)})`);
  const style = ab("eval", `(() => {
    const row = document.querySelector(${JSON.stringify(selector)});
    const active = getComputedStyle(row);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d');
    const rgb = color => {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      return Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3);
    };
    return {
      width: parseFloat(active.outlineWidth), line: active.outlineStyle,
      offset: parseFloat(active.outlineOffset),
      ring: rgb(active.outlineColor), fill: rgb(active.backgroundColor),
      text: rgb(active.color),
      details: Array.from(row.querySelectorAll('.text-muted-foreground'), detail => rgb(getComputedStyle(detail).color)),
      surface: rgb(getComputedStyle(document.documentElement).getPropertyValue('--popover')),
    };
  })()`).result;
  assert(style.width >= 2 && style.line === "solid" && style.offset <= -2, "Active option needs an unclipped solid outline");
  assert(contrast(style.ring, style.fill) >= 3, "Outline must contrast with the active fill");
  assert(contrast(style.ring, style.surface) >= 3, "Outline must contrast with the surrounding list");
  assert(contrast(style.text, style.fill) >= 4.5, "Active option text must remain readable");
  for (const detail of style.details) {
    assert(contrast(detail, style.fill) >= 4.5, "Active option descriptions must remain readable");
  }
}

try {
  signIn();
  ab("set", "viewport", "1440", "1000");
  openSearch();
  ab("fill", "[cmdk-input]", "zzzz-no-match");
  wait("document.querySelector('[cmdk-empty]')?.textContent.includes('No pages or records found')");
  const beforeEmptyEnter = ab("get", "url").url;
  ab("press", "Enter");
  wait("Array.from(document.querySelectorAll('[role=status]')).some(x => x.textContent === '0 results')");
  assert.equal(ab("get", "url").url, beforeEmptyEnter, "Enter with no matches must not navigate");
  assert.equal(ab("eval", "Boolean(document.querySelector('[cmdk-input]'))").result, true, "Empty search stays open for recovery");
  ab("fill", "[cmdk-input]", "Demo Lantern");
  wait("document.querySelectorAll('[cmdk-item]').length >= 2 && !document.querySelector('[aria-label=\"Loading results\"]')");
  const first = ab("eval", "document.querySelector('[cmdk-item][aria-selected=true]').getAttribute('data-value')").result;
  ab("press", "ArrowDown");
  wait(`document.querySelector('[cmdk-item][aria-selected=true]')?.getAttribute('data-value') !== ${JSON.stringify(first)}`);
  ab("press", "ArrowUp");
  wait(`document.querySelector('[cmdk-item][aria-selected=true]')?.getAttribute('data-value') === ${JSON.stringify(first)}`);
  // Select the real seeded recipe using the keyboard, then verify the real record route.
  const recipeKey = ab("eval", "document.querySelector('[cmdk-item][data-value^=\"recipe:\"]')?.getAttribute('data-value')").result;
  assert(recipeKey, "Seed must provide a searchable Demo Lantern recipe");
  const count = ab("get", "count", "[cmdk-item]").count;
  for (let step = 0; step < count && ab("eval", "document.querySelector('[cmdk-item][aria-selected=true]')?.getAttribute('data-value')").result !== recipeKey; step++) ab("press", "ArrowDown");
  assert.equal(ab("eval", "document.querySelector('[cmdk-item][aria-selected=true]')?.getAttribute('data-value')").result, recipeKey);
  ab("press", "Enter");
  wait(`location.pathname === ${JSON.stringify(`/recipes/${recipeKey.slice("recipe:".length)}`)}`);
  wait("!document.querySelector('[cmdk-input]')");

  // A mouse choice must update the actual form value without submitting the order.
  open("/orders/new");
  ab("wait", "--text", "Select SKU");
  ab("find", "role", "button", "click", "--name", "Line 1 SKU Select SKU", "--exact");
  ab("fill", "[cmdk-input]", sku);
  wait("document.querySelectorAll('[cmdk-item]').length === 1");
  ab("click", "[cmdk-item]");
  wait("!document.querySelector('[cmdk-input]')");
  ab("find", "role", "button", "text", "--name", `Line 1 SKU ${sku}`, "--exact");

  for (const mode of ["light", "dark"]) {
    open("/");
    if (ab("eval", "document.documentElement.classList.contains('dark')").result !== (mode === "dark")) {
      ab("find", "role", "button", "click", "--name", "Me", "--exact");
      ab("find", "role", "button", "click", "--name", `Switch to ${mode} mode`, "--exact");
      wait(`document.documentElement.classList.contains('dark') === ${mode === "dark"}`);
      open("/");
    }
    wait(`document.documentElement.classList.contains('dark') === ${mode === "dark"}`);
    openSearch();
    ab("fill", "[cmdk-input]", "Demo Lantern");
    wait("document.querySelectorAll('[cmdk-item]').length >= 2 && !document.querySelector('[aria-label=\"Loading results\"]')");
    checkHighlight('[cmdk-item][aria-selected="true"]');
    ab("press", "ArrowDown");
    checkHighlight('[cmdk-item][aria-selected="true"]');
    assert.equal(ab("eval", "Array.from(document.querySelectorAll('[cmdk-item][aria-selected=false]')).every(row => getComputedStyle(row).outlineStyle !== 'solid')").result, true, "Inactive options must not keep the active outline");

    open("/orders/new");
    ab("wait", "--text", "Select SKU");
    ab("find", "role", "button", "click", "--name", "Line 1 SKU Select SKU", "--exact");
    wait("document.querySelector('[cmdk-item]')");
    checkHighlight('[cmdk-item][aria-selected="true"]');
    ab("press", "ArrowDown");
    checkHighlight('[cmdk-item][aria-selected="true"]');
    ab("press", "Enter");
    wait("!document.querySelector('[cmdk-input]')");

    open("/materials");
    ab("wait", "--text", "Add material");
    ab("find", "role", "button", "click", "--name", "Add material", "--exact");
    ab("find", "role", "combobox", "click", "--name", "Kind", "--exact");
    checkHighlight('[data-slot="select-item"][data-highlighted]');
    ab("press", "ArrowDown");
    checkHighlight('[data-slot="select-item"][data-highlighted]');
    ab("press", "Enter");
    wait("!document.querySelector('[data-slot=select-content]')");
    console.log(`${mode}: real Search, SKU picker, and Select have keyboard highlights with AA text and 3:1 outlines.`);
  }
  console.log("Palette passed: authorized record filtering, empty-state recovery, arrow keys, Enter navigation, and click selection.");
} finally {
  close();
}
