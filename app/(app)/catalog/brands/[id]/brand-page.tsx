// app/(app)/catalog/brands/[id]/brand-page.tsx — binds BrandView to
// upsert_brand: controlled fields and Save brand, which stays on the page (a
// new brand moves to its own page, where SKUs and compliance unlock), and
// the brand's compliance sheets (compliance-forms.tsx) on their rows.
// Sells as: each switch sends sellsAsCommand (create_sku, or update_sku's
// active flag) through reconcileBooleanChange, which shows the flip at once
// and puts it back if the command fails; a row with a SKU slots SkuEditForm.
// A role without create_sku gets disabled switches and no SKU sheet.
// An active SKU also gets Release (release-form.tsx, portal releases), and each
// open or expired batch release under it Edit and Withdraw.
// The Labels row's Track labels (track-labels-button.tsx) shows only for a role
// that may run track_brand_labels.
// The brand form is always writable: page.tsx admits Admin and Sales only.
"use client";

import { useSimilarNames } from "@/components/mgr/similar-names";
import { useEffect, useState } from "react";
import { DraftNotice } from "@/components/mgr/draft-notice";
import { useCommandContext } from "@/lib/brewery-provider";
import { brandDraftKey, brandInput, readBrandDraft } from "@/lib/mgr/brand-draft";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { E } from "@/components/mgr/e";
import { BrandView } from "@/components/mgr/views/brand";
import { CatalogCategoriesControl } from "@/components/mgr/views/catalog-categories";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { sellsAsCommand, type SellsAsRow } from "@/lib/mgr/brand-sells-view";
import { toBrandViewProps, UNPRICED, type BrandSnapshot } from "@/lib/mgr/brand-view";
import { unsavedMark } from "@/lib/mgr/order-sheet";
import { reconcileBooleanChange } from "@/lib/mgr/pos-view";
import type { KegPoolOption } from "@/lib/mgr/sku-view";
import { brandAbvError } from "@/lib/mgr/brand-abv";
import { BRAND_COLUMNS, savedColumns } from "@/lib/mgr/saved-columns";
import { SkuEditForm } from "../../sku-form";
import { EditReleaseForm, ReleaseForm, WithdrawRelease } from "../../release-form";
import { skuReleaseForms, type ReleaseBatchRow, type ReleaseDefaults, type ReleaseRow } from "@/lib/mgr/release-view";
import { ApprovalForm, RegistrationForm } from "./compliance-forms";
import { ColaImage } from "../../cola-image";
import { TrackLabelsButton } from "./track-labels-button";

const RESTORED = "Restored the brand you had not saved.";
const NOT_KEPT = "This tab could not keep the brand. Save it before leaving this page.";

/** A list_brands SKU, with the facts SkuEditForm edits. */
type BrandSku = BrandSnapshot["brand"]["skus"][number] & { name: string; keg_pool_id: string | null; batch_share: number | string | null; portal_from_stock: boolean };
export type BrandRow = Omit<BrandSnapshot["brand"], "skus"> & { style_id: string | null; alias: string | null; skus: BrandSku[] };
/** The Sells as reads; a format's package_type tells SkuEditForm whether it takes a keg pool. */
export type SellsReads = Omit<NonNullable<BrandSnapshot["sells"]>, "formats"> & { formats: (NonNullable<BrandSnapshot["sells"]>["formats"][number] & { package_type: string | null })[] };

export function BrandPage({ brand, styles, categories, priceGroups, compliance, cost, sells, pools, canSell, canManageFormats, canPrice, canAssignPriceGroup, label, mayTrackLabels = false, releaseBatches = [], releaseDefaults, today }: {
  brand: BrandRow | null; styles: string[]; categories: string[]; priceGroups: BrandSnapshot["priceGroups"]; compliance: BrandSnapshot["compliance"]; cost: BrandSnapshot["cost"];
  sells?: SellsReads; pools: KegPoolOption[]; canSell: boolean; canManageFormats: boolean; canPrice: boolean; canAssignPriceGroup: boolean;
  /** get_brand_label; absent draws no Labels row. */
  label?: BrandSnapshot["label"];
  /** The member may run track_brand_labels (not whether the beer can be tracked: that is label.canTrackLabels). */
  mayTrackLabels?: boolean;
  /** list_release_batches for the brand's SKUs: the planned batches a release can draw on. */
  releaseBatches?: ReleaseBatchRow[];
  /** The brewery's release defaults, which prefill a batch release's pool and order-by date. */
  releaseDefaults?: ReleaseDefaults;
  /** The brewery's day; a stock release ships from it. */
  today: string;
}) {
  const router = useRouter();
  const { busy, error, fieldErrors, run, setError } = useCommandAction(undefined, ["name"]);
  const [validationAttempted, setValidationAttempted] = useState(false);
  const categoryAction = useCommandAction();
  const sellsAction = useCommandAction();
  // A switch's state until the refreshed SKUs arrive; new SKUs from the server replace every one.
  const [switched, setSwitched] = useState<Record<string, boolean>>({});
  const [switchedSkus, setSwitchedSkus] = useState(brand?.skus);
  if (switchedSkus !== brand?.skus) {
    setSwitchedSkus(brand?.skus);
    setSwitched({});
  }
  const context = useCommandContext();
  const key = brand ? null : brandDraftKey(context);
  const [initial] = useState(() => ({
    name: brand?.name ?? "", alias: brand?.alias ?? "", style: brand?.styles?.name ?? "", abv: brand?.abv == null ? "" : String(brand.abv),
    description: brand?.description ?? "", category: brand?.category ?? "", priceGroupId: brand?.price_group_id ?? "", hops: brand?.hops ?? "",
  }));
  const [f, setFields] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [notice, setNotice] = useState<string | null>(null);
  const [opening] = useState(() => ({ priceGroups: canAssignPriceGroup ? priceGroups : [], categories }));
  // A refresh after editing a category must not replay the draft over newer typing.
  useEffect(() => {
    function restore() {
      if (!key) return;
      try {
        const kept = readBrandDraft(sessionStorage.getItem(key), opening.priceGroups, opening.categories);
        if (kept) {
          setFields(kept);
          setNotice(RESTORED);
        }
      } catch { setNotice("The brand could not be restored. Enter it again."); }
    }
    restore();
  }, [key, opening]);
  const set = (field: keyof typeof f) => (value: string) => {
    const next = { ...f, [field]: value };
    setFields(next);
    if (!key) return;
    try {
      sessionStorage.removeItem(key);
      if (Object.values(next).some(Boolean)) sessionStorage.setItem(key, JSON.stringify(next));
      if (notice !== RESTORED) setNotice(null);
    } catch { setNotice(NOT_KEPT); }
  };
  function startOver() {
    if (!key || busy) return;
    try { sessionStorage.removeItem(key); }
    catch { setNotice("Could not discard the saved brand in this tab."); return; }
    setFields(initial);
    setNotice(null);
    setValidationAttempted(false);
    setError(null);
    similar.check("");
  }
  // The saved values the fields were filled from. `brand` moves on when a switch or a compliance save refreshes the
  // page and the fields do not, so a save compared with `brand` would still put someone else's change back.
  const [filledFrom, setFilledFrom] = useState(() => brand ? savedColumns(brand, BRAND_COLUMNS) : undefined);
  const ready = Boolean(f.name.trim()) && !brandAbvError(f.abv);
  // The view speaks in ids (UNPRICED for none); the command omits empty strings.
  const viewModel = toBrandViewProps({
    brand: { id: brand?.id ?? "", name: f.name, alias: f.alias, abv: f.abv, description: f.description, category: f.category, hops: f.hops, price_group_id: f.priceGroupId, styles: f.style ? { name: f.style } : null, skus: brand?.skus ?? [], pours: brand?.pours ?? [] },
    styles, categories, priceGroups, compliance, cost, sells, label, backHref: "/catalog", saved: brand,
  });
  const model = { ...viewModel, sells: { ...viewModel.sells, packages: viewModel.sells.packages.map((row) => ({ ...row, on: switched[row.formatId] ?? row.on })) } };
  // Sheets need a saved brand; BrandView draws no compliance section until there is one.
  const subject = brand ? { id: brand.id, name: brand.name } : null;
  const actions = subject
    && Object.fromEntries([
      ...(compliance?.approvals ?? []).map((approval) => [approval.id, <ApprovalForm key={`${approval.id}-${approval.ttb_id}-${approval.approved_on}`} brand={subject} approval={approval} approvals={compliance?.approvals} />] as const),
      ...(compliance?.registrations ?? []).map((registration) => [registration.id, <RegistrationForm key={`${registration.id}-${registration.registration_no}-${registration.expires_on}`} brand={subject} registration={registration} />] as const),
    ]);
  const addCompliance = subject && <div className="flex gap-2 py-2"><ApprovalForm brand={subject} approvals={compliance?.approvals} /><RegistrationForm brand={subject} registrations={compliance?.registrations} /></div>;
  function onSellsAs(row: SellsAsRow, on: boolean) {
    const save = (next: boolean) => {
      const { name, input } = sellsAsCommand(row, next, brand!.id);
      return sellsAction.run(name, input, undefined, { target: row.skuId });
    };
    void reconcileBooleanChange(row.on, on, save, (value) => setSwitched((s) => ({ ...s, [row.formatId]: value })));
  }
  // BrandView draws Sells as only for a saved brand, so a row's SKU is in brand.skus.
  function skuSheet(row: SellsAsRow) {
    if (!canSell) return null;
    const sku = brand!.skus.find((s) => s.id === row.skuId)!;
    const format = sells?.formats.find((f) => f.id === row.formatId);
    const releases = sells?.releases ?? [];
    return <>
      <SkuEditForm sku={sku} formatName={row.name} packageType={format?.package_type} pools={pools} />
      {row.on ? <ReleaseForm title={`Release for ordering · ${sku.name}`} triggerLabel="Release" forms={skuReleaseForms(sku, releaseBatches, today, releases, releaseDefaults)} /> : null}
    </>;
  }
  function releaseActions(key: string) {
    const release = sells?.releases?.find((r: ReleaseRow) => r.id === key);
    return release && canSell ? <><EditReleaseForm release={release} today={today} /><WithdrawRelease release={release} /></> : null;
  }
  const controls = {
    name: set("name"), alias: set("alias"), style: set("style"), abv: set("abv"), category: set("category"), description: set("description"), hops: set("hops"),
    priceGroup: canAssignPriceGroup ? (id: string) => set("priceGroupId")(id === UNPRICED ? "" : id) : undefined,
  };
  const similar = useSimilarNames("brand", brand ?? undefined);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setValidationAttempted(true);
    if (busy || !ready) return;
    const input = brandInput(f);
    // Only an authorized edit can clear an assignment. New drafts omit an empty group.
    const priceGroupId = canAssignPriceGroup ? input.priceGroupId ?? (brand ? null : undefined) : undefined;
    await run("upsert_brand", { id: brand?.id, ...input, priceGroupId, expected: filledFrom }, (row) => {
      toast.success("Brand saved");
      setSaved(f);
      // upsert_brand returns the brands row: a new brand moves to its own page.
      if (key) {
        try { sessionStorage.removeItem(key); }
        catch { toast.error("The brand was saved, but this tab could not clear its draft."); }
        router.replace(`/catalog/brands/${(row as BrandRow).id}`);
      } else setFilledFrom(savedColumns(row as BrandRow, BRAND_COLUMNS));
    }, { refresh: Boolean(brand), target: brand?.id }); // An edit re-reads in place; a new brand replaces the form.
  }
  return (
    // data-unsaved: the brand sheet asks before it closes over a change (order-sheet-link.tsx).
    <form noValidate onSubmit={submit} data-unsaved={unsavedMark(f, saved, busy)} className="flex flex-col gap-4">
      {notice && <DraftNotice onStartOver={notice === RESTORED ? startOver : undefined}>{notice}</DraftNotice>}
      <BrandView
        model={model}
        controls={controls}
        canAssignPriceGroup={canAssignPriceGroup}
        validationAttempted={validationAttempted}
        nameError={fieldErrors.name}
        nameBlur={() => similar.check(f.name)}
        nameNote={similar.note}
        categoryAction={<CatalogCategoriesControl categories={categories} busy={categoryAction.busy} error={categoryAction.error}
          onSave={(name, previousName) => categoryAction.run("save_catalog_category", { name, previousName }, () => {
            // Only a rename follows into the form; Add never changes the brand's selection (#1495).
            if (previousName && f.category === previousName) set("category")(name);
            // The rename is saved on every brand, this one included, so it is not an unsaved change.
            setSaved(current => current.category === previousName ? { ...current, category: name } : current);
            setFilledFrom(from => from && from.category === previousName ? { ...from, category: name } : from);
          }, { target: previousName })}
          onDelete={name => categoryAction.run("delete_catalog_category", { name }, () => {
            if (f.category === name) set("category")("");
          }, { target: name })}
        />}
        linkRows={canPrice}
        formatAction={canManageFormats ? E.btn("Manage formats", "g", "/catalog#formats") : null}
        labelAction={brand && mayTrackLabels ? <TrackLabelsButton brandId={brand.id} /> : null}
        pricingHref="/pricing"
        messages={<CommandFormMessage error={error} />}
        busy={busy}
        actions={actions ?? undefined}
        images={Object.fromEntries(model.compliance.flatMap(row => row.image ? [[row.key, <ColaImage key={`${row.key}:${row.image.url}`} ttbId={row.image.ttbId} url={row.image.url} label={`${model.name} · COLA ${row.image.ttbId}`} />]] : []))}
        addCompliance={addCompliance}
        onSellsAs={onSellsAs}
        sellsDetails={skuSheet}
        releaseActions={releaseActions}
        sellsDisabled={!canSell || sellsAction.busy}
        sellsMessages={<CommandFormMessage error={sellsAction.error} />}
      />
    </form>
  );
}
