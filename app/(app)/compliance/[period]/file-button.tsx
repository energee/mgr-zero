// app/(app)/compliance/[period]/file-button.tsx — step 3's FileSnapshotForm
// bound to file_compliance_report, confirmed first. Withheld beside `reason`
// (the adapter's fileReason) until the report balances. It names the version of
// the figures on the page, so figures that changed since are refused. A refusal
// closes the confirm sheet and refreshes the page, so the new figures are seen
// before the next Save; the message and the typed note stay (#2738). A lost
// reply does neither, so the next press repeats the same request.
"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { FileSnapshotForm } from "@/components/mgr/views/file-snapshot";
import { useCommandAction } from "@/lib/commands/use-command-form";

export function FileButton({ jurisdiction, periodStart, periodEnd, expectedVersion, reason }: { jurisdiction: string; periodStart: string; periodEnd: string; expectedVersion?: string; reason: string | null }) {
  const router = useRouter();
  const { busy, error, run } = useCommandAction();
  const [note, setNote] = useState("");
  async function file() {
    let refused = false;
    const saved = await run("file_compliance_report", { jurisdiction, periodStart, periodEnd, note: note || undefined, expectedVersion }, undefined, {
      onFailure: ({ kind }) => { refused = kind === "definitive"; },
    });
    if (refused) router.refresh();
    return saved || refused; // true closes the confirm sheet
  }
  return <FileSnapshotForm note={note} onNote={setNote} reason={reason} busy={busy} error={error} onFile={file} />;
}
