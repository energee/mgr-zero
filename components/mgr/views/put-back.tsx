// components/mgr/views/put-back.tsx — Put back drawing (staged restock).
import { Fragment, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import type { PutBackViewModel } from "@/lib/mgr/put-back-view";

export function PutBackView({ model, footer }: { model: PutBackViewModel; footer?: ReactNode }) {
  return (
    <>
      {E.back(model.backTo, model.title, undefined, model.backHref)}
      {model.empty ? E.blank("Nothing to put back on this order") : (
        <>
          {model.note ? E.note(model.note) : null}
          {model.lines.map((line) => (
            <Fragment key={line.key}>{E.row(line.name, "staged after pick", line.staged, "w")}</Fragment>
          ))}
          {E.sp()}
          {footer !== undefined ? footer : (model.verb ? E.btn(model.verb) : null)}
        </>
      )}
    </>
  );
}
