// app/(app)/compliance/[period]/transactions-button.tsx — reads the transactions
// behind the period's figures when selected and saves them as a CSV (#2527).
"use client";

import { useState } from "react";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { E } from "@/components/mgr/e";
import type { ReportTransactions } from "@/lib/commands/compliance";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { downloadCsv } from "@/lib/download-csv";
import { reportTransactionsCsv } from "@/lib/mgr/report-transactions-export";

export function TransactionsButton(period: { jurisdiction: string; periodStart: string; periodEnd: string }) {
  const { busy, error, run } = useCommandAction();
  const [empty, setEmpty] = useState(false);
  const save = (data: unknown) => {
    const csv = reportTransactionsCsv(data as ReportTransactions);
    setEmpty(csv === null);
    if (csv !== null) downloadCsv(`report-transactions-${period.periodStart}-${period.periodEnd}.csv`, csv);
  };
  // It only reads, so there is no saved request to recover and no page to refresh.
  const read = () => run("list_compliance_transactions", period, save, { durable: false, refresh: false });
  return <>
    <div className="grid grid-cols-[1fr_auto] items-center gap-1 md:self-end">
      {E.btn(busy ? "Exporting…" : "Export report transactions", busy ? "ghost disabled" : "ghost", undefined, read)}
      {E.help("Every movement in this period with its report line. The rows of a line add up to its figure on this page; any rounding is a row of its own. Begin, Beer in process, Beer produced, sales and credits are not in this file.", "About Export report transactions")}
    </div>
    {empty ? E.info("No transactions in this period. Nothing to export.") : null}
    <CommandFormMessage error={error} />
  </>;
}
