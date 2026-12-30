// lib/email/digest.ts — the weekly release digest's work: read today's rows
// (release_digest_rows), word one email per portal user and queue each
// (queue_release_digest). It sends nothing itself: the digest route then runs
// the order email worker to deliver what is queued. Running it again the same
// day queues nothing new, so a rerun is safe. The
// service client comes from the email job boundary (./jobs), the only place
// allowed to make one.
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database";
import { completeRows, PAGE_SIZE } from "@/lib/commands/registry";
import { buildReleaseDigests, type DigestRow } from "@/lib/mgr/release-digest";

const num = (value: unknown) => (value == null ? null : Number(value));

/** Builds today's digests and queues them; `portalUrl` is the site's origin, for the link. Logs a fixed stage and the error's code, never its message: that may hold addresses. */
export async function queueReleaseDigests(db: SupabaseClient<Database>, portalUrl: string) {
  let stage = "read";
  try {
    // A buyer can span pages. Finish the read before freezing any weekly emails.
    const rows = await completeRows<DigestRow>("Release digest", start =>
      db.rpc("release_digest_rows", {}, { count: "exact" })
        .order("customer_id").order("user_id").order("release_id")
        .range(start, start + PAGE_SIZE - 1)
        .throwOnError(), // Keep raw errors out of the command registry's logs.
      row => `${row.customer_id}|${row.user_id}|${row.release_id}`);
    stage = "build";
    // Names and ship dates can change while paging. Use them only for presentation.
    rows.sort((a, b) => a.customer_id.localeCompare(b.customer_id) || a.user_id.localeCompare(b.user_id)
      || a.ships_from.localeCompare(b.ships_from) || a.brand.localeCompare(b.brand) || a.package.localeCompare(b.package));
    const digests = buildReleaseDigests(rows.map(row => ({ ...row, bbl_per_unit: num(row.bbl_per_unit), limit_left_bbl: num(row.limit_left_bbl), suggested_qty: num(row.suggested_qty) })), portalUrl);
    stage = "queue";
    let queued = 0;
    for (const digest of digests) {
      const made = await db.rpc("queue_release_digest", { p_brewery: digest.breweryId, p_customer: digest.customerId, p_user: digest.userId, p_week: digest.week, p_subject: digest.subject, p_text: digest.text });
      if (made.error) throw made.error;
      if (made.data) queued += 1;
    }
    return { digests: digests.length, queued };
  } catch (error) {
    console.error("Release digest failure", { stage, code: (error as { code?: string }).code });
    throw error;
  }
}
