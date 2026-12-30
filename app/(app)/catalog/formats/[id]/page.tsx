import { cache } from "react";
import { E } from "@/components/mgr/e";
import { PackageBomView } from "@/components/mgr/views/package-bom";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { canRun } from "@/lib/commands/registry";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import { orNotFound } from "@/lib/mgr/not-found";
import { toPackageBomViewProps } from "@/lib/mgr/package-bom-view";
import { canComposeFormat, eligibleChildren } from "@/lib/format-edit-rules";
import "@/lib/commands/all";
import { FormatForm } from "../../format-form";
import { packageVolume, type FormatSnapshot } from "@/lib/mgr/format-view";
import { PourForm } from "../../pour-form";
import { FormatRowsForm } from "./rows-form";
import { DeleteCommandButton } from "../../../delete-command-button";
import { DeleteFormatControl } from "@/components/mgr/views/delete-format";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { title } = await getFormatPageData(id);
  return { title };
}

type Detail = {
  format: { price_group_id: string | null; price_groups: { name: string } | null; ounces: number | null; id: string; name: string; basis: "packaged" | "poured"; bbl_per_unit: string | null; package_type: string | null; keg_size: string | null; units_per_case: number | null; pallet_fit: number | null; pallet_fit_mixed: number | null };
  components: { child_format_id: string; qty: number }[];
  lines: { material_id: string; qty_per_unit: number; on_break: "consumed" | "return_to_stock" }[];
  formats: { id: string; name: string; basis: string; bbl_per_unit: string | null; composed: boolean }[];
  materials: { id: string; name: string; base_uom: string; active: boolean }[];
  usedAsChild: boolean;
  hasActiveSku: boolean;
};

const getFormatPageData = cache(async function getFormatPageData(id: string) {
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  const data = await orNotFound(runCommand("get_format_composition", { formatId: id }, ctx, "this format")) as Detail;
  const { basis, name, price_groups } = data.format;
  return { ctx, data, title: basis === "poured" ? `${price_groups?.name ?? "Price group"} · ${name}` : name };
});

export default async function FormatPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx, data, title } = await getFormatPageData(id);
  const writable = canRun(ctx, "upsert_format");
  if (data.format.basis === "poured") {
    const f = data.format;
    const canManagePours = writable && canRun(ctx, "upsert_price_group");
    return <>{E.back("Catalog", title, canManagePours && f.price_group_id ? <PourForm key={`${f.id}-${f.name}-${f.ounces}`} priceGroupId={f.price_group_id} groupName={f.price_groups?.name} pour={{ id: f.id, name: f.name, ounces: f.ounces! }} /> : undefined, "/catalog")}{E.polite(`${f.ounces} oz · poured · never held as stock`)}</>;
  }
  const children = eligibleChildren(id, data.formats);
  const volume = data.formats.find(format => format.id === id)?.bbl_per_unit;
  const components = data.components.map((c) => ({ id: c.child_format_id, qty: String(c.qty) }));
  const lines = data.lines.map((l) => ({ id: l.material_id, qty: String(l.qty_per_unit), onBreak: l.on_break }));
  const materialOptions = data.materials.map(m => ({ id: m.id, name: `${m.name} (${m.base_uom})${m.active ? "" : " · inactive"}` }));
  const bomModel = toPackageBomViewProps({
    lines: data.lines.map((line) => ({
      material: data.materials.find((material) => material.id === line.material_id) ?? null,
      qty_per_unit: line.qty_per_unit,
      on_break: line.on_break,
    })),
  });
  const composable = canComposeFormat(data.format, data.usedAsChild);
  return <>
    {E.back("Catalog", title, writable ? <FormatForm key={JSON.stringify(data.format)} format={{ ...data.format, composed: components.length > 0 } satisfies FormatSnapshot["format"]} canSetPalletFit={ctx.roles.includes("admin")}
      deleteAction={ctx.roles.includes("admin") ? <DeleteCommandButton control={DeleteFormatControl} command="delete_format" input={{ formatId: id }} name={data.format.name} redirect="/catalog" /> : null}
      canCompose={components.length === 0 && composable}
      materials={<FormatRowsForm key={JSON.stringify(lines)} formatId={id} kind="bom" initial={lines} options={materialOptions} />}
      contents={composable ? <section className="pt-3"><h3 className="text-sm font-medium">Package contents</h3><div className="pt-3"><FormatRowsForm key={JSON.stringify(components)} formatId={id} kind="components" initial={components} options={children} /></div></section> : undefined}
    /> : undefined, "/catalog")}
    <p className="text-sm text-muted-foreground">Shared format · {volume == null ? "No beer volume yet — add package contents" : `${packageVolume(volume, data.format.package_type)} of beer per package`}</p>
    {writable && !data.usedAsChild && !data.hasActiveSku && E.polite(<>No beer sells in this yet. Switch it on under Sells as on a {E.link("brand", "/catalog")}.</>)}
    {composable || components.length > 0 ? <section className="flex flex-col gap-3 border-t pt-5">
      {E.group("Package contents", E.help("Smaller packages inside this one, such as six four-packs in a case. Change them in Edit format.", "About Package contents"))}
      {components.length ? E.tbl(["Package", "Quantity"], components.map((c) => [data.formats.find((f) => f.id === c.id)?.name ?? c.id, c.qty]), ["l", "r"]) : E.blank("Add the packages inside to calculate the total volume")}
    </section> : null}
    <PackageBomView
      model={bomModel}
      createAction={E.group("Packaging materials · optional")}
      footer={null}
    />
    {!writable ? E.polite("Admin and Sales can edit this format.") : null}
  </>;
}
