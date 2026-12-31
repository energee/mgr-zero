"use client";

import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { SquareMark } from "@/components/mgr/brand-icons";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { SettingsSaveStatus } from "@/components/mgr/settings-save-status";
import { E } from "@/components/mgr/e";
import { ConfirmDeleteControl } from "./confirm-delete";
import { Button } from "@/components/ui/button";
import type { DisconnectStatus } from "@/lib/mgr/integration-disconnect";
import { integrationUnavailableReason } from "@/lib/mgr/integration-availability";
import { hasAnyRole } from "@/lib/mgr/roles";
import { money } from "@/lib/mgr/money";
import { posLocationsWorkflow, posMenuItemAvailability, posSaleWorkflow } from "@/lib/mgr/connections-workflow";
import { reconcileBooleanChange, type PosLocationRow, type PosMenuModel, type PosSaleRow, type PosVariationRow } from "@/lib/mgr/pos-view";

const SelectField = ({ id, label, value, options, onChange, disabled }: {
  id: string; label: string; value: string; options: { value: string; label: string }[]; onChange: (value: string) => void; disabled?: boolean;
}) => E.pick(label, value, [{ value: "", label: "Select " + (label.toLowerCase()), disabled: true }, ...(options.map(option => ({ value: option.value, label: option.label })))], { onChange: (nextValue: string) => onChange(nextValue), id, disabled });

/** Point of sale's one Sync Square button and its feedback slot (#1509); SquareSyncControls runs the catalog and sales syncs behind it. */
export function PosSyncActions({ busy = false, label = "Sync Square", feedback, onSync }: {
  busy?: boolean; label?: string; feedback?: ReactNode; onSync?: () => void;
}) {
  return <div className="flex flex-col gap-2">
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="outline" disabled={busy} onClick={onSync}>{busy ? "Syncing…" : label}</Button>
    </div>
    {feedback}
  </div>;
}

/** Disconnect uses a confirmation dialog (#1509). Show the intro only until Square is connected (#1518). */
export function PointOfSaleView({ model, sales = [], coverage = [], syncAction, connection, disconnect, paths }: {
  model: { connected: boolean; configured?: boolean; canDisconnect?: boolean; merchant: string; state: string; locations?: string; lastSync?: string; error?: string | null; oauthFailed?: boolean; recovery?: string };
  sales?: PosSaleRow[]; coverage?: string[];
  syncAction?: ReactNode; connection?: ReactNode; disconnect?: ReactNode; paths?: { back?: string; locations?: string; menu?: string; accounting?: string };
}) {
  const disconnectAction = disconnect ?? E.act("Disconnect", "destructive");
  return <>
    {E.back("Settings", "Point of sale", undefined, paths?.back)}
    {!model.connected && E.polite("Publish the taproom menu to Square, and read its sales back.")}
    {model.connected
      ? E.row(`Square · ${model.merchant}`, model.state, disconnectAction, "ok", SquareMark)
      : E.row("Square", model.state, model.canDisconnect ? disconnectAction : "", "w", SquareMark)}
    {model.oauthFailed && E.note("Square authorization did not finish. The existing connection was not replaced.", "alert")}
    {(!model.connected || model.oauthFailed) && (connection ?? <ConnectSquareView configured={model.configured} reconnect={model.connected} />)}
    {model.error && E.note(`Last connection error: ${model.error}`, "alert")}
    {model.recovery && E.note(model.recovery, "alert")}
    {model.connected && <>
      {E.nav("Square locations", model.locations, "", undefined, paths?.locations)}
      {E.fld("Last complete sales sync", model.lastSync)}
      {E.nav("Menu", "One catalog · per-location stock and price", "", undefined, paths?.menu)}
      {syncAction}
      {E.ttl("Sales coverage")}
      {coverage.length ? coverage.map((line, index) => <div key={`${line}-${index}`}>{E.row(line, "Completed observation window", E.status("Complete", "ok"), "ok")}</div>) : E.note("No complete Square sales coverage yet.")}
      {E.ttl("Recent Square facts")}
      {sales.length ? sales.map(sale => <div key={sale.id}>{sale.href || sale.openable ? E.nav(sale.label, sale.detail, sale.status === "mapped" ? "ok" : "w", undefined, sale.href) : E.row(sale.label, sale.detail, sale.amount, sale.status === "mapped" ? "ok" : "w")}</div>) : E.blank("No Square sale facts yet")}
    </>}
    {E.ttl("Separate accounting feed")}
    {E.note("Square may already post taproom sales to QuickBooks. MGR sends only wholesale invoices; check with your accountant that the two stay separate.")}
    {E.btn("Open Accounting", "g", paths?.accounting)}
  </>;
}

/** Point of sale's Connect Square control, drawn on the page itself (#1509). */
export function ConnectSquareView({ configured = true, reconnect = false, blockedReason, busy = false, error, onConnect }: {
  configured?: boolean; reconnect?: boolean; blockedReason?: string; busy?: boolean; error?: string | null; onConnect?: () => void;
}) {
  return <div className="flex flex-col gap-2">
    {E.polite("Connecting does not publish a menu, import old sales or change inventory.")}
    {E.pin(E.submit(reconnect ? "Reconnect Square" : "Connect Square", { type: "button", submitting: busy, busy: "Opening Square…", reason: blockedReason ?? (!configured ? integrationUnavailableReason.square : null), onClick: onConnect }))}
    <CommandFormMessage error={error ?? null} />
  </div>;
}

/** A mapping row's pick, saved at once; a failed save puts the pick back (#1509). */
function useSavedPick<Row>(row: Row, saved: string, onSave?: (row: Row, value: string) => Promise<boolean>, busy = false) {
  const [value, setValue] = useState(saved);
  const inFlight = useRef(false);
  const pick = (next: string) => {
    if (busy || inFlight.current || next === value) return;
    setValue(next);
    if (onSave) {
      inFlight.current = true;
      void onSave(row, next).then(ok => { if (!ok) setValue(value); }).finally(() => { inFlight.current = false; });
    }
  };
  return [value, pick] as const;
}

function LocationMappingRow({ row, locations, onSave, onRetire, busy, error }: {
  row: PosLocationRow; locations: { id: string; name: string }[];
  onSave?: (row: PosLocationRow, locationId: string) => Promise<boolean>;
  onRetire?: (row: PosLocationRow) => Promise<boolean>;
  busy?: boolean; error?: string | null;
}) {
  const [locationId, pick] = useSavedPick(row, row.mgrLocationId, onSave, busy);
  return <div className="flex flex-col gap-3 rounded-lg border p-3">
    {E.group(row.name)}
    <SelectField id={`pos-location-${row.externalLocationId}`} label="MGR location" value={locationId}
      options={locations.map(location => ({ value: location.id, label: location.name }))} onChange={pick} disabled={busy} />
    {row.mgrLocationId && <div><ConfirmDeleteControl title={`Retire mapping for ${row.name}`} triggerLabel="Retire mapping" size="sm" busy={busy} error={error} busyLabel="Retiring…"
      onDelete={onRetire && (() => onRetire(row))}
      name={<>Retire the mapping for <strong>{row.name}</strong>? This deletes its menu, price overrides and public menu address.</>}
      warning="The address cannot be brought back. Past sales stay at their saved location. To replace the mapping, pick an MGR location again and set up a new menu." /></div>}
  </div>;
}

export function SquareLocationsView({ rows, locations, busy, error, onSave, onRetire, posHref }: {
  rows: PosLocationRow[]; locations: { id: string; name: string }[]; busy?: boolean; error?: string | null;
  /** Point of sale, where Square is connected and synced; the empty state links there. */
  posHref?: string;
  /** Resolves false when the save failed. */
  onSave?: (row: PosLocationRow, locationId: string) => Promise<boolean>;
  onRetire?: (row: PosLocationRow) => Promise<boolean>;
}) {
  return <>
    {E.polite("Map each Square location to one MGR location. Retire a wrong mapping before replacing it.")}
    {rows.length ? rows.map(row => <LocationMappingRow key={`${row.externalLocationId}:${row.mgrLocationId}`} row={row} locations={locations} onSave={onSave} onRetire={onRetire} busy={busy} error={error} />) : E.blank(posLocationsWorkflow(rows).recovery!, undefined, E.btn("Point of sale", "p", posHref))}
    <SettingsSaveStatus busy={busy} />
    <CommandFormMessage error={error ?? null} />
  </>;
}

/** The disconnect dialog's body; `status` (lib/mgr/integration-disconnect.ts) decides whether the action is offered. */
export function DisconnectSquareView({ status = "available", busy = false, error, onDisconnect }: {
  status?: DisconnectStatus; busy?: boolean; error?: string | null; onDisconnect?: () => void;
}) {
  return <>
    {E.note("Stops: menu publishing, availability updates, and sales sync.")}
    {E.info("Stays: stock, location mappings and sales history.")}
    {status === "available" && <Button variant="destructive" disabled={busy} onClick={onDisconnect}>{busy ? "Disconnecting…" : "Disconnect Square"}</Button>}
    {status === "unresolved" && <>
      {E.note("Square did not confirm that it removed MGR's access. Retry, remove MGR in your Square account, or reconnect.", "alert")}
      <Button variant="destructive" disabled={busy} onClick={onDisconnect}>{busy ? "Retrying…" : "Retry revocation"}</Button>
    </>}
    {status === "pending" && E.note("A disconnect started, but Square's answer was not recorded. MGR can no longer use the connection.", "alert")}
    {status === "disconnected" && E.info("Square is already disconnected.")}
    <CommandFormMessage error={error ?? null} />
  </>;
}

function VariationMappingRow({ row, targets, busy, saving, onSave }: {
  row: PosVariationRow; targets: { value: string; label: string }[]; busy?: boolean; saving?: boolean;
  onSave?: (row: PosVariationRow, target: string) => Promise<boolean>;
}) {
  const [target, pick] = useSavedPick(row, row.target, onSave, busy);
  return <div className="flex flex-col gap-3 rounded-lg border p-3">
    {E.group(row.label)}
    <SelectField id={`pos-variation-${row.externalVariationId}`} label="Mapping" value={target}
      options={[...targets, { value: "ignore", label: "Ignore this variation" }]} onChange={pick} disabled={busy} />
    {saving && <p role="status" className="text-sm text-muted-foreground">Saving…</p>}
  </div>;
}

export function PosSaleDetailView({ title, sale, revisions, backHref, backLabel = "Point of sale" }: {
  title: string; sale: PosSaleRow & { location: string; soldAt: string; quantity: string; expected: string; source: string };
  revisions: { id: string; label: string; detail: string; current: boolean }[]; backHref?: string; backLabel?: string;
}) {
  const workflow = posSaleWorkflow({ mappingStatus: sale.status });
  return <>
    {E.back(backLabel, title, undefined, backHref)}
    {E.row(`${sale.location} · ${sale.soldAt}`, sale.detail, sale.amount, sale.status === "mapped" ? "ok" : "w", SquareMark)}
    {E.fld("Item", sale.label)}
    {E.fld("Source identity", sale.source)}
    {E.fld("Quantity", sale.quantity)}
    {E.fld("Expected consumption", sale.expected, E.help("What this sale or return should have used.", "About Expected consumption"))}
    {E.polite("This sale or return moved no inventory.")}
    {workflow.recovery && E.note(workflow.recovery)}
    {E.ttl("Source revisions")}
    {revisions.map(revision => <div key={revision.id}>{E.row(revision.label, revision.detail, revision.current ? E.status("Current", "ok") : E.status("History"), revision.current ? "ok" : "")}</div>)}
  </>;
}

export function PosMenuView({ roles, model, bins = [], channels = [], targets = [], busy, savingKey, error, notice, onConfigure, onPublish, onMap, backHref }: {
  roles: readonly string[];
  model: PosMenuModel; bins?: { id: string; name: string }[]; channels?: { id: string; name: string }[];
  /** Map choices for "Also in Square": `sku:<id>`, `format:<id>`; the row adds `ignore`. */
  targets?: { value: string; label: string }[];
  busy?: boolean; error?: string | null; notice?: ReactNode; backHref?: string;
  /** `externalItemId:externalVariationId` of the Square row whose mapping is saving. */
  savingKey?: string;
  onConfigure?: (binId: string, channelId: string) => void; onPublish?: () => void;
  /** Resolves false when the save failed. */
  onMap?: (row: PosVariationRow, target: string) => Promise<boolean>;
}) {
  const operational = hasAnyRole(roles, ["admin", "warehouse"]);
  const canChooseChannel = hasAnyRole(roles, ["admin"]) || (operational && hasAnyRole(roles, ["pricing_manager"]));
  const [binId, setBinId] = useState(model.binId ?? ""), [channelId, setChannelId] = useState(model.channelId ?? "");
  const configure = (event: FormEvent) => { event.preventDefault(); onConfigure?.(binId, channelId); };
  // With no mapped location there is nothing to configure or list: show the
  // model's setup step instead (#997). Its link, if any, comes from the caller.
  const mapped = Boolean(model.selectedLocationId);
  const packaged = model.packaged ?? [];
  const unpublishedPackages = packaged.filter(row => !row.publishes);
  const packageRow = (row: (typeof packaged)[number]) => <div key={row.key}>{E.row(row.label, row.detail, "", row.publishes ? "ok" : "w")}</div>;
  const mappingRow = (row: PosVariationRow) => {
    const key = `${row.externalItemId}:${row.externalVariationId}`;
    return <VariationMappingRow key={`${key}:${row.target}`} row={row} targets={targets} busy={busy} saving={busy && savingKey === key} onSave={onMap} />;
  };
  return <>
    {E.back("More", model.title ?? "Menu", undefined, backHref)}
    {model.setup && E.blank(model.setup, undefined, model.setup.action && E.btn(model.setup.action.label, "p", model.setup.action.href))}
    {mapped && <div role="tablist" aria-label="Square location" className="flex flex-wrap gap-2">{model.locations.map(location => <Button role="tab" aria-selected={location.id === model.selectedLocationId} key={location.id} variant={location.id === model.selectedLocationId ? "default" : "outline"} size="sm" asChild={Boolean(location.href)}>{location.href ? <a href={location.href}>{location.label}</a> : location.label}</Button>)}</div>}
    {model.message && E.note(model.message)}
    {model.selectedLocationId && (canChooseChannel || (operational && model.channelId)) && <form className="flex flex-col gap-3 rounded-lg border p-3" onSubmit={configure}>
      {E.ttl(`Configure ${model.locationName}`)}
      <SelectField id="pos-menu-bin" label="MGR bin" value={binId} options={bins.map(bin => ({ value: bin.id, label: bin.name }))} onChange={setBinId} disabled={busy} />
      {canChooseChannel
        ? <SelectField id="pos-menu-channel" label="Sales channel" value={channelId} options={channels.map(channel => ({ value: channel.id, label: channel.name }))} onChange={setChannelId} disabled={busy} />
        : E.fld("Sales channel", model.channelName)}
      {E.pin(<Button disabled={busy || !binId || !channelId}>{busy ? "Saving settings…" : model.binName ? "Save menu settings" : "Configure menu"}</Button>)}
    </form>}
    {model.binName && <>{E.fld("Availability source", `${model.locationName} · ${model.binName}`)}{E.fld("Price source", model.channelName ?? "Not configured")}</>}
    {model.items.map(item => <div key={`${item.brandId}:${item.formatId}`}>{item.href ? E.nav(item.label, `${item.retail} · ${item.source} · ${item.destinations}`, "ok", undefined, item.href) : E.row(item.label, `${item.retail} · ${item.source} · ${item.destinations}`, "", "ok")}</div>)}
    {/* Off-register rows can number in the hundreds; the count keeps current items first (#1516). */}
    {model.excluded.length > 0 && <details className="rounded border p-3">
      <summary className="cursor-pointer text-sm font-medium">{model.excluded.length} need attention</summary>
      <div className="mt-3">{model.excluded.map(item => <div key={`${item.brandId}:${item.formatId}`}>{item.href ? E.nav(item.label, item.reason ?? "Unavailable", "w", undefined, item.href) : E.row(item.label, item.reason ?? "Unavailable", E.status("Off register", "w"), "w")}</div>)}</div>
    </details>}
    {packaged.length > 0 && <>
      {E.ttl("Packages")}
      {packaged.filter(row => row.publishes).map(packageRow)}
      {/* Every active case SKU is here, stocked or not, so these collapse as the pours do. */}
      {unpublishedPackages.length > 0 && <details className="rounded border p-3">
        <summary className="cursor-pointer text-sm font-medium">{unpublishedPackages.length} without a price or stock</summary>
        <div className="mt-3">{unpublishedPackages.map(packageRow)}</div>
      </details>}
    </>}
    {operational && model.binName && E.pin(<Button disabled={busy || model.items.length + model.excluded.length + packaged.length === 0} onClick={onPublish}>{busy ? "Publishing…" : "Publish changes"}</Button>)}
    {operational && notice}
    <CommandFormMessage error={error ?? null} />
    {operational && model.externalItems.length > 0 && <>
      {E.ttl("Also in Square", undefined, E.help("Sold in Square, but not from MGR’s menu. Map each to a SKU or pour so its sales count toward variance, or ignore it.", "About Also in Square"))}
      {model.externalItems.filter(row => row.disposition === "queued").map(row => mappingRow(row))}
      {model.externalItems.some(row => row.disposition !== "queued") && E.ttl("Mapped or ignored")}
      {model.externalItems.filter(row => row.disposition !== "queued").map(row => mappingRow(row))}
    </>}
  </>;
}

/** Price managers save overrides; members with operational access can also publish them to Square. */
export function PosItemView({ roles, item, price, busy, blockedReason, error, notice, onSave, onWebsite }: {
  roles: readonly string[];
  item: { brand: string; format: string; sources: string; serving: string; price: string; priceCents: number | null; override: string; websitePublished: boolean; available: boolean };
  price?: string; busy?: boolean; blockedReason?: string; error?: string | null; notice?: ReactNode;
  onSave?: (value: string) => void; onWebsite?: (published: boolean) => Promise<boolean>;
}) {
  const [value, setValue] = useState(price ?? item.override), [website, setWebsite] = useState(item.websitePublished);
  const canEditPrice = hasAnyRole(roles, ["admin", "pricing_manager"]);
  const operational = hasAnyRole(roles, ["admin", "warehouse"]);
  const availability = posMenuItemAvailability(item);
  const websiteBlocked = !website && Boolean(availability.blockedBy);
  return <>
    {E.fld("Brand", item.brand)}{E.fld("Format", item.format)}{E.fld("Pours from", item.sources || "No stocked keg in this menu bin")}
    {E.fld("Serving", item.serving)}{E.fld("Format price", item.price)}{E.fld("Availability", item.available ? "In the selected bin" : "Off register · no selected-bin stock")}
    {canEditPrice && <form className="flex flex-col gap-3" onSubmit={event => { event.preventDefault(); if (!busy && !blockedReason) onSave?.(value); }}>
      {E.edit("Price override", value, "number", undefined, { onChange: (nextValue: string) => setValue(nextValue), id: "pos-price-override", min: "0", step: "0.01", placeholder: "Follow format price", disabled: busy || Boolean(blockedReason), help: "Blank follows the format price." })}
      <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" disabled={busy || Boolean(blockedReason)} onClick={() => setValue("")}>Reset to format price</Button><Button disabled={busy || Boolean(blockedReason)}>{busy ? "Saving…" : operational ? "Save and publish" : "Save override"}</Button></div>
    </form>}
    {!canEditPrice && E.fld("Menu price", item.priceCents == null ? "No price" : money(item.priceCents))}
    {canEditPrice && !operational && E.info("Saving changes the menu price. An Admin or Warehouse member publishes it to Square.")}
    {blockedReason && E.note(blockedReason)}
    {operational && E.row("Publish on website", "Shows this row on the public taproom feed.", E.sw(website, "Publish on website",
      next => { if (onWebsite) void reconcileBooleanChange(website, next, onWebsite, setWebsite); }, !onWebsite || busy || Boolean(blockedReason) || websiteBlocked))}
    {operational && websiteBlocked && availability.recovery && E.note(availability.recovery)}
    {notice}<CommandFormMessage error={error ?? null} />
  </>;
}
