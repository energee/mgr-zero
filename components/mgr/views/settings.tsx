// components/mgr/views/settings.tsx — Settings is a list of links: every row
// opens its own page and says what is set there. SettingsPageView frames the
// pages that hold the forms.
import type { ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { QuickBooksMark, SlackMark, SquareMark } from "@/components/mgr/brand-icons";
import { navEntry, navTitle } from "@/lib/mgr/nav";
import type { SettingsStatus, SettingsViewModel } from "@/lib/mgr/settings-view";
import { WATER_PROFILES_CAPTION } from "@/lib/mgr/water-profiles-view";

/** One row, named and linked by its nav entry. It says `status` when given, else what the page is for. */
function settingsRow(label: string, status?: SettingsStatus, icon?: Parameters<typeof E.nav>[3]) {
  const { href, about } = navEntry(label);
  return E.nav(label, status?.detail ?? about, status?.attention ? "w" : "", icon, href);
}

/** A heading over its rows. The rows sit in their own box so that app/globals.css, which draws a line between
 *  neighbouring rows, does not take two groups for one list and draw a line through the heading. */
function SettingsGroup({ title, children }: { title: string; children: ReactNode }) {
  return <section className="flex min-w-0 flex-col gap-3">{E.group(title)}<div className="flex flex-col gap-3">{children}</div></section>;
}

export function SettingsView({ model }: { model: SettingsViewModel }) {
  return (
    <div className="@container flex flex-col gap-3">
      {E.back("More", "Settings", undefined, "/more")}
      <div className="grid items-start gap-x-10 gap-y-3 @min-[48rem]:grid-cols-2">
        <SettingsGroup title="People and places">
          {settingsRow("Team", { detail: model.team, attention: false })}
          {settingsRow("Locations", { detail: model.locations, attention: false })}
          {settingsRow("Import")}
        </SettingsGroup>
        <SettingsGroup title="Brewery">
          {settingsRow("Brewery details", model.brewery)}
          {settingsRow("Production defaults")}
          {E.nav("Water profiles", WATER_PROFILES_CAPTION, "", undefined, "/catalog/water-profiles?from=settings")}
        </SettingsGroup>
        <SettingsGroup title="Sales">
          {settingsRow("Sale channels")}
          {settingsRow("Releases")}
          {settingsRow("Fulfillment and pallets", model.fulfillment)}
        </SettingsGroup>
        <SettingsGroup title="Connections">
          {settingsRow("Accounting", model.accounting, QuickBooksMark)}
          {settingsRow("Point of sale", model.pos, SquareMark)}
          {settingsRow("Chat", model.chat, SlackMark)}
        </SettingsGroup>
        <SettingsGroup title="AI">
          {settingsRow("AI and agents")}
        </SettingsGroup>
      </div>
      <p className="text-sm text-muted-foreground">{model.name} · {model.deployment} tenancy. Your own preferences are under Me.</p>
    </div>
  );
}

/** One Settings page: the way back, the title its row and browser tab use, then its forms in one column. */
export function SettingsPageView({ path, children }: { path: string; children: ReactNode }) {
  return (
    <div className="@container flex max-w-3xl flex-col gap-6">
      {E.back("Settings", navTitle(path), undefined, "/settings")}
      {children}
    </div>
  );
}
