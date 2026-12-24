// Settings starts with task links. In-page anchors keep independently saved
// forms mounted and return focus to the directory without discarding edits.
import type { ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { QuickBooksMark, SlackMark, SquareMark } from "@/components/mgr/brand-icons";
import { navAbout } from "@/lib/mgr/nav";
import { labelVendorOptions, type SettingsViewModel } from "@/lib/mgr/settings-view";
import { WATER_PROFILES_CAPTION } from "@/lib/mgr/water-profiles-view";
import { AgentsSettingsView } from "@/components/mgr/views/agents-settings";
import { AiModelSettingsView } from "@/components/mgr/views/ai-model-settings";
import { SuggestionSettingsView } from "@/components/mgr/views/suggestion-settings";
import { BrewerySettingsFormView } from "@/components/mgr/views/brewery-settings-form";
import { ReleaseSettingsFormView } from "@/components/mgr/views/release-settings-form";
import { PalletRulesFormView } from "@/components/mgr/views/pallet-rules-form";
import { PortalFulfillmentView } from "@/components/mgr/views/portal-fulfillment";
import { FieldSeparator } from "@/components/ui/field";
import { ReportingBasisView } from "@/components/mgr/views/reporting-basis";
import { GravityUnitControls } from "@/components/mgr/views/units";

export function SettingsView({
  model,
  breweryForm,
  releaseForm,
  palletForm,
  quantitiesForm,
  unitsForm,
  fulfillmentForm,
  aiModelForm,
  agentsForm,
  suggestionsForm,
  reportingBasisForm,
  hrefs = {},
}: {
  model: SettingsViewModel;
  breweryForm?: ReactNode;
  /** Live: ReleaseSettingsForm. */
  releaseForm?: ReactNode;
  /** Live: PalletRulesForm. */
  palletForm?: ReactNode;
  /** Live: FractionalQuantitiesForm. */
  quantitiesForm?: ReactNode;
  /** Live: GravityUnitForm part="brewery". */
  unitsForm?: ReactNode;
  fulfillmentForm?: ReactNode;
  aiModelForm?: ReactNode;
  agentsForm?: ReactNode;
  suggestionsForm?: ReactNode;
  reportingBasisForm?: ReactNode;
  hrefs?: Partial<Record<"locations" | "team" | "accounting" | "pos" | "chat" | "import" | "water" | "channels", string>>;
}) {
  return (
    <div className="@container flex flex-col gap-3">
      {E.back("More", "Settings", undefined, model.backHref)}
      <p className="text-sm text-muted-foreground">{model.name}</p>
      <nav aria-label="Settings directory" className="flex flex-col gap-2 border-b pb-6">
        <section aria-labelledby="settings-people" className="flex min-w-0 flex-col gap-2">
          <h2 id="settings-people" className="mt-3 text-base font-semibold">People and setup</h2>
          {E.nav("Team", model.team, "", undefined, hrefs.team)}
          {E.nav("Locations", model.locations, "", undefined, hrefs.locations)}
          {E.nav("Import CSV", navAbout("Import"), "", undefined, hrefs.import)}
        </section>
        <h2 className="mt-3 text-base font-semibold">Brewery</h2>
        <a id="settings-directory-details" className="block scroll-mt-4" href="#settings-details">
          {E.nav("Details and production", "Timezone, gravity, reporting basis and water profiles")}
        </a>
        <a id="settings-directory-sales" className="block scroll-mt-4" href="#settings-sales">
          {E.nav("Sales and fulfillment", "Channels, order quantities, releases, pallets and wholesale fulfillment")}
        </a>
        <a id="settings-directory-connections" className="block scroll-mt-4" href="#settings-connections">
          {E.nav("Connections", "Accounting, Square and Slack")}
        </a>
        <a id="settings-directory-ai" className="block scroll-mt-4" href="#settings-ai">
          {E.nav("AI and agents", "Ask MGR, agent access and material suggestions")}
        </a>
        <a id="settings-directory-tenancy" className="block scroll-mt-4" href="#settings-tenancy">
          {E.nav("Tenancy", model.deployment)}
        </a>
        <p className="text-sm text-muted-foreground">Personal preferences are under Me. Each form below saves separately.</p>
      </nav>
      <section aria-labelledby="settings-connections" className="flex min-w-0 flex-col gap-2 border-b pb-6">
        <h2 id="settings-connections" tabIndex={-1} className="mt-3 scroll-mt-4 text-base font-semibold">Connections</h2>
        {E.nav("Accounting", "QuickBooks connection, mappings and payment defaults", "", QuickBooksMark, hrefs.accounting)}
        {E.nav("Point of sale", "Square connection, location mappings, sync and menu", "", SquareMark, hrefs.pos)}
        {E.nav("Chat", navAbout("Chat"), "", SlackMark, hrefs.chat)}
        <a className="text-sm underline underline-offset-2" href="#settings-directory-connections">Back to settings directory</a>
      </section>
      <div className="grid gap-6 @min-[48rem]:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] @min-[48rem]:items-start @min-[48rem]:gap-10">
        <div className="@container flex min-w-0 flex-col gap-6">
          <section aria-labelledby="settings-details" className="flex min-w-0 flex-col gap-2">
            <h2 id="settings-details" tabIndex={-1} className="mt-3 scroll-mt-4 text-base font-semibold">Details and production</h2>
            {/* The shared inventory has no vendors, so its label fields start at None. */}
            {breweryForm ?? <BrewerySettingsFormView basisLocked={model.hasFiledReports} labelVendors={labelVendorOptions([], null)} initial={{ name: model.name, timezone: model.timezone, ttb: model.ttb, phone: model.phone, hours: model.overdueHours, daysToPackage: model.daysToPackage, booksOpenedOn: model.booksOpenedOn, labelVendorId: "", labelPrice: "", breakQty: "", breakPrice: "" }} />}
            {unitsForm ?? (model.units && <GravityUnitControls model={model.units} part="brewery" />)}
            {model.hasFiledReports ? reportingBasisForm ?? <ReportingBasisView basis={model.booksOpenedOn || null} history={model.basisCorrections ?? []} timeZone={model.timezone} /> : null}
            {E.nav("Water profiles", WATER_PROFILES_CAPTION, "", undefined, hrefs.water)}
            <a className="text-sm underline underline-offset-2" href="#settings-directory-details">Back to settings directory</a>
          </section>
          <FieldSeparator />
          <section aria-labelledby="settings-sales" className="flex min-w-0 flex-col gap-2">
            <h2 id="settings-sales" tabIndex={-1} className="mt-3 scroll-mt-4 text-base font-semibold">Sales and fulfillment</h2>
            {E.nav("Sale channels", navAbout("Sale channels"), "", undefined, hrefs.channels)}
            {quantitiesForm}
            {releaseForm ?? (model.releases && <ReleaseSettingsFormView initial={model.releases} shares={model.releaseShares} />)}
            {palletForm ?? (model.pallets && <PalletRulesFormView initial={model.pallets.values} sizes={model.pallets.sizes} />)}
            {fulfillmentForm ?? <PortalFulfillmentView locations={model.warehouseOptions} currentId={model.warehouseId} />}
            <a className="text-sm underline underline-offset-2" href="#settings-directory-sales">Back to settings directory</a>
          </section>
        </div>
        <section aria-labelledby="settings-ai" className="flex min-w-0 flex-col gap-6">
          <h2 id="settings-ai" tabIndex={-1} className="mt-3 scroll-mt-4 text-base font-semibold">AI and agents</h2>
          {aiModelForm ?? <AiModelSettingsView value={model.aiModel} models={model.aiModels} />}
          <FieldSeparator />
          {agentsForm ?? <AgentsSettingsView enabled={model.agentsEnabled} />}
          <FieldSeparator />
          {suggestionsForm ?? <SuggestionSettingsView status={model.suggestions} />}
          <a className="text-sm underline underline-offset-2" href="#settings-directory-ai">Back to settings directory</a>
        </section>
      </div>
      <section aria-labelledby="settings-tenancy" className="mt-2 flex flex-col gap-2 border-t pt-6">
        <h2 id="settings-tenancy" tabIndex={-1} className="scroll-mt-4 text-base font-semibold">Tenancy</h2>
        <p className="text-sm">{model.deployment}</p>
        <a className="text-sm underline underline-offset-2" href="#settings-directory-tenancy">Back to settings directory</a>
      </section>
    </div>
  );
}
