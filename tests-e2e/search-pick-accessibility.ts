// bun tests-e2e/search-pick-accessibility.ts <local-origin>
// Uses seeded recipe/SKU data; selections stay in unsaved forms. No domain writes.
import assert from "node:assert/strict";
import { localApp } from "./local-app";

const { browser, open, signIn, wait, close } = localApp("search-pick");
const sku = "Demo Lantern Pale Ale · 16 oz case";
const recipe = "Demo Lantern Pale Ale";

try {
  signIn();
  for (const width of [1024, 390]) {
    browser("set", "viewport", String(width), "844");
    open("/orders/new");
    browser("wait", "--text", "Select SKU");
    browser("find", "role", "button", "click", "--name", "Line 1 SKU Select SKU", "--exact");
    browser("fill", "[cmdk-input]", sku);
    wait("document.querySelectorAll('[cmdk-item]').length === 1");
    browser("press", "Enter");
    wait("!document.querySelector('[cmdk-input]')");
    browser("find", "role", "button", "text", "--name", `Line 1 SKU ${sku}`, "--exact");

    open("/recipes");
    browser("wait", "--text", recipe);
    const recipePath = browser("eval", `[...document.querySelectorAll('main a')].find(link => link.innerText === ${JSON.stringify(recipe)} && link.getClientRects().length)?.pathname`).result;
    assert.match(recipePath, /^\/recipes\/[0-9a-f-]+$/);
    open(recipePath);
    browser("wait", "--text", "Add ingredient");
    browser("find", "role", "button", "click", "--name", "Add ingredient to brew day", "--exact");
    browser("wait", "--text", "Choose a material");
    browser("find", "role", "button", "click", "--name", "Material Choose a material", "--exact");
    wait("document.querySelector('[cmdk-item]')");
    const material = browser("eval", "document.querySelector('[cmdk-item]').textContent.trim()").result;
    assert.match(material, / · /, "Material option must include its category");
    browser("press", "Enter");
    wait("!document.querySelector('[cmdk-input]')");
    browser("find", "role", "button", "text", "--name", `Material ${material}`, "--exact");
    const ingredientUrl = browser("get", "url").url;
    browser("find", "role", "button", "click", "--name", `Material ${material}`, "--exact");
    assert.equal(browser("get", "url").url, ingredientUrl, "Opening Material must not navigate away from the live ingredient editor");
    browser("press", "Escape");

    open("/kegs/history");
    browser("wait", "--text", "All customers");
    browser("find", "role", "button", "text", "--name", "Customer All customers", "--exact");
    browser("find", "role", "button", "click", "--name", "Customer All customers", "--exact");
    wait("document.querySelector('[cmdk-item]')");
    browser("press", "Escape");
    console.log(JSON.stringify({ width, sku, material, customer: "All customers" }));
  }
  console.log("Accessible names passed for selected SKU, selected material, and customer filter on the real seeded app.");
} finally {
  close();
}
