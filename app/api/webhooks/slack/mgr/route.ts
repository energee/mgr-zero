import { after } from "next/server";
import { z } from "zod";
import { processSlackThread } from "@/lib/agent/slack-worker";
import { setTimeout as delay } from "node:timers/promises";
import { validSlackSignature } from "@/lib/chat/slack-adapter";
import { humanSlackMessage, mgrBotConfig, mgrSigningSecret } from "@/lib/chat/mgr-bot";
import { enqueueSlackMessage } from "@/lib/chat/jobs";

export const maxDuration = 300;

export async function POST(request: Request) {
  const deadline = AbortSignal.timeout(2200);
  const secret = mgrSigningSecret();
  if (!secret) return new Response(null, { status: 503 });
  const raw = await request.text();
  if (!validSlackSignature(request, raw, secret)) return new Response(null, { status: 401 });
  let payload: unknown;
  try { payload = JSON.parse(raw); } catch { return new Response(null, { status: 400 }); }
  const verification = z.object({ type: z.literal("url_verification"), challenge: z.string() }).safeParse(payload);
  if (verification.success) return Response.json({ challenge: verification.data.challenge });
  const message = humanSlackMessage(payload);
  const breweryId = process.env.SLACK_MGR_BREWERY_ID;
  if (!message || !breweryId || !mgrBotConfig(breweryId)) return new Response(null);
  try {
    if (await enqueueSlackMessage(breweryId, message, deadline)) {
      // The durable queue also has a cron consumer if this invocation stops.
      after(async () => {
        await delay(10_000);
        await processSlackThread(message.thread_ts ?? message.ts);
      });
    }
  } catch {
    console.error("slack_message_enqueue_failed");
    return new Response(null, { status: 503 });
  }
  return new Response(null);
}
