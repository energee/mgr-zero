"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { CommandForm, CommandFormFooter, CommandFormMessage } from "@/components/mgr/command-form";
import { E } from "@/components/mgr/e";
import { useCommandForm } from "@/lib/commands/use-command-form";
import { UNPRICED } from "@/lib/mgr/brand-view";
import { submitReason } from "@/lib/mgr/submit-reason";

type Brand = { id: string; name: string; price_group_id: string | null };

export function BrandPriceGroupAssignment({ brands, groups }: {
  brands: Brand[];
  groups: { id: string; name: string }[];
}) {
  // Keep the brand the picker was filled from, even if the page refreshes while the dialog is open.
  const [selected, setSelected] = useState<Brand>();
  // The dialog can reopen before router.refresh replaces the list that preceded this save.
  const [saved, setSaved] = useState<{ list: Brand[]; row: Brand }>();
  const brandId = selected?.id ?? "";
  const [groupId, setGroupId] = useState<string>(UNPRICED);
  const form = useCommandForm("set_brand_price_group", {
    build: () => ({ brandId, priceGroupId: groupId === UNPRICED ? null : groupId, expected: { price_group_id: selected?.price_group_id } }),
    onSuccess: row => setSaved({ list: brands, row: row as Brand }),
    reset: () => { setSelected(undefined); setGroupId(UNPRICED); },
    target: brandId,
  });
  function selectBrand(id: string) {
    const brand = saved?.list === brands && saved.row.id === id ? saved.row : brands.find(brand => brand.id === id);
    setSelected(brand);
    setGroupId(brand?.price_group_id ?? UNPRICED);
  }
  return <CommandForm open={form.open} onOpenChange={form.setOpen} title="Assign brand price group" trigger={<Button variant="outline" size="sm">Assign brand</Button>}>
    <form onSubmit={form.submit} className="flex flex-col gap-4">
      {E.searchPick("Brand", brandId, brands.map(brand => ({ value: brand.id, label: brand.name })), { onChange: selectBrand })}
      {E.pick("Price group", groupId, [{ value: UNPRICED, label: "No price group" }, ...groups.map(group => ({ value: group.id, label: group.name }))], { onChange: setGroupId })}
      <CommandFormMessage error={form.error} />
      <CommandFormFooter>{E.submit("Save assignment", { submitting: form.submitting, reason: submitReason(brandId ? [] : ["a brand"]) })}</CommandFormFooter>
    </form>
  </CommandForm>;
}
