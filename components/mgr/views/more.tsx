// components/mgr/views/more.tsx — More landing: one row per page the role may
// open, in the order given.
import { Fragment } from "react";
import { E } from "@/components/mgr/e";
import { QuickBooksMark } from "@/components/mgr/brand-icons";

export type MoreNavView = { key: string; title: string; detail?: string; href?: string; mark?: "qbo" | "none" };

export function MoreView({ rows, linkRows }: { rows: readonly MoreNavView[]; linkRows?: boolean }) {
  return (
    <>
      {E.hd("More")}
      {rows.map((row) => (
        <Fragment key={row.key}>
          {E.nav(row.title, row.detail ?? "", "", row.mark === "qbo" ? QuickBooksMark : undefined, linkRows ? row.href : undefined)}
        </Fragment>
      ))}
    </>
  );
}
