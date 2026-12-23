import { readdirSync, readFileSync } from "node:fs";
import { ESLint } from "eslint";
import tseslint from "typescript-eslint";
import { expect, it } from "vitest";

// These virtual JSX probes exercise syntax rules, without a file in the TS project.
const eslint = new ESLint({ overrideConfig: tseslint.configs.disableTypeChecked });
const filePath = "components/mgr/views/control-policy-probe.tsx";

it.each(['<select />', '<input type="number" />', '<Input type="number" />', '<Input type={"number"} />'])("rejects hand-built screen controls: %s", async control => {
  const [result] = await eslint.lintText(`export function Probe() { return ${control}; }`, { filePath });
  expect(result.messages.some(message => message.ruleId === "no-restricted-syntax" && message.message.includes("Use E."))).toBe(true);
});

it("allows shared E fields", async () => {
  const [result] = await eslint.lintText('import { E } from "@/components/mgr/e"; export function Probe() { return <>{E.pick("Package", "", [])}{E.edit("Quantity", "1", "number")}</>; }', { filePath });
  expect(result.errorCount).toBe(0);
});

// The shared quantity control's native input is a line-level exception, not a rule gap.
it.each(["components/mgr/qty.tsx"])("keeps the documented native-control exception in %s", async file => {
  const source = readFileSync(file, "utf8");
  const restricted = async (text: string) => (await eslint.lintText(text, { filePath: file }))[0].messages.filter(message => message.ruleId === "no-restricted-syntax" && message.message.includes("Use E."));
  expect(await restricted(source)).toEqual([]);
  expect((await restricted(source.replace(/^.*eslint-disable-next-line no-restricted-syntax.*$/gm, ""))).length).toBeGreaterThan(0);
});

// Lint is the one owner of the native select / numeric input ban; the
// source scan in field-primitives.test.ts must not duplicate it (#702).
it("leaves select and number bans to lint alone", () => {
  const scan = readFileSync("tests/field-primitives.test.ts", "utf8");
  expect(scan).not.toContain("<select\\b");
  expect(scan).not.toContain('type="number"/');
});

// The table agents pick controls from must not outlive the controls it names.
it("names only controls that exist in the Choosing a screen control table", () => {
  const section = readFileSync(".agents/ARCHITECTURE.md", "utf8").split("## Choosing a screen control")[1].split("\n## ")[0];
  const vocabulary = readFileSync("components/mgr/e.tsx", "utf8");
  const helpers = [...new Set([...section.matchAll(/`E\.(\w+)/g)].map(match => match[1]))];
  const components = [...new Set([...section.matchAll(/`([A-Z][a-z]\w+|sheetTrigger)`/g)].map(match => match[1]))].filter(name => !["Input", "ToggleGroup"].includes(name));
  expect(helpers.length).toBeGreaterThan(10);
  expect(helpers.filter(name => !new RegExp(`^  ${name}: `, "m").test(vocabulary))).toEqual([]);
  const files = readdirSync("components/mgr", { recursive: true, encoding: "utf8" }).filter(file => file.endsWith(".tsx")).map(file => readFileSync(`components/mgr/${file}`, "utf8"));
  expect(components.filter(name => !files.some(source => new RegExp(`export function ${name}\\b`).test(source)))).toEqual([]);
});
