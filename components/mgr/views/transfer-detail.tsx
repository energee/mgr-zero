// Transfer detail owns the complete document, including its shared actions.
import { E } from "@/components/mgr/e";
import type { TransferDetailViewModel } from "@/lib/mgr/transfer-detail-view";
import { TransferActionsView, type TransferActionBindings } from "@/components/mgr/views/transfer-actions";

export function TransferDetailView({
  model,
  actions,
}: {
  model: TransferDetailViewModel;
  actions?: TransferActionBindings;
}) {
  return (
    <>
      {E.back("Transfers", model.title, undefined, model.backHref)}
      {E.fld("From", model.from)}
      {E.fld("To", model.to)}
      {E.fld("Status", model.status)}
      {E.fld("Created", model.created)}
      {model.receivedOn && E.fld("Received", model.receivedOn)}
      {model.note ? E.fld("Note", model.note) : null}
      {model.cancelReason ? E.fld("Cancel reason", model.cancelReason) : null}
      {model.lines.map((line) => (
        <div key={line.key}>{E.row(line.title, line.detail, line.qty, model.received ? "ok" : "")}</div>
      ))}
      {model.received
        ? <>
          {E.info("Received: the paired movements are on the ledger. No invoice: this is an internal move.")}
          {model.receivedShort && E.note("Received short. What was not received never left the source bin's record. If it is not there, record the loss.")}
        </>
        : model.nextVerb
          ? (
            <>
              {E.sp()}
              <TransferActionsView lines={model.sources ?? []} cancelBlockedReason={model.cancelBlockedReason} {...actions} />
            </>
          )
          : null}
    </>
  );
}
