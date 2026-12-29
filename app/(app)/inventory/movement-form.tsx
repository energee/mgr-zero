// app/(app)/inventory/movement-form.tsx — CommandForm (bottom sheet on phone, dialog on desk) for the record_movement command.
// Choosing a SKU starts on the bin holding the most of it (countDefaultBin over
// get_bin_on_hand); a SKU with no stock keeps the picked bin (#1507). Picking a
// location preselects its first bin (list_bins is alphabetical). Until the user
// picks a lot, the form starts on the one lot holding all of the SKU's stock in
// that bin (startingLotId); No lot stays an option.
// No movement type is preselected: the user picks one, unless a deep link passed it (#1107).
// Record movement names what it still needs (movementReason), a wrong quantity
// or state is marked on its field, and an empty SKU picker links Catalog only
// when `skusHref` is set (#1113). A save toasts its receipt line and closes the
// form, since the ledger lists the movement (#1507). A deep link with `from`
// (Today's quick action) goes back there when the form closes (#1475).
// A newer deep link into the mounted form (a Finished goods row) chooses its SKU (#1507).
"use client";

import { classifyCommandFailure, command } from "@/lib/commands/client";
import { useBrewery } from "@/lib/brewery-provider";
import type { BinMoveStock } from "@/lib/commands/inventory";
import type { MovementKind } from "@/lib/commands/movement-input";
import { MOVEMENT_KIND_LABELS, MOVEMENT_TYPES, movementFieldErrors, movementFields, movementReason, requiresChannel, requiresDestState, startingLotId } from "@/lib/movement-form";
import { sentenceCase } from "@/lib/mgr/labels";
import { breweryDate } from "@/lib/date-format";
import { bblFixed } from "@/lib/volume";
import { US_STATE_CODES } from "@/lib/mgr/enums";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { passwordReturnHref } from "@/lib/mgr/entry-view";
import { Button } from "@/components/ui/button";
import { IrreversibleSubmit, stopEnterSubmit } from "@/components/mgr/irreversible-submit";
import { CommandForm, CommandFormFooter, CommandFormMessage } from "@/components/mgr/command-form";
import { RecordMovementView, type RecordMovementViewModel } from "@/components/mgr/views/record-movement";
import { useCommandForm } from "@/lib/commands/use-command-form";
import { movementReceiptLine } from "@/lib/mgr/movement-recorded-view";
import { countDefaultBin } from "@/lib/mgr/cycle-count-view";
import type { MovementInput } from "@/lib/commands/movement-input";

type MovementRow = { sku_id: string; location_id: string; bin_id: string; qty: number; bbl: number; type: string; dest_state: string | null; lot_id: string | null };

export function MovementForm({
  initial,
  initialLot,
  skus,
  locations,
  bins,
  channels,
  onHand,
  skusHref,
  timeZone,
}: {
  initial?: Partial<MovementInput>;
  initialLot?: { id: string; code: string } | null;
  skus: { id: string; label: string; bblPerUnit: number | null }[];
  locations: { id: string; name: string; uses: string[] }[];
  bins: { id: string; location_id: string; name: string }[];
  channels: { id: string; name: string; system_code: string | null }[];
  /** get_bin_on_hand rows: a chosen SKU starts on the bin holding the most of it. */
  onHand: { sku_id: string; location_id: string; bin_id: string; qty: number | string }[];
  /** Catalog, for a user who may create a SKU (create_sku); null otherwise. */
  skusHref: string | null;
  /** breweries.timezone: Counted on starts on the brewery's today. */
  timeZone: string;
}) {
  const breweryId = useBrewery();
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const search = searchParams.toString();
  const movementOpen = pathname === "/inventory" && searchParams.get("recordMovement") === "1";
  const [stock, setStock] = useState<{ breweryId: string; locationId: string; rows?: BinMoveStock[]; error?: string } | null>(null);
  // null until the user picks a lot (or No lot): until then the form starts on startingLotId.
  const [lotChoice, setLotChoice] = useState<string | null>(initialLot?.id ?? initial?.lotId ?? null);
  // The bin holding the most of a SKU, or null when it has no stock anywhere.
  const stockedBin = (id: string) => {
    const held = onHand.filter(row => row.sku_id === id && Number(row.qty) > 0);
    return held.length ? countDefaultBin(held, locations, bins) : null;
  };
  const [skuId, setSkuId] = useState(initial?.skuId ?? "");
  const [start] = useState(() => initial?.locationId ? null : stockedBin(initial?.skuId ?? ""));
  const [locationId, setLocationId] = useState(initial?.locationId ?? start?.locationId ?? "");
  const [binId, setBinId] = useState(initial?.binId ?? start?.binId ?? "");
  function chooseSku(id: string) {
    setSkuId(id); setLotChoice(null);
    const held = stockedBin(id);
    if (held) { setLocationId(held.locationId); setBinId(held.binId); }
  }
  const [qty, setQty] = useState(initial?.qty == null ? "" : String(Math.abs(initial.qty)));
  const [direction, setDirection] = useState<"add" | "remove">((initial?.qty ?? 1) < 0 ? "remove" : "add");
  const [destState, setDestState] = useState(initial?.destState ?? "");
  const [type, setType] = useState<MovementKind | "">((initial?.type as MovementKind | undefined) ?? "");
  // A hand-entered movement is a taproom event far more often than not, so
  // the system Taproom channel is preselected. Its name can be edited, so it is found by system_code.
  const defaultChannelId = (channels.find((c) => c.system_code === "taproom") ?? channels[0])?.id ?? "";
  const [saleChannelId, setSaleChannelId] = useState(initial?.saleChannelId ?? defaultChannelId);
  const [note, setNote] = useState(initial?.note ?? "");
  // Counted on shows the brewery's today until someone picks a day. Only a
  // picked day is sent, and only for an adjustment.
  const [pickedDay, setPickedDay] = useState<string>();
  const today = breweryDate(timeZone);
  const countedOn = type === "adjustment" ? pickedDay : undefined;
  // A Finished goods row's Record movement soft-navigates into this mounted
  // form, whose fields seed only on mount: choose each new link's SKU (#1507).
  const linkedSkuId = movementOpen ? searchParams.get("skuId") : null;
  const [seenSkuId, setSeenSkuId] = useState(linkedSkuId);
  if (linkedSkuId !== seenSkuId) {
    setSeenSkuId(linkedSkuId);
    if (skus.some(item => item.id === linkedSkuId)) chooseSku(linkedSkuId!);
  }
  const form = useCommandForm("record_movement", {
    onSuccess: data => {
      const movement = data as MovementRow;
      toast.success("Movement recorded", { description: movementReceiptLine({
        sku: skus.find(s => s.id === movement.sku_id)?.label ?? "—",
        qty: movement.qty, kind: sentenceCase(movement.type), destState: movement.dest_state ?? undefined, bbl: movement.bbl,
        place: `${locations.find(l => l.id === movement.location_id)?.name ?? "—"} / ${bins.find(b => b.id === movement.bin_id)?.name ?? "—"}`,
        // Read before reset clears the lot choices (#1382).
        lot: lotChoices.find(lot => lot.id === movement.lot_id)?.code,
      }) });
      leave();
    },
    build: () => ({ skuId, locationId, binId, lotId: lotId || undefined, ...movementFields(type, qty, direction, destState, saleChannelId), type, note: note || undefined, countedOn }),
    reset: () => { setLotChoice(null); setStock(null); setSkuId(""); setLocationId(""); setBinId(""); setQty(""); setType(""); setSaleChannelId(defaultChannelId); setNote(""); setPickedDay(undefined); setDestState(""); setDirection("add"); },
  });

  useEffect(() => {
    if (!locationId || !movementOpen) return;
    let live = true;
    command(breweryId, "get_bin_move_stock", { locationId })
      .then(data => { if (live) setStock({ breweryId, locationId, rows: data as BinMoveStock[] }); })
      .catch(err => { if (live) setStock({ breweryId, locationId, error: classifyCommandFailure(err).message }); });
    return () => { live = false; };
  }, [breweryId, locationId, movementOpen]);
  const selectedStock = stock?.breweryId === breweryId && stock.locationId === locationId ? stock : null;
  const binRows = (selectedStock?.rows ?? []).filter(item => item.kind === "sku" && item.stock_id === skuId && item.bin_id === binId);
  const availableLots = binRows.filter((item): item is BinMoveStock & { lot_id: string } => item.lot_id !== null);
  const lotId = startingLotId(lotChoice, binRows);
  const lotChoices = availableLots.map(lot => ({ id: lot.lot_id, code: lot.lot_code, label: `${lot.lot_code} · ${lot.qty} available` }));
  if (initialLot?.id === lotId && !lotChoices.some(lot => lot.id === initialLot.id)) {
    lotChoices.push({ id: initialLot.id, code: initialLot.code, label: initialLot.code });
  }
  const selectedLot = lotChoices.find(lot => lot.id === lotId);
  const lotLabel = lotId ? selectedLot?.code : "No lot (untracked)";
  const onHandQty = selectedStock?.rows && skuId && binId && lotLabel
    ? Number(binRows.find(item => (item.lot_id ?? "") === lotId)?.qty ?? 0)
    : undefined;
  const reason = movementReason({ type, skuId, locationId, binId, saleChannelId, qty, destState, countedOn })
    ?? (!lotLabel ? "Still needed: a readable lot. Choose an available lot or No lot (untracked)." : null);
  const fields = reason ? null : movementFields(type, qty, direction, destState, saleChannelId);
  const balancePreview = onHandQty !== undefined && fields
    ? ` · ${onHandQty} now, ${Math.round((onHandQty + fields.qty) * 100) / 100} after`
    : "";
  const unitVolume = skus.find(s => s.id === skuId)?.bblPerUnit;
  const selectedSku = skus.find(item => item.id === skuId);
  const selectedLocation = locations.find(item => item.id === locationId);
  const selectedBin = bins.find(item => item.id === binId);
  const selectedChannel = channels.find(item => item.id === saleChannelId);
  const lotOptions = [{ value: "", label: "No lot (untracked)" }, ...lotChoices.map(lot => ({ value: lot.id, label: lot.label }))];
  const movementModel: RecordMovementViewModel = {
    // An empty `kind` shows the Select movement type placeholder and
    // no pressed toggle.
    kind: sentenceCase(type), kindOptions: MOVEMENT_KIND_LABELS,
    sku: selectedSku?.label ?? "", skuId, skuOptions: skus.map(item => ({ value: item.id, label: item.label })), skusHref,
    location: selectedLocation?.name ?? "", locationOptions: locations.map(item => item.name),
    bin: selectedBin?.name ?? "", binOptions: bins.filter(item => item.location_id === locationId).map(item => item.name),
    // The channels are the brewery's own rows, read by list_sale_channels.
    channel: selectedChannel?.name ?? "", channelOptions: requiresChannel(type) ? channels.map(item => item.name) : [],
    destState, destStateOptions: requiresDestState(type) ? US_STATE_CODES : [],
    qty, errors: movementFieldErrors(type, qty, destState),
    onHand: onHandQty !== undefined ? `${onHandQty} on hand in ${selectedBin?.name} · ${lotLabel}` : undefined,
    preview: fields ? `Preview: ${fields.qty > 0 ? "+" : ""}${fields.qty} SKU units${unitVolume != null ? ` · ${bblFixed(fields.qty * unitVolume)}` : ""} · ${sentenceCase(type)}${fields.destState ? ` · ${fields.destState}` : ""}${balancePreview}. Volume is calculated when recorded.` : undefined,
    direction: type === "adjustment" ? direction === "add" ? "Add stock" : "Remove stock" : undefined,
    directionOptions: type === "adjustment" ? ["Add stock", "Remove stock"] : undefined,
    lot: lotId ? selectedLot?.label ?? "—" : "No lot (untracked)",
    lotId, lotOptions,
    note,
    countedOn: type === "adjustment" ? { day: pickedDay ?? today, today } : undefined,
  };

  function onTypeChange(next: MovementKind) {
    setType(next);
  }

  // A closing dialog owns only the URL it rendered, never a newer navigation.
  function ownsCurrentUrl() {
    return pathname === "/inventory" && window.location.pathname === pathname
      && new URLSearchParams(window.location.search).toString() === search;
  }

  // Native history updates Next's URL hooks synchronously without queuing an
  // RSC navigation that could overwrite a subsequent Today/Ask MGR handoff.
  function clearDeepLinkUrl() {
    if (!movementOpen || !ownsCurrentUrl()) return;
    const params = new URLSearchParams(search);
    for (const key of ["recordMovement", "movementHandoff", "skuId", "locationId", "binId", "lotId", "qty", "type", "saleChannelId", "destState", "note"]) {
      params.delete(key);
    }
    const query = params.toString();
    window.history.replaceState(null, "", `/inventory${query ? `?${query}` : ""}${window.location.hash}`);
  }

  // Back to the page that sent us (only an in-app path), else stay on Finished goods.
  function leave() {
    const from = searchParams.get("from");
    if (from) router.replace(passwordReturnHref(from));
    else clearDeepLinkUrl();
  }

  function changeOpen(open: boolean) {
    if (!ownsCurrentUrl()) return;
    // The URL shows this form, so leaving it mid-send would hide a refusal (setOpen refuses that close too).
    if (!open && form.busy) return;
    form.setOpen(open);
    if (!open) {
      leave();
      return;
    }
    const params = new URLSearchParams(search);
    params.set("recordMovement", "1");
    window.history.pushState(null, "", `/inventory?${params}${window.location.hash}`);
  }

  return (
    <CommandForm open={movementOpen} onOpenChange={changeOpen} title="Record movement" trigger={<Button size="sm">Record movement</Button>}>
        <form onKeyDown={stopEnterSubmit} onSubmit={e => { if (!fields) { e.preventDefault(); return; } void form.submit(e); }} className="flex flex-col gap-4">
          <RecordMovementView
            model={movementModel}
            controls={{
              kind: value => { const next = MOVEMENT_TYPES[MOVEMENT_KIND_LABELS.indexOf(value)]; if (next) onTypeChange(next); },
              sku: chooseSku,
              location: value => { const id = locations.find(item => item.name === value)?.id ?? ""; setLocationId(id); setLotChoice(null); setBinId(bins.find(item => item.location_id === id)?.id ?? ""); },
              bin: value => { setBinId(bins.find(item => item.location_id === locationId && item.name === value)?.id ?? ""); setLotChoice(null); },
              channel: value => setSaleChannelId(channels.find(item => item.name === value)?.id ?? ""),
              destState: value => setDestState(value.toUpperCase()),
              direction: value => setDirection(value === "Remove stock" ? "remove" : "add"),
              lot: setLotChoice,
              qty: setQty,
              countedOn: setPickedDay,
              note: setNote,
            }}
            messages={<><CommandFormMessage error={selectedStock?.error} /><CommandFormMessage error={form.error} /></>}
            footer={<CommandFormFooter>
            <IrreversibleSubmit label="Record movement" busy="Recording…" submitting={form.submitting} reason={reason} />
          </CommandFormFooter>}
          />
        </form>
    </CommandForm>
  );
}
