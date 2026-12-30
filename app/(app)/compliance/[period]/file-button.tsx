// app/(app)/compliance/[period]/file-button.tsx — step 3's FileSnapshotForm
// bound to file_compliance_report, confirmed first. Withheld beside `reason`
// (the adapter's fileReason) until the report balances. It names the version of
// the figures on the page, so figures that changed since are refused; the page
// then refreshes to show the new ones and keeps the typed note (#2738). A lost
// reply does not refresh, so the next Save repeats the same request.
"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { FileSnapshotForm } from "@/components/mgr/views/file-snapshot";
import { useCommandAction } from "@/lib/commands/use-command-form";

export function FileButton({ jurisdiction, periodStart, periodEnd, expectedVersion, reason }: { jurisdiction: string; periodStart: string; periodEnd: string; expectedVersion?: string; reason: string | null }) {
  const router = useRouter();
  const { busy, error, run } = useCommandAction();
  const [note, setNote] = useState("");
  return <FileSnapshotForm note={note} onNote={setNote} reason={reason} busy={busy} error={error}
    onFile={() => run("file_compliance_report", { jurisdiction, periodStart, periodEnd, note: note || undefined, expectedVersion }, undefined, {
      onFailure: ({ kind }) => { if (kind === "definitive") router.refresh(); },
    })} />;
}
