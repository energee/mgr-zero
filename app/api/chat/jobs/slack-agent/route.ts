import { authorizeJob } from "@/lib/jobs/auth";
import { processSlackThread } from "@/lib/agent/slack-worker";
import { countUnansweredSlackRequests } from "@/lib/chat/jobs";

export const maxDuration = 240;

// The hourly recovery run. 503 means bot replies are on and a request from the
// last day still has no answer: Claude refused it, never finished it, or MGR
// never sent it. With replies off, unanswered requests are expected.
export async function POST(request: Request) {
  if (!authorizeJob(request, process.env.SLACK_AGENT_JOB_SECRET)) return new Response(null, { status: 401 });
  await processSlackThread();
  // Without a brewery this deployment has no channel bot, so nobody can have asked it anything.
  const breweryId = process.env.SLACK_MGR_BREWERY_ID;
  const unanswered = breweryId ? await countUnansweredSlackRequests(breweryId) : 0;
  return unanswered ? Response.json({ unanswered }, { status: 503 }) : new Response(null, { status: 204 });
}
