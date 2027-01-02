// components/mgr/views/tap-board.tsx — Tap board and its Tap / Kick / Swap
// sheet, used by /taproom/board. The sheet's submit is
// withheld with a reason, and a guest field the user has left is marked, from one rule set
// (tapSheetNeeds); an empty keg SKU picker says where keg SKUs are made (#1114).
"use client";
import { useId, useState, type FormEvent } from "react";
import { E, type PickEmpty } from "@/components/mgr/e";
import { noTaproomLocations, TaproomHeader } from "@/components/mgr/views/taproom-empty";
import { IrreversibleSubmit, stopEnterSubmit } from "@/components/mgr/irreversible-submit";
import { formatDateTime, formatDayHeader } from "@/lib/date-format";
import { bblExact } from "@/lib/volume";
import { Button } from "@/components/ui/button";
import { CommandForm, CommandFormFooter, CommandFormMessage } from "@/components/mgr/command-form";
import type { ScopeOption } from "@/components/mgr/scope-pick";
import { tapLabel, fillLabel, OPENING_FILLS, CLOSING_FILLS, CLOSING_REASONS, closingFields, tapSheetNeeds, tapSheetReason, tapStockNote, openTapBoardSheet, editTapBoardSheet, type TapBoardState, type TapBoardSheet, type TapSheetFields, type TapInterval, type TapHistory, type TapSku } from "@/lib/mgr/tap-board-state";
import { TAP_NUMBER_MAX_DIGITS } from "@/lib/tap-number";
import { KEG_BBL } from "@/lib/mgr/format-view";
import { SIZE_LABEL } from "@/lib/mgr/keg-labels";

const volume = (value: number) => bblExact(value, 4);
const actor = (label: string | null) => label || "staff";
// "opened full" / "opened 60%": the Opening fill chip's own word (#1192).
const opened = (tap: TapInterval) => `opened ${fillLabel(OPENING_FILLS, tap.opening_fill).toLowerCase()}`;

const VERBS = { tap: "Tap keg", kick: "Kick keg", swap: "Swap keg" } as const;
/** "Tap 4", or null for an unnumbered keg: it is named by its beer alone, never "Tap unnumbered" (#1481). */
const tapName = (tap: TapInterval) => tap.tap_number === null ? null : `Tap ${tap.tap_number}`;
/** "Tap 4 · Lantern Pils", or the beer alone for an unnumbered keg. */
const tapTitle = (tap: TapInterval) => [tapName(tap), tapLabel(tap)].filter(Boolean).join(" · ");
/** A closed keg's reason, then its remaining fill unless the reason already says it was empty. */
const closedAs = (tap: TapHistory) => tap.close_reason === "Kicked empty" && Number(tap.closing_fill) === 0 ? tap.close_reason : `${tap.close_reason} · ${fillLabel(CLOSING_FILLS, tap.closing_fill)}`;

function fillChips<Fill extends number>(label: string, options: readonly (readonly [Fill, string])[], value: Fill | null, onChange: (fill: Fill) => void) {
  return E.chips(options.map(([, text]) => text), options.findIndex(([fill]) => fill === value), { label, onChange: index => onChange(options[index][0]) });
}

const NO_KEG_SKUS = "No beers with a keg size yet. Choose Guest under Whose keg to tap a guest beer.";
/** Builds the keg SKU picker's empty state, shown when no active keg SKU has
 *  a keg volume. With `skusHref` (Catalog, for a user who may create a SKU) it
 *  links there; without it it says who adds them. */
const kegSkuEmptyState = (skusHref: string | null | undefined): PickEmpty => skusHref
  ? { text: NO_KEG_SKUS, label: "Add a keg beer", href: skusHref }
  : { text: `${NO_KEG_SKUS} An admin or sales member adds keg beers in Catalog.` };

/** `timeZone` is the brewery's: the server renders this client view first, so both sides must format in one zone (#442).
 *  `taproomBin` names the bin a tapped keg of ours moves to (TapBoardNavigation).
 *  `closedFact` says who already closed this keg and when. The sheet then offers only `onBack`, unless its own save is still uncertain: that keeps **Retry unchanged**. */
export function TapKegView({ sheet: controlledSheet, skus, skusHref, taproomBin, timeZone, onEdit, closedFact, onBack }: { sheet: TapBoardSheet; skus: TapSku[]; skusHref?: string | null; taproomBin?: string; timeZone: string; onEdit?: (fields: Partial<TapSheetFields>) => void; closedFact?: string | null; onBack?: () => void }) {
  const idPrefix = useId();
  const [internalSheet, setInternalSheet] = useState(controlledSheet);
  const [customGuestSize, setCustomGuestSize] = useState(false);
  // Field errors wait until the user leaves the field.
  const [blurred, setBlurred] = useState<{ guestLabel?: true; guestNominalBbl?: true; tapNumber?: true }>({});
  const sheet = onEdit ? controlledSheet : internalSheet;
  const locked = sheet.attempt.kind === "submitting" || sheet.attempt.kind === "unknown";
  const edit = (patch: Partial<TapSheetFields>) => { if (!locked) { if (onEdit) onEdit(patch); else setInternalSheet(current => ({ ...current, fields: { ...current.fields, ...patch } })); } };
  // An unanswered save may itself be what closed the keg, so it keeps its retry, with the fact above the button.
  const alreadyClosed = !locked && Boolean(closedFact);
  const needs = tapSheetNeeds(sheet);
  const stockNote = alreadyClosed ? null : tapStockNote(sheet);
  const fieldError = (field: "guestLabel" | "guestNominalBbl" | "tapNumber") => blurred[field] && needs[field] ? `Enter ${needs[field]}.` : undefined;
  // E.submit and IrreversibleSubmit show "Saving" themselves from submit.submitting.
  const label = sheet.attempt.kind === "unknown" ? "Retry unchanged" : VERBS[sheet.kind];
  const submit = { submitting: sheet.attempt.kind === "submitting", reason: tapSheetReason(sheet) };
  // Only this swap may reuse its inactive beer; it is not offered on a new tap.
  const skuOptions = skus.filter(sku => sku.active || (sheet.kind === "swap" && sku.id === sheet.interval?.sku_id))
    .sort((a, b) => Number(a.here <= 0) - Number(b.here <= 0))
    .map(sku => ({ value: sku.id, label: `${sku.name} · ${volume(sku.nominalBbl)} · ${sku.here} here` }));
  const standardSize = Object.keys(KEG_BBL).find(size => KEG_BBL[size] === Number(sheet.fields.guestNominalBbl));
  let guestSize = standardSize ?? "";
  if (customGuestSize || (!standardSize && sheet.fields.guestNominalBbl)) guestSize = "other";
  return <>
    <fieldset disabled={locked || alreadyClosed} className="flex flex-col gap-3">
      {sheet.interval && <>{E.ttl(sheet.kind === "kick" ? sheet.interval.tap_number === null ? VERBS.kick : `Kick tap ${sheet.interval.tap_number}` : "Coming off")}{E.fld(sheet.kind === "kick" ? "Coming off" : tapName(sheet.interval) ?? "Keg", `${tapLabel(sheet.interval)} · ${volume(sheet.interval.nominal_bbl)} · on since ${formatDateTime(sheet.interval.opened_at, timeZone)} · ${actor(sheet.interval.opened_by_label)}`)}</>}
      {sheet.kind !== "tap" && <>
        {E.pick("Reason", sheet.fields.reason, CLOSING_REASONS, { id: `${idPrefix}-close-reason`, onChange: (nextValue: string) => edit(closingFields(nextValue)) })}
        {E.ttl("Remaining")}
        {fillChips("Remaining", CLOSING_FILLS, sheet.fields.closeFill, closeFill => edit({ closeFill }))}
      </>}
      {stockNote && E.info(stockNote)}
      {sheet.kind !== "kick" && <>
        {E.ttl("Going on")}
        {E.pick("Whose keg", sheet.fields.identity, [{ value: "own", label: "Ours" }, { value: "guest", label: "Guest" }], { id: `${idPrefix}-identity`, onChange: (nextValue: string) => edit({ identity: nextValue as TapSheetFields["identity"] }) })}
        {sheet.fields.identity === "own" && E.pick("Beer", sheet.fields.skuId, skuOptions, { id: `${idPrefix}-sku`, placeholder: "Choose a keg", empty: kegSkuEmptyState(skusHref), help: "Recorded stock across every bin here, including kegs already on tap or picked for an order or transfer. It is not a count of spare kegs.", onChange: (nextValue: string) => edit({ skuId: nextValue }), required: true })}
        {sheet.fields.identity !== "guest" && taproomBin && E.info(`If ${taproomBin} has no spare, one moves there from a bin that does.`)}
        {sheet.fields.identity === "guest" && <>
          {E.edit("Guest beer", sheet.fields.guestLabel, "text", undefined, { id: `${idPrefix}-guest-label`, onChange: (nextValue: string) => edit({ guestLabel: nextValue }), onBlur: () => setBlurred(current => ({ ...current, guestLabel: true })), error: fieldError("guestLabel"), required: true, maxLength: 200 })}
          {E.pick("Keg size", guestSize, [...Object.keys(KEG_BBL).map(size => ({ value: size, label: SIZE_LABEL[size] })), { value: "other", label: "Other" }], { id: `${idPrefix}-guest-size`, placeholder: "Choose a size", required: true, onChange: (size: string) => { setCustomGuestSize(size === "other"); edit({ guestNominalBbl: size === "other" ? "" : String(KEG_BBL[size]) }); } })}
          {guestSize === "other" && E.edit("Size (bbl)", sheet.fields.guestNominalBbl, "number", undefined, { id: `${idPrefix}-guest-bbl`, onChange: (nextValue: string) => edit({ guestNominalBbl: nextValue }), onBlur: () => setBlurred(current => ({ ...current, guestNominalBbl: true })), error: fieldError("guestNominalBbl"), required: true, min: "0", step: "any" })}
        </>}
        {E.edit("Tap number · optional", sheet.fields.tapNumber, "text", undefined, { id: `${idPrefix}-tap-number`, inputMode: "numeric", onChange: (nextValue: string) => edit({ tapNumber: nextValue }), onBlur: () => setBlurred(current => ({ ...current, tapNumber: true })), error: fieldError("tapNumber"), maxLength: TAP_NUMBER_MAX_DIGITS, help: "Two kegs can share a number. A keg with no number sorts last." })}
        {E.ttl("Opening fill")}
        {fillChips("Opening fill", OPENING_FILLS, sheet.fields.openingFill, openingFill => edit({ openingFill }))}
      </>}
    </fieldset>
    {sheet.kind !== "tap" && E.info("A closed keg’s entry cannot be edited or deleted.")}
    {sheet.attempt.kind === "unknown" && <CommandFormMessage tone="warning">No trustworthy response arrived. Retry unchanged to recover the original result.</CommandFormMessage>}
    {(sheet.attempt.kind === "error" || sheet.attempt.kind === "unknown") && <CommandFormMessage error={sheet.attempt.message} />}
    {sheet.attempt.kind === "unknown" && <CommandFormMessage tone="warning">{closedFact}</CommandFormMessage>}
    {alreadyClosed
      ? <CommandFormFooter><CommandFormMessage tone="warning" className="md:self-center">{closedFact}</CommandFormMessage><Button type="button" onClick={onBack}>Back to the tap board</Button></CommandFormFooter>
      : <CommandFormFooter>{sheet.kind === "swap" ? <IrreversibleSubmit label={label} {...submit} /> : E.submit(label, { ...submit, variant: sheet.kind === "kick" ? "destructive" : "default" })}</CommandFormFooter>}
  </>;
}

/** `skusHref` is where keg SKUs are made, for the empty keg SKU picker (kegSkuEmptyState).
 *  `locationsHref` is Locations, for a user who may add one; shown when there is no taproom (noTaproomLocations).
 *  `taproomBin` is the name of the location's taproom bin, when it has one. */
export type TapBoardNavigation = { backHref?: string; countHref?: string; varianceHref?: string; moveStockHref?: string; skusHref?: string | null; locationsHref?: string | null; locations: ScopeOption[]; location: string; taproomBin?: string };

/** `timeZone` is the brewery's: the server renders this client view first, so both sides must format in one zone (#442). */
export function TapBoardView({ state: controlledState, skus, timeZone, navigation, pollError, onOpen, onClose, onEdit, onSubmit }: {
  state: TapBoardState; skus: TapSku[]; timeZone: string; navigation: TapBoardNavigation; pollError?: string | null;
  onOpen?: (kind: "tap" | "kick" | "swap", interval: TapInterval | null) => void; onClose?: () => void;
  onEdit?: (fields: Partial<TapSheetFields>) => void; onSubmit?: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const [internalState, setInternalState] = useState(controlledState);
  const state = onOpen ? controlledState : internalState;
  const open = onOpen ?? ((kind: "tap" | "kick" | "swap", interval: TapInterval | null) => setInternalState(current => openTapBoardSheet(current.snapshot, kind, interval, navigation.location)));
  const edit = onEdit ?? ((fields: Partial<TapSheetFields>) => setInternalState(current => editTapBoardSheet(current, fields)));
  const close = onClose ?? (() => setInternalState(current => ({ ...current, sheet: null })));
  const sheet = state.sheet;
  const closed = sheet?.interval && state.snapshot.history.find(tap => tap.id === sheet.interval?.id);
  const locked = sheet?.attempt.kind === "submitting" || sheet?.attempt.kind === "unknown";
  const actionNames = new Map<string, string>();
  for (const [title, taps] of Map.groupBy(state.snapshot.open, tapTitle)) {
    if (taps.length === 1) {
      actionNames.set(taps[0].id, title);
      continue;
    }
    const details = Map.groupBy(taps, tap => `${title} · ${volume(tap.nominal_bbl)} · opened ${formatDateTime(tap.opened_at, timeZone)}`);
    for (const [name, matches] of details) {
      for (const tap of matches) actionNames.set(tap.id, matches.length === 1 ? name : `${name} · reference ${tap.id}`);
    }
  }
  const actions = (tap: TapInterval) => {
    const name = actionNames.get(tap.id)!;
    return <div className="mt-2 flex flex-wrap gap-1">
      <Button type="button" size="sm" variant="outline" disabled={state.refreshing} onClick={() => open("swap", tap)}>{E.verb("Swap", name)}</Button>
      <Button type="button" size="sm" variant="destructive" disabled={state.refreshing} onClick={() => open("kick", tap)}>{E.verb("Kick", name)}</Button>
    </div>;
  };
  return <>
    <TaproomHeader title="Tap board" backHref={navigation.backHref} countHref={navigation.countHref} varianceHref={navigation.varianceHref} moveStockHref={navigation.moveStockHref} locations={navigation.locations} location={navigation.location} />
    <div className="flex items-center justify-between gap-2">{E.ttl("On tap")}<Button type="button" size="sm" disabled={navigation.locations.length === 0 || state.refreshing} onClick={() => open("tap", null)}>Tap keg</Button></div>
    <CommandForm open={Boolean(sheet)} onOpenChange={next => { if (!next && !locked) close(); }} title={sheet?.kind === "kick" ? "Kick keg" : sheet?.kind === "swap" ? "Swap keg" : "Tap keg"}>
      {sheet && <form onKeyDown={stopEnterSubmit} onSubmit={event => { event.preventDefault(); onSubmit?.(event); }} className="flex flex-col gap-3"><TapKegView key={sheet.interval?.id ?? "new-tap"} sheet={sheet} skus={skus} skusHref={navigation.skusHref} taproomBin={navigation.taproomBin} timeZone={timeZone} onEdit={edit} onBack={close} closedFact={closed ? `${tapLabel(closed)} was already closed ${formatDateTime(closed.closed_at, timeZone)} by ${actor(closed.closed_by_label)}.` : null} /></form>}
    </CommandForm>
    <CommandFormMessage tone="warning">{pollError}</CommandFormMessage>
    <div role="status">{state.refreshing && E.polite("Updating the board…")}</div>
    <div aria-busy={Boolean(state.refreshing)}>
      {navigation.locations.length === 0 ? noTaproomLocations(navigation.locationsHref) : state.snapshot.open.length === 0 ? E.polite("No kegs are on tap.") :
        E.tiles(state.snapshot.open.map(tap => [tap.tap_number ?? "unnumbered", `${tapLabel(tap)}${tap.sku_id ? "" : " · keg"}`, <>{volume(tap.nominal_bbl)} · on <time dateTime={tap.opened_at} title={formatDateTime(tap.opened_at, timeZone)}>{formatDayHeader(tap.opened_at, timeZone)}</time> by {actor(tap.opened_by_label)} · {opened(tap)}{tap.not_in_inventory ? " · not in taproom stock · excluded from variance" : ""}{!tap.sku_id && " · no guest yield"}</>, tap.not_in_inventory ? 1 : 0, undefined, undefined, actions(tap)]))}
    </div>
    {E.ttl("Recent history", undefined, E.help("Closed tap entries cannot be edited or deleted: variance reads them.", "About Recent history"))}
    {state.snapshot.history.length === 0 ? E.polite("No closed kegs yet.") : <ul aria-label="Closed kegs">{state.snapshot.history.map(tap => <li key={tap.id}>{E.row(tapTitle(tap), `${closedAs(tap)} · closed ${formatDateTime(tap.closed_at, timeZone)} by ${actor(tap.closed_by_label)}`)}</li>)}</ul>}
  </>;
}
