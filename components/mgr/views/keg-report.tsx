// Keg utilization, deposits at risk, overdue returns and deposit discrepancies (#577).
import { E } from "@/components/mgr/e";
import type { KegReportViewModel } from "@/lib/mgr/keg-report-view";

export function KegReportView({ model }: { model: KegReportViewModel }) {
  return (
    <>
      {E.back("Keg fleet", "Keg report", undefined, model.backHref)}
      {model.shortages.map((shortage) => <div key={shortage}>{E.note(shortage)}</div>)}
      {model.shortages.length > 0 && E.btn("Record keg event", "p", model.recordHref)}
      {model.empty ? E.blank(model.empty, undefined, E.btn(model.empty.action, "p", model.empty.href)) : (
        <>
          {E.num(model.headline[0], model.headline[1])}
          {E.tbl(["Age", "Kegs", "Deposits"], model.aging, ["l", "r", "r"])}
          {model.customers.map((c) => <div key={c.key}>{E.nav(c.title, c.detail, c.overdue ? "w" : "", undefined, c.href)}</div>)}
          {model.mismatches.length > 0 && E.ttl("Deposit mismatches")}
          {model.mismatches.map((m) => <div key={m.key}>{E.nav(m.title, m.detail, "w", undefined, m.href)}</div>)}
          {model.sizes.map((s) => <div key={s.key}>{E.row(s.title, s.detail, s.trailing)}</div>)}
        </>
      )}
    </>
  );
}
