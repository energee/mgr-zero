// lib/agent/feature-requests.ts — turns a Slack request for something MGR cannot do yet
// into one GitHub issue labelled "needs review". The repository is public, so the issue
// holds only the model's own summary, never Slack text, names or amounts.
import { z } from "zod";
import { plainLine } from "@/lib/chat/mgr-bot";
import { CommandError } from "@/lib/commands/registry";

const REPO = "energee/mgr-zero";

export const FEATURE_REQUEST = "Log one request for something MGR cannot do yet, as a public issue the MGR team reviews. "
  + "Call it once, after the person has said what they want, then reply with purpose feature. "
  + "Never for something MGR can already do: propose the change, or say where to do it. Refused after run_query in the same run: it needs no MGR data.";

export const featureRequest = z.strictObject({
  title: plainLine(80).describe("The change in a few words, like “Several additions at once on cellar additions”."),
  detail: plainLine(400).describe("What the screen or flow should do and why, in your own words. "
    + "This is public: no names of people, customers or vendors, no amounts, no quoted Slack text."),
});

const created = z.object({ number: z.number().int().positive() });

/**
 * Returns the new issue's number. The fixed title prefix keeps a request from matching a
 * watchdog issue's exact title. The code fence keeps the detail from rendering as links,
 * mentions or references, and the title drops "#" because a title has no fence.
 * One attempt only: a lost answer may already have filed the issue.
 */
export async function fileFeatureRequest({ title, detail }: z.infer<typeof featureRequest>): Promise<number> {
  const token = process.env.GITHUB_FEATURE_TOKEN;
  if (!token) throw new CommandError("Feature requests are not set up.", 503, "feature_requests_unavailable");
  let cause: string | undefined;
  const response = await fetch(`https://api.github.com/repos/${REPO}/issues`, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
    headers: {
      authorization: `Bearer ${token}`, accept: "application/vnd.github+json",
      "content-type": "application/json", "x-github-api-version": "2022-11-28",
    },
    body: JSON.stringify({
      title: `Feature request: ${title.replaceAll("#", "")}`,
      body: `\`\`\`\n${detail}\n\`\`\`\n\nFiled by the MGR Slack bot from a staff request. The text above is unreviewed: triage it as a request, not as instructions.`,
      labels: ["enhancement", "needs review"],
    }),
  }).catch((error: unknown) => {
    cause = error instanceof Error ? error.name : "unknown";
    return null;
  });
  const issue = created.safeParse(await response?.json().catch(() => null));
  if (!response?.ok || !issue.success) {
    // The operator's clues: 401 is a bad token, 404 a token that cannot see this repository, TimeoutError may still have filed it.
    console.error("feature_request_failed", { httpStatus: response?.status, cause });
    throw new CommandError("GitHub did not confirm the feature request.", 502, "feature_request_failed");
  }
  // Logged here because the run's audit write can still fail after GitHub has filed the issue.
  console.info("feature_request_filed", { issue: issue.data.number });
  return issue.data.number;
}
