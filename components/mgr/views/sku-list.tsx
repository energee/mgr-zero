// Packages are enabled under Brand → Sells as. SkuEditForm edits each existing SKU.
import { Fragment, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import type { SkuListViewModel } from "@/lib/mgr/sku-list-view";

export function SkuListView({
  model,
  rowAction,
}: {
  model: SkuListViewModel;
  rowAction?: (row: SkuListViewModel["rows"][number]) => ReactNode;
}) {
  return (
    <>
      {E.back(model.backHref ? "Brand" : "Beer", model.title, undefined, model.backHref ?? "/beer")}
      {model.empty
        ? E.blank(model.empty, undefined, model.backHref && E.btn("Sells as", "p", model.backHref))
        : model.rows.map((row) => (
          <Fragment key={row.key}>
            {E.row(row.title, row.detail, rowAction?.(row), row.warn ? "w" : "")}
          </Fragment>
        ))}
    </>
  );
}
