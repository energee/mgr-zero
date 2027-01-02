// lib/agent/guide.ts — lets an agent answer "how do I…" from the public staff guides: the
// Slack bot, and any agent a person connects over MCP. It picks a heading and reads that
// section. Keyword search ranked the right section too low for staff wording, such as
// "weekly taproom count".
import { z } from "zod";
import { CommandError } from "@/lib/commands/registry";

const GUIDES = ["staff-guide", "how-mgr-works"];

export const READ_GUIDE = "Read how to do something in MGR. Call it without a section to list the headings, then with one section to read it. "
  + "The section says where to click and which roles can do it.";

export const guideSection = z.object({
  section: z.string().optional().describe("One section from the list, like staff-guide#transfer-beer"),
});

/** Without a section, the headings to pick from. With one, that section's text. */
export async function readGuide(section?: string) {
  // Loaded here because it brings every compiled guide with it, and most runs never need one.
  const { source } = await import("@/lib/source");
  const sections = GUIDES.flatMap(guide => {
    const { headings, contents } = source.getPage([guide])!.data.structuredData;
    return headings.map(({ id, content: title }) => ({
      section: `${guide}#${id}`, title,
      // Tables are padded to line up, which can double a section's length.
      text: contents.filter(({ heading }) => heading === id).map(({ content }) => content).join("\n").replace(/ {2,}/g, " ").replace(/-{4,}/g, "---"),
    }));
  });
  if (section === undefined) return { sections: sections.map(entry => ({ section: entry.section, title: entry.title })) };
  const found = sections.find(entry => entry.section === section);
  if (!found) throw new CommandError("No such section. Call read_guide without one to list them.", 404, "not_found");
  return found;
}
