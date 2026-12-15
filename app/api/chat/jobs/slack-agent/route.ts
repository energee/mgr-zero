import { authorizeJob } from "@/lib/jobs/auth";
import { processSlackThread } from "@/lib/agent/slack-worker";

export const maxDuration = 240;

export async function POST(request: Request) {
  if (!authorizeJob(request, process.env.SLACK_AGENT_JOB_SECRET)) return new Response(null, { status: 401 });
  await processSlackThread();
  return new Response(null, { status: 204 });
}
