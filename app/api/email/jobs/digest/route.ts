// POST /api/email/jobs/digest — queues today's release digests, then sends them.
// Called once a day by .github/workflows/hosted-jobs.yml with the order email
// job's bearer secret; a missed digest can catch up the following day.
// Sending reuses the order email batch (ten per lease), so the route needs the
// Resend configuration too. It leases batches while the provider accepts mail,
// up to MAX_BATCHES; what is left goes out on the hourly order email run.
// Status is 503 when nothing was accepted but something was retried or blocked,
// 500 on a thrown failure. Unlike the deliver route, a refused address counts,
// because no order shows it. A rerun is safe: a digest is queued once per user
// and week.
import { authorizeJob } from "@/lib/jobs/auth";
import { runOrderEmailBatch, runReleaseDigest } from "@/lib/email/jobs";

const MAX_BATCHES = 10;

export async function POST(request: Request) {
  if (!authorizeJob(request, process.env.ORDER_EMAIL_JOB_SECRET)) return Response.json({ ok: false }, { status: 401 });
  try {
    const digest = await runReleaseDigest();
    const deliveries = { accepted: 0, retry: 0, blocked: 0 };
    for (let batch = 0; batch < MAX_BATCHES; batch++) {
      const sent = await runOrderEmailBatch();
      deliveries.accepted += sent.accepted;
      deliveries.retry += sent.retry;
      deliveries.blocked += sent.blocked;
      // An empty lease, or a provider that refused every row, ends the run.
      if (sent.accepted === 0) break;
    }
    const failed = deliveries.accepted === 0 && deliveries.retry + deliveries.blocked > 0;
    return Response.json({ ok: !failed, ...digest, deliveries }, { status: failed ? 503 : 200 });
  } catch {
    // The jobs log a sanitized stage; never serialize their error here.
    return Response.json({ ok: false }, { status: 500 });
  }
}
