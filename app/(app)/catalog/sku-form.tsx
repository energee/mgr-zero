// app/(app)/catalog/sku-form.tsx — CommandForm (bottom sheet on phone, dialog on desk) for update_sku, opened
// from a Sells as row on the Brand page. It mounts the shared SkuView; only the command wiring and footer live
// here. Creating a SKU is the Sells as switch (lib/mgr/brand-sells-view.ts).
"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { CommandForm, CommandFormFooter, CommandFormMessage } from "@/components/mgr/command-form";
import { E } from "@/components/mgr/e";
import { SkuView } from "@/components/mgr/views/sku";
import { useCommandForm } from "@/lib/commands/use-command-form";
import { toSkuViewProps, skuUpdateCommand, type KegPoolOption } from "@/lib/mgr/sku-view";

// Only mutable SKU facts are sent; changing its package means creating another SKU.
export function SkuEditForm({ sku, formatName, packageType, pools = [] }: { sku: { id: string; name: string; active: boolean; upc: string | null; keg_pool_id?: string | null; batch_share: number | string | null; portal_from_stock: boolean }; formatName: string; packageType?: string | null; pools?: KegPoolOption[] }) {
  const initial = toSkuViewProps({ formats: [], pools, sku: { ...sku, format_id: "", formats: { name: formatName, package_type: packageType } } });
  const [kegPool, setKegPool] = useState(sku.keg_pool_id ?? "");
  const [active, setActive] = useState(sku.active);
  const [portalFromStock, setPortalFromStock] = useState(sku.portal_from_stock);
  const [upc, setUpc] = useState(sku.upc ?? "");
  const [batchSharePercent, setBatchSharePercent] = useState(initial.batchSharePercent ?? "");
  const reset = () => { setActive(sku.active); setPortalFromStock(sku.portal_from_stock); setUpc(sku.upc ?? ""); setKegPool(sku.keg_pool_id ?? ""); setBatchSharePercent(initial.batchSharePercent ?? ""); };
  // Like the keg pool, Orderable from stock is sent only when it changed.
  const edit = skuUpdateCommand({ skuId: sku.id, active, upc, batchSharePercent, ...(portalFromStock !== sku.portal_from_stock ? { portalFromStock } : {}), ...(packageType === "keg" && kegPool !== (sku.keg_pool_id ?? "") ? { kegPoolId: kegPool || null } : {}) });
  const form = useCommandForm(edit.name, {
    target: sku.id,
    build: () => edit.input, reset,
    // Neither screen that opens this sheet shows every field. The brand page's Sells as row shows the format,
    // price and on/off switch; the SKU list row adds the UPC and a missing keg pool. A change to the batch share
    // or stock setting leaves both looking the same.
    onSuccess: () => toast.success("SKU saved"),
  });
  return (
    <CommandForm open={form.open} onOpenChange={(open) => { if (open) reset(); form.setOpen(open); }} title={`Edit SKU · ${sku.name}`} trigger={<Button variant="outline" size="sm">Edit SKU</Button>}>
      <form onSubmit={(event) => { if (edit.reason) { event.preventDefault(); return; } void form.submit(event); }} className="flex flex-col gap-4">
        <SkuView
          // A saved SKU keeps its format, so the picker has no options to offer.
          model={{ ...initial, active, portalFromStock, upc, kegPool, batchSharePercent }}
          controls={{ active: setActive, portalFromStock: setPortalFromStock, upc: setUpc, kegPool: setKegPool, batchSharePercent: setBatchSharePercent }}
          locked
          messages={<>
            <p className="text-sm">Create another SKU to use a different format.{packageType === "keg" && " Changing the keg pool affects future orders only."}</p>
            <p className="text-sm text-muted-foreground">Inactive SKUs leave inventory and order history intact and cannot be added to new orders. Clear UPC to remove it.</p>
            <CommandFormMessage error={form.error} />
          </>}
          footer={<CommandFormFooter>{E.submit("Save SKU", { submitting: form.submitting, reason: edit.reason })}</CommandFormFooter>}
        />
      </form>
    </CommandForm>
  );
}
