import { authorizeJob } from "@/lib/jobs/auth";
import { countUndeliveredEmails, runOrderEmailBatch } from "@/lib/email/jobs";

// The hourly retry run. 503 means the email provider or its setup is failing: nothing
// was accepted and something waits for a retry, or an outage's mail is still undelivered.
// A refused address stays 200, because its own order warns staff.
export async function POST(request: Request) {
  if (!authorizeJob(request, process.env.ORDER_EMAIL_JOB_SECRET)) return Response.json({ ok: false }, { status: 401 });
  try {
    const deliveries = await runOrderEmailBatch();
    const undelivered = await countUndeliveredEmails();
    const failed = undelivered > 0 || (deliveries.accepted === 0 && deliveries.retry > 0);
    return Response.json({ ok: !failed, deliveries, undelivered }, { status: failed ? 503 : 200 });
  } catch {
    // The worker logs sanitized stage/category evidence; never serialize its error here.
    return Response.json({ ok: false }, { status: 500 });
  }
}
