// bun tests-e2e/recipe-materials.ts <this-worktree-local-origin> [admin|brewer]
// Fresh synthetic tenants only, on the already-running isolated test stack.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolveTestEnv } from "../scripts/test-env.mjs";
import { IONS } from "../lib/mgr/water-profiles-view";

Object.assign(process.env, resolveTestEnv({}, readFileSync(".env.test.local", "utf8")));
// Test module-loading boundary: helpers and command modules capture env on import;
// load them only after the isolated stack has replaced Bun's automatic .env.local.
const { makeBrewery, makeStaff, asUser, seedMaterial, ins } = await import("../tests/helpers");
const { runCommand } = await import("../lib/commands/registry");
await import("../lib/commands/all");
const base = new URL(process.argv[2]);
assert.equal(base.protocol, "http:");
assert(["localhost", "127.0.0.1"].includes(base.hostname));
const onlyRole = process.argv[3];
assert(!onlyRole || ["admin", "brewer"].includes(onlyRole), "Optional role must be admin or brewer");
const session = execFileSync("git", ["branch", "--show-current"], { encoding: "utf8" }).trim().replaceAll("/", "-");
function browser(...args: string[]) {
  const result = JSON.parse(execFileSync("bunx", ["agent-browser", "--session", session, ...args, "--json"], { encoding: "utf8", timeout: 60000 }));
  assert(result.success, result.error);
  return result.data;
}
const open = (path: string) => browser("open", new URL(path, base).href);
const wait = (expression: string) => browser("wait", "--fn", `Boolean(${expression})`);
const click = (name: string) => browser("find", "role", "button", "click", "--name", name, "--exact");
const fill = (name: string, value: string) => browser("find", "label", name, "fill", value, "--exact");
const value = (label: string) => browser("get", "value", `[aria-label=${JSON.stringify(label)}]`).value;
const options = (): string[] => browser("eval", "[...document.querySelectorAll('[cmdk-item]')].map(item => item.textContent.trim())").result;
function checkOptions(first: string) {
  wait("document.querySelector('[cmdk-item]')");
  const labels = options();
  assert.match(labels[0], new RegExp(` · ${first}$`));
  const packaging = labels.findIndex(label => label.endsWith(" · packaging"));
  assert(packaging >= 0);
  assert(labels.slice(packaging).every(label => label.endsWith(" · packaging")));
  for (const category of ["malt", "hop", "yeast", "adjunct", "chemical", "other", "packaging"]) assert(labels.some(label => label.endsWith(` · ${category}`)), category);
  console.log(JSON.stringify({ pickerFirst: first, screenshot: browser("screenshot").path }));
  browser("fill", "[cmdk-input]", "packaging");
  wait("document.querySelectorAll('[cmdk-item]').length === 1");
  browser("press", "Enter");
  wait("!document.querySelector('[cmdk-input]') && document.querySelectorAll('[role=\"dialog\"]').length === 1");
}
const brewery = await makeBrewery("Recipe material walkthrough");
const materialIds: Record<string, string> = {};
for (const [category, name] of Object.entries({ packaging: "AAA cans", malt: "Pale malt", hop: "Citra", yeast: "House yeast", adjunct: "Fruit", chemical: "Gypsum", other: "Other material" })) {
  materialIds[category] = await seedMaterial(brewery.id, { category, name, extractPotential: category === "malt" ? 1.037 : null });
}
const owner = await makeStaff(brewery.id);
const ownerCtx = { db: await asUser(owner.email), userId: owner.id, breweryId: brewery.id, roles: ["admin" as const] };
const recipe = await runCommand("create_recipe", { name: "Walkthrough recipe" }, ownerCtx) as { id: string };
const versionInput = {
  recipeId: recipe.id, mashSchedule: [{ name: "Saccharification", kind: "infusion", tempF: 152, minutes: 60 }],
  brewhouseEfficiency: 0.75, yeastAttenuation: 0.78,
  ingredients: [{ materialId: materialIds.malt, perBblQty: 60, stage: "mash" }],
  water: { mashGal: 400, spargeGal: 250, additions: [
    { materialId: materialIds.chemical, qty: 120, unit: "g", stage: "mash" },
    { materialId: materialIds.other, qty: 80, unit: "g", stage: "sparge" },
  ] },
};
await runCommand("create_recipe_version", versionInput, ownerCtx);
const vessel = await ins("vessels", { brewery_id: brewery.id, name: "FV fixture", kind: "fermenter", capacity_bbl: 20 });
const batch = await ins("batches", { brewery_id: brewery.id, planned_on: "2026-12-01", brewed_on: "2026-12-01", planned_bbl: 10, created_by: owner.id });
await ins("vessel_occupancies", { brewery_id: brewery.id, vessel_id: vessel.id, batch_id: batch.id, initial_bbl: 10, started_at: "2026-12-01T12:00:00Z" });

try {
  for (const role of ["admin", "brewer"] as const) {
    if (onlyRole && role !== onlyRole) continue;
    const staff = await makeStaff(brewery.id, role);
    open("/login");
    fill("Email", staff.email);
    fill("Password", "test-password-1");
    click("Sign in");
    wait("location.pathname !== '/login'");
    for (const width of [390, 1440]) {
      browser("set", "viewport", String(width), width === 390 ? "844" : "900");
      for (const path of ["/recipes/new", `/recipes/${recipe.id}`]) {
        open(path);
        browser("wait", "--text", "Edit water");
        if (path.endsWith("new")) fill("Name", `${role} draft ${width}`);
        browser("eval", "[...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Edit water')?.scrollIntoView({block: 'center'})");
        click("Edit water");
        fill("Mash water gal", "321");
        // A real catalog form saves in the other tab. No synthetic visibility events.
        browser("tab", "new", new URL("/catalog/water-profiles", base).href);
        const tabs = browser("tab").tabs;
        const recipeTab = tabs.find((tab: { url: string }) => tab.url === new URL(path, base).href);
        assert(recipeTab);
        const name = `${role} ${width} ${path.endsWith("new") ? "new" : "saved"} source`;
        click("Add water profile");
        fill("Profile name", name);
        for (const [, label] of IONS) fill(`${label} (ppm)`, "10");
        click("Save water profile");
        wait("!document.querySelector('input[aria-label=\"Profile name\"]')");
        await seedMaterial(brewery.id, { name, category: "chemical" });
        if (!path.endsWith("new")) await runCommand("create_recipe_version", versionInput, ownerCtx);
        browser("tab", recipeTab.tabId);
        browser("wait", "--text", "Source profile");
        assert.equal(value("Mash water gal"), "321");
        if (!path.endsWith("new")) browser("wait", "--text", "The recipe has been saved again since you made them.");
        browser("find", "role", "combobox", "click", "--name", "Source profile", "--exact");
        browser("wait", "--text", name);
        browser("find", "role", "option", "click", "--name", name, "--exact");
        click("Add");
        fill("Amount", "12.5");
        browser("tab", "new", new URL("/materials", base).href);
        await seedMaterial(brewery.id, { name: `Late ${name}`, category: "chemical" });
        if (!path.endsWith("new")) await runCommand("create_recipe_version", versionInput, ownerCtx);
        browser("tab", recipeTab.tabId);
        assert.equal(value("Amount"), "12.5", "An unfinished water addition survives the return");
        click("Material Salt or acid");
        wait("document.querySelector('[cmdk-item]')");
        wait(`document.querySelector('[cmdk-list]')?.textContent.includes(${JSON.stringify(`Late ${name}`)})`);
        assert(options().includes(`${name} · chemical`), "A material added while away appears without reloading");
        assert(options().includes(`Late ${name} · chemical`), "The unfinished addition gets fresh materials too");
        checkOptions("chemical");
        assert.equal(value("Amount"), "12.5");
        console.log(browser("screenshot").path);
        click("Close");
        wait("!document.querySelector('[role=\"dialog\"]')");
        if (path.endsWith("new")) assert.equal(value("Name"), `${role} draft ${width}`);
        click("Add ingredient to brew day");
        click("Material Choose a material");
        checkOptions("malt");
        fill("Quantity per bbl (lb)", "1.25");
        browser("tab", "new", new URL("/materials", base).href);
        await seedMaterial(brewery.id, { name: `Ingredient ${name}`, category: "hop" });
        browser("tab", recipeTab.tabId);
        assert.equal(value("Quantity per bbl (lb)"), "1.25", "An unfinished ingredient survives the return");
        click("Material AAA cans · packaging");
        wait(`document.querySelector('[cmdk-list]')?.textContent.includes(${JSON.stringify(`Ingredient ${name}`)})`);
        browser("fill", "[cmdk-input]", `Ingredient ${name}`);
        wait("document.querySelectorAll('[cmdk-item]').length === 1");
        browser("press", "Enter");
        wait("!document.querySelector('[cmdk-input]') && document.querySelectorAll('[role=\"dialog\"]').length === 1");
        assert.equal(value("Quantity per bbl (lb)"), "1.25");
        click("Close");
        console.log(JSON.stringify({ role, width, path, waterDraft: "321", additionDraft: "12.5", profileAndMaterialRefresh: true }));
      }
      open(`/recipes/${recipe.id}`);
      browser("wait", "--text", "Discard");
      click("Discard");
      browser("eval", "[...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Edit water')?.scrollIntoView({block: 'center'})");
      click("Edit water");
      browser("find", "text", "Other material", "click", "--exact");
      fill("Amount", "99");
      browser("tab", "new", new URL("/catalog/water-profiles", base).href);
      const tabs = browser("tab").tabs;
      const editorTab = tabs.find((tab: { url: string }) => tab.url === new URL(`/recipes/${recipe.id}`, base).href);
      assert(editorTab);
      await runCommand("create_recipe_version", { ...versionInput, water: { ...versionInput.water, additions: [{ ...versionInput.water.additions[0], qty: 33 }] } }, ownerCtx);
      browser("tab", editorTab.tabId);
      assert.equal(value("Amount"), "99", "An uncommitted edit survives a shorter remote list with no kept draft");
      click("Save addition");
      browser("wait", "--text", "Other material");
      const waterText = browser("get", "text", '[role="dialog"]').text;
      assert(waterText.includes("120 g") && waterText.includes("99 g"), "Save edits the original second row, not a missing or different remote row");
      click("Close");
      browser("wait", "--text", "The recipe has been saved again since you made them.");
      console.log(JSON.stringify({ role, width, replacedRemoteList: "kept original rows and edited second addition" }));
      open("/cellar");
      browser("wait", "--text", "FV fixture");
      browser("eval", "[...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Addition')?.scrollIntoView({block: 'center'})");
      click("Addition");
      click("Material Choose a material");
      checkOptions("hop");
      browser("find", "role", "radio", "click", "--name", "Fermentation", "--exact");
      click("Material AAA cans · packaging");
      checkOptions("yeast");
      console.log(browser("screenshot").path);
      click("Close");
    }
    browser("close");
  }
} catch (error) {
  console.log(browser("snapshot", "-i"));
  console.log(browser("screenshot"));
  throw error;
} finally {
  browser("close");
}
