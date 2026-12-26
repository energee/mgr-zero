import { Fragment, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { CommandFormFooter } from "@/components/mgr/command-form";
import type { ColaReviewBrand } from "@/lib/mgr/cola-review";
import type { ColaDetails, ColaRecord } from "@/lib/ttb/colas";
import { colaUrl } from "@/lib/mgr/brand-approval-view";
import { ColaLabelChoices } from "@/components/mgr/views/cola-label-choices";

import { plural } from "@/lib/mgr/plural";
export type ColaReviewProps = {
  brands: ColaReviewBrand[];
  /** One Catalog row's Find COLA: the brand is already chosen, so there is no selection step and nothing to skip to. */
  single?: boolean;
  selected: string[];
  /** Brands with no COLA on file; the review starts with these selected. */
  missing: string[];
  queue?: ColaReviewBrand[];
  index: number;
  saved: number;
  candidates: ColaRecord[];
  ttbId: string;
  details?: ColaDetails;
  imageUrl: string;
  showAll: boolean;
  busy?: boolean;
  messages?: ReactNode;
  images?: Record<string, ReactNode>;
  controls?: {
    toggleBrand: (id: string, checked: boolean) => void;
    selectAll: (checked: boolean) => void;
    selectMissing: (checked: boolean) => void;
    start: () => void;
    chooseCola: (id: string) => void;
    showAll: (checked: boolean) => void;
    chooseImage: (url: string) => void;
    save: () => void;
    skip: () => void;
    close: () => void;
  };
};

/** Catalog brand selection and per-brand review. */
export function ColaReviewView({ brands, single = false, selected, missing, queue, index, saved, candidates, ttbId, details, imageUrl, showAll, busy, messages, images, controls }: ColaReviewProps) {
  const brand = queue?.[index];
  return <div className="flex flex-col gap-4">
    {!queue && single ? <>
      {E.polite(`Searching TTB for ${brands[0]?.name}. Nothing is saved until you confirm.`)}
      {messages}
      {!busy && <CommandFormFooter>{E.btn("Search again", "p", undefined, controls?.start)}</CommandFormFooter>}
    </> : !queue ? <>
      {E.polite("Pick the brands to look up on TTB. Nothing is saved until you confirm each one.")}
      {E.row("Select all shown brands", `${selected.length} selected`, E.sw(selected.length === brands.length && brands.length > 0, "Select all shown brands", controls?.selectAll, busy))}
      {missing.length > 0 && E.row("Select brands with no COLA on file", plural(missing.length, "brand"), E.sw(selected.length === missing.length && missing.every(id => selected.includes(id)), "Select brands with no COLA on file", controls?.selectMissing, busy))}
      {brands.map(brand => <Fragment key={brand.id}>
        {E.row(brand.name, [brand.alias, `${plural(brand.colas.length, "COLA")} on file`, brand.colas.some(cola => cola.image_url) ? "image saved" : "no image saved"].filter(Boolean).join(" · "), E.sw(selected.includes(brand.id), brand.name, checked => controls?.toggleBrand(brand.id, checked), busy))}
      </Fragment>)}
      {messages}
      <CommandFormFooter>{E.btn(busy ? "Searching TTB…" : `Review ${plural(selected.length, "brand")}`, busy || !selected.length ? "p disabled" : "p", undefined, controls?.start)}</CommandFormFooter>
    </> : !brand ? <>
      {E.info(single ? "COLA saved." : `Review complete: ${saved} saved, ${queue.length - saved} skipped.`)}
      <CommandFormFooter>{E.btn("Done", "p", undefined, controls?.close)}</CommandFormFooter>
    </> : <>
      {!single && <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-base font-semibold">{brand.name}</h3>
        <span className="text-xs text-muted-foreground">{index + 1} of {queue.length} · {saved} saved</span>
      </div>}
      {brand.colas.some(cola => cola.image_url) && E.info("This brand already has a label image. Saving the same COLA updates it; a different one adds another approval.")}
      {E.row("Show all COLAs under this permit", "", E.sw(showAll, "Show all COLAs under this permit", controls?.showAll, busy))}
      {candidates.length ? E.searchPick("COLA", ttbId, candidates.map(record => ({ value: record.ttbId, label: `${record.fancifulName || record.brandName} · ${record.ttbId} · ${record.completedOn}` })), { placeholder: "Choose a COLA", onChange: controls?.chooseCola, disabled: busy })
        : E.polite("No matching COLAs. Show all to choose a differently named label.")}
      {ttbId && <>
        <a href={colaUrl(ttbId)!} target="_blank" rel="noopener noreferrer" className="text-sm underline">Open COLA on TTB</a>
        {!details && busy && E.polite("Loading approved label images…")}
      </>}
      {details && <ColaLabelChoices details={details} imageUrl={imageUrl} busy={busy} images={images} chooseImage={controls?.chooseImage} />}
      {messages}
      <CommandFormFooter>
        {!single && E.btn("Skip", busy ? "g disabled" : "g", undefined, controls?.skip)}
        {E.btn(busy ? "Working…" : single ? "Save COLA" : "Save and next", busy || !details || (details.images.length > 0 && !imageUrl) ? "p disabled" : "p", undefined, controls?.save)}
      </CommandFormFooter>
    </>}
  </div>;
}
