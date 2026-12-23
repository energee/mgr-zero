// The @claude workflow (.github/workflows/claude.yml): its pushes must start CI, and its commits carry no co-author trailer.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parse } from "yaml";

type Step = { uses?: string; with?: Record<string, unknown> };
const workflow = parse(readFileSync(".github/workflows/claude.yml", "utf8")) as { jobs: { claude: { steps: Step[] } } };
const inputs = (action: string) => workflow.jobs.claude.steps.find(step => step.uses?.startsWith(action))!.with!;

it("leaves no checkout credential behind, so the push is the Claude App's and starts CI", () => {
  // A credential checkout leaves in git is the workflow's GITHUB_TOKEN, and GitHub starts no workflow for its pushes.
  expect(inputs("actions/checkout@")["persist-credentials"]).toBe(false);
});

it("adds no co-author trailer to the bot's commits", () => {
  const action = inputs("anthropics/claude-code-action@");
  expect(JSON.parse(action.settings as string).attribution).toEqual({ commit: "", pr: "" });
  expect(action.claude_args).toContain("Never add a Co-authored-by trailer");
});

it("names its model, since the action's own default lags behind", () => {
  expect(inputs("anthropics/claude-code-action@").claude_args).toMatch(/^--model claude-sonnet-5-6 --effort high /);
});
