// app/(app)/transfers/new-transfer-form.tsx — CommandForm for
// create_stock_transfer: source and destination locations (From bin defaults
// to the bin holding the most stock there, To bin to the location's first; with only one other location, picking From also
// picks it as To), and lines with quantities, each a SKU or empty kegs the From
// location holds. Materials move through the same command from the API. A wholly
// blank spare line is left out (transferPayloadLines); any other line must be
// complete, or Create transfer stays withheld (newTransferReason) — it is never
// silently dropped. `skusHref` is Catalog only for a user who may create a SKU.
// Create transfer opens the new transfer's detail page.
"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { CommandForm, CommandFormFooter, CommandFormMessage } from "@/components/mgr/command-form";
import { NewTransferView } from "@/components/mgr/views/new-transfer";
import { E } from "@/components/mgr/e";
import { useCommandForm } from "@/lib/commands/use-command-form";
import { checkedTransferLines, emptyKegOptions, linesForLocation, newTransferReason, onlyOtherLocation, transferBinStock, transferDraftLines, transferPayloadLines, type EmptyKegStock } from "@/lib/mgr/new-transfer-view";
import { countDefaultBin } from "@/lib/mgr/cycle-count-view";

type Location = { id: string; name: string };
type Bin = { id: string; location_id: string; name: string };
/** skuId is the picked option: a SKU id, or a pool and size of empty kegs. */
type Line = { skuId: string; qty: string };

/** `onHand` is get_bin_on_hand: picking From starts on the bin there holding the most of one SKU. */
export function NewTransferForm({ locations, bins, skus, kegs, onHand, skusHref, autoOpen = false }: { locations: Location[]; bins: Bin[]; skus: { id: string; label: string; whole?: "kegs" }[]; kegs: EmptyKegStock[]; onHand: { location_id: string; bin_id: string; sku_id: string; qty: number | string }[]; skusHref: string | null; autoOpen?: boolean }) {
  const router = useRouter();
  const [fromId, setFromId] = useState("");
  const [toId, setToId] = useState("");
  const [fromBin, setFromBin] = useState("");
  const [toBin, setToBin] = useState("");
  const [lines, setLines] = useState<Line[]>([{ skuId: "", qty: "" }]);
  const firstBin = (loc: string) => bins.filter((b) => b.location_id === loc)[0]?.id ?? "";
  const form = useCommandForm("create_stock_transfer", {
    defaultOpen: autoOpen,
    build: () => ({
      fromLocationId: fromId, toLocationId: toId,
      lines: transferPayloadLines(lines, fromBin, toBin),
    }),
    reset: () => { setFromId(""); setToId(""); setFromBin(""); setToBin(""); setLines([{ skuId: "", qty: "" }]); },
    onSuccess: data => router.push(`/transfers/${(data as { transferId: string }).transferId}`),
  });
  const checkedLines = checkedTransferLines(lines, skus, kegs, fromBin);
  const reason = newTransferReason({ fromId, toId, fromBinId: fromBin, toBinId: toBin, lines: checkedLines });
  const items = [...skus, ...emptyKegOptions(kegs, fromId)];
  const fromBins = bins.filter(bin => bin.location_id === fromId);
  const toBins = bins.filter(bin => bin.location_id === toId);
  const stock = useMemo(() => transferBinStock(onHand, fromBin), [fromBin, onHand]);
  const binName = fromBins.find(bin => bin.id === fromBin)?.name ?? "";
  const model = {
    from: locations.find(location => location.id === fromId)?.name ?? "",
    fromOptions: locations.map(location => location.name),
    fromBin: binName,
    fromBinOptions: fromBins.map(bin => bin.name),
    to: locations.find(location => location.id === toId)?.name ?? "",
    toOptions: locations.filter(location => location.id !== fromId).map(location => location.name),
    toBin: toBins.find(bin => bin.id === toBin)?.name ?? "",
    toBinOptions: toBins.map(bin => bin.name),
    skuOptions: items.map(item => ({ value: item.id, label: item.label })),
    skusHref,
    lines: transferDraftLines(checkedLines, items, stock, binName),
  };
  return (
    <CommandForm open={form.open} onOpenChange={open => { form.setOpen(open); router.replace(open ? "/transfers?newTransfer=1" : "/transfers", { scroll: false }); }} title="New transfer" trigger={<Button size="sm">New transfer</Button>}>
      <form onSubmit={event => { if (reason) { event.preventDefault(); return; } void form.submit(event); }} className="flex flex-col gap-4">
        <NewTransferView
          model={model}
          controls={{
            from: value => {
              const id = locations.find(location => location.name === value)?.id ?? "";
              setFromId(id); setFromBin(countDefaultBin(onHand, [{ id }], bins).binId); setLines(previous => linesForLocation(previous, kegs, id));
              if (!toId || toId === id) { const other = onlyOtherLocation(locations, id); setToId(other); setToBin(firstBin(other)); }
            },
            fromBin: value => setFromBin(fromBins.find(bin => bin.name === value)?.id ?? ""),
            to: value => { const id = locations.find(location => location.name === value)?.id ?? ""; setToId(id); setToBin(firstBin(id)); },
            toBin: value => setToBin(toBins.find(bin => bin.name === value)?.id ?? ""),
            lineSku: (index, value) => setLines(previous => previous.map((line, lineIndex) => lineIndex === index ? { ...line, skuId: value } : line)),
            lineQty: (index, value) => setLines(previous => previous.map((line, lineIndex) => lineIndex === index ? { ...line, qty: value } : line)),
            addLine: () => setLines(previous => [...previous, { skuId: "", qty: "" }]),
            removeLine: index => setLines(previous => previous.filter((_, lineIndex) => lineIndex !== index)),
          }}
          messages={<CommandFormMessage error={form.error} />}
          footer={<CommandFormFooter>{E.submit("Create transfer", { submitting: form.submitting, reason, busy: "Creating…" })}</CommandFormFooter>}
        />
      </form>
    </CommandForm>
  );
}
