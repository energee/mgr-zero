// The Slack bot answers "how do I…" by picking a guide heading and reading that
// section. Built from the real guides, so a renamed or emptied section fails here.
import { readFileSync } from "node:fs";
import { remarkHeading } from "fumadocs-core/mdx-plugins/remark-heading";
import { structure } from "fumadocs-core/mdx-plugins/remark-structure";
import { describe, expect, it, vi } from "vitest";
import { readGuide } from "@/lib/agent/guide";

vi.mock("@/lib/source", () => {
  const pages = Object.fromEntries(["staff-guide", "how-mgr-works"].map(slug =>
    [slug, { data: { structuredData: structure(readFileSync(`content/docs/${slug}.mdx`, "utf8"), [remarkHeading]) } }]));
  return { source: { getPage: ([slug]: string[]) => pages[slug] } };
});

describe("Slack guide sections", () => {
  it("lists headings without their text, so one can be picked", async () => {
    const { sections } = await readGuide() as { sections: Record<string, string>[] };
    expect(sections).toContainEqual({ section: "staff-guide#packaging", title: "Packaging" });
    expect(new Set(sections.map(({ section }) => section)).size).toBe(sections.length);
  });

  it.each([
    ["brewer", "staff-guide#brew-day", "Record brew day"],
    ["cellar", "staff-guide#transfer-beer", "Record what is left as loss"],
    ["cellar", "staff-guide#record-an-addition", "Dry hop"],
    ["packaging", "staff-guide#packaging", "Barrels drawn"],
    ["warehouse", "staff-guide#record-a-movement", "Loss"],
    ["warehouse", "staff-guide#pick-sheet", "pick"],
    ["bartender", "staff-guide#taproom-counts", "count"],
    ["bartender", "staff-guide#tap-intervals", "tap"],
  ])("gives a %s the section %s", async (_role, section, words) => {
    expect((await readGuide(section) as { text: string }).text).toContain(words);
  });

  it("drops the padding that lines up a table", async () => {
    const { text } = await readGuide("staff-guide#order-actions") as { text: string };
    expect(text).toContain("| --- |");
    expect(text).not.toMatch(/ {2}|-{4}/);
  });

  it("refuses an unknown section with a way forward", async () => {
    await expect(readGuide("staff-guide#nope")).rejects.toMatchObject({ code: "not_found", message: "No such section. Call read_guide without one to list them." });
  });
});
