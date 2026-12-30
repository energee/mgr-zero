// app/(app)/recipes/[id]/recipe-version-form.tsx — the recipe editor: RecipeView
// (components/mgr/views/recipe.tsx) bound to an unsaved sheet. On
// /recipes/<id> it starts as the current saved copy (`initial`, from
// versionToDraft), or blank before the first save, and the page's own parts
// (`page`: saved date and its change note, Schedule batch, Batch actuals, As
// brewed) sit around the sheet. Nothing is written until Save
// changes: the save bar is up only while the sheet differs from what is saved
// (shouldKeepDraft), and Discard puts it back and clears a failed save's
// message. The bar holds the change note for the save, except while a recipe
// is being created. An unchanged sheet shows the
// figures the saved copy froze (`saved`); once changed it shows the live
// preview. When current Materials would give the unchanged recipe other
// figures (materialsNowGive), Refresh from Materials saves it again as it is,
// which freezes them. The brand is apart from
// that: the pick in the page's sentence saves on its own (set_recipe_brand),
// says "Brand saved", and its refresh leaves the unsaved sheet alone. With
// canCreateBrand a "+ Add" button sits beside the pick (here or in the new
// recipe's fields) and opens New brand, whose sheet creates the brand from a name and alias with the
// sheet's predicted ABV (upsert_brand); here it is then linked, on a new
// recipe it is picked. It
// stays enabled while that save runs, so focus never drops; a pick made
// meanwhile is ignored, and so is a pick of the brand it already has. The name
// and note are apart too: Edit name and note beside the brand (Edit description
// and note on a branded recipe, whose name is an optional description) opens the
// Recipe name sheet, whose Save runs update_recipe and says it saved; the
// note keeps the source record id the page hides (storedRecipeNote). An unsaved change is kept in sessionStorage per actor, brewery
// and recipe (lib/mgr/recipe-draft.ts), written as each change is made,
// restored with a notice on return, and cleared on save. /recipes/new keeps its
// sheet and parent fields the same way, until create_recipe has saved the
// recipe: from then on the sheet is kept under that recipe. Use this again arrives as
// `loaded`: an earlier copy shown as an unsaved change, kept like any other,
// with ?from dropped from the address so a reload restores it. Save changes
// runs create_recipe_version, disabled with draftBlocker's reason until the
// sheet is complete; the page then refreshes onto the new copy and holds the
// sheet still until it arrives. A save that started from an older copy
// is refused; the page then loads the newer one and the kept change comes back
// with a notice, to save again or discard. A save also moves the recipe's
// scheduled batches to the new copy, and a toast says how many (movedBatchesText). Without a recipeId (recipes/new) the shared parent fields sit
// on top, the save bar is always up, and one save runs create_recipe then
// create_recipe_version, landing on the recipe. A line's name and Add
// ingredient open the Ingredient sheet, and each schedule's action opens its
// sheet (schedule-sheets.tsx). The batch size and the eight process numbers
// have one sheet, Recipe numbers, and the water has one; a fact the page
// draws in a sentence opens the same sheet its action does (`sheetOpen`), so
// the sheet stays open while that fact is retyped, and closing it returns
// focus to the fact that opened it (CommandForm). The OG/FG/ABV preview comes from the same pure
// recipeGravity the server uses (lib/recipe-gravity.ts), or names why there is
// none (gravityBlockerText, noMashText). The IBU preview (draftIbu) reads each
// material's current alpha acid. Efficiency and attenuation are typed as percents, as the
// inventory draws them, and sent as fractions. The batch size is part of the
// draft: every save sends it, and a copy saved with the field blank has none.
// Each line carries its pack (ingredientPack), so RecipeView's Round choices
// rewrite that line's per-bbl amount through the same change(), and each mash
// line its share of the grain bill (gristShares). The Ingredient sheet takes
// the batch size and each material's pack, so a line can be typed in packs.
// A recipe that starts from a base (final: picked in the parent fields while
// creating, else page.startsFrom) saves with versionInput's no-brew-day shape,
// shows no figures, and its Ingredient and Recipe numbers sheets offer only the
// cellar stages and the batch size. Before its first save the Starts from pick
// saves on its own (set_recipe_base), as the brand pick does.
"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { InView } from "@/components/mgr/draft-notice";
import { E } from "@/components/mgr/e";
import { RecipeView } from "@/components/mgr/views/recipe";
import { BLANK_RECIPE, NewRecipeFieldsView, type NewRecipeBrand, type NewRecipeValues } from "@/components/mgr/views/new-recipe";
import { useCommandAction } from "@/lib/commands/use-command-form";
import type { GravityUnit } from "@/lib/mgr/gravity-unit";
import { brandPickOptions } from "@/lib/mgr/labels";
import { useKeptChecked } from "@/components/mgr/kept-entries";
import { useCommandContext } from "@/lib/brewery-provider";
import { gravityBlockers, recipeGravity } from "@/lib/recipe-gravity";
import { readRecipeDraft, recipeDraftKey, shouldKeepDraft, writeRecipeDraft } from "@/lib/mgr/recipe-draft";
import { batchSize, draftBlocker, draftIbu, figureStrip, gravityBlockerText, gristKey, gristShares, ingredientCells, ingredientPack, materialsNowGive, movedBatchesText, noMashText, pctToFraction, RECIPE_NUMBERS, resizeRecipe, storedRecipeNote, versionInput, waterFacts, type RecipeDraft, type RecipeFigures, type RecipeNumberKey, type RecipeViewModel } from "@/lib/mgr/recipe-view";
import { EMPTY_WATER, lineReady, materialLookup, offeredMaterials, removeAt, scheduleDays, upsertAt, type RecipeMaterial, type MashStep, type WaterProfileIons } from "@/lib/mgr/recipe-process-view";
import { recipeCostTable, type MaterialCost } from "@/lib/mgr/recipe-cost-view";
import { assumptionSuggestions, attenuationAfterMashChange, type BatchMeasurement } from "@/lib/mgr/recipe-assumptions";
import { saccharificationRest } from "@/lib/mgr/recipe-schedule";
import { FermentationScheduleSheet, IngredientSheet, MashScheduleSheet, NewBrandSheet, RecipeNameSheet, RecipeNumbersSheet, WaterSheet } from "./schedule-sheets";

type Numbers = Record<RecipeNumberKey, string>;

const DEFAULT_MASH: MashStep[] = [{ name: "Saccharification", kind: "infusion", tempF: 152, minutes: 60 }];
const DEFAULTS: Partial<Numbers> = { efficiency: "75", attenuation: "78" };
const BLANK_NUMBERS = Object.fromEntries(RECIPE_NUMBERS.map(([k]) => [k, DEFAULTS[k] ?? ""])) as Numbers;
/** The sheet before a recipe is first saved: the default mash step, 75% efficiency, 78% attenuation, nothing else. */
const BLANK_DRAFT: RecipeDraft = { batchBbl: "", numbers: BLANK_NUMBERS, notes: "", lines: [], mashSchedule: DEFAULT_MASH, fermentationSchedule: [], water: EMPTY_WATER };
/** The temperature of the schedule's saccharification rest, null when no step is one. */
const mashRestF = (steps: MashStep[]) => saccharificationRest(steps)?.tempF ?? null;
const NOT_KEPT = "Your changes could not be kept in this tab; they are lost if you leave the page before saving.";
const UNANSWERED = "This recipe was sent, but no answer came back, so it may be saved already. Create recipe finishes it without making a second one.";
const STALE_DRAFT = "Restored your unsaved changes. The recipe has been saved again since you made them.";

export function RecipeEditor({ recipeId, title, backHref, brandId = null, brands = [], canCreateBrand = false, storedName = null, storedNote = null, bases, baseId = null, page, savedFigures, initial, baseVersionId = null, baseVersion = 0, loaded, materials, profiles, unit, costs, measurements }: {
  recipeId?: string; title: string; backHref: string;
  /** The brand the saved recipe brews, null for none; the pick in the page's sentence starts on it. */
  brandId?: string | null;
  /** The brands to pick from: in the sentence of a saved recipe, and in the Brand field of one being created. */
  brands?: NewRecipeBrand[];
  /** The person may create a brand (upsert_brand), so a "+ Add" button sits beside the Brand pick. */
  canCreateBrand?: boolean;
  /** The saved recipe's own name as stored, null when it has none; the Recipe name sheet edits it. */
  storedName?: string | null;
  /** The saved recipe's note as stored, with the source record id the page hides; the Recipe name sheet keeps that id. */
  storedNote?: string | null;
  /** The recipes this one may start from (basePickOptions), passed only while its base may still change: on
   *  /recipes/new, and on a recipe with no saved copy that no recipe starts from. Absent, there is no Starts from pick. */
  bases?: { value: string; label: string }[];
  /** The saved recipe's base, null for none; the Starts from pick starts on it. */
  baseId?: string | null;
  /** What the recipe page draws around the sheet from the saved recipe; the sheet's own fields come from the draft. */
  page?: Pick<RecipeViewModel, "description" | "saved" | "savedNote" | "scheduleHref" | "recipeNote" | "actuals" | "actualsNote" | "history" | "figures" | "figureNotes" | "startsFrom" | "madeFromThis">;
  /** What the saved copy predicts, frozen at its save (get_recipe). The unchanged sheet shows `page`'s figures, drawn
   *  from these; Refresh from Materials is offered when the live preview gives other numbers. Absent before the first save. */
  savedFigures?: RecipeFigures;
  /** The current saved copy as a draft (versionToDraft); absent before the first save and on /recipes/new. */
  initial?: RecipeDraft;
  /** The id of the copy `initial` is; a kept draft from another id is restored as stale. */
  baseVersionId?: string | null;
  /** That copy's number, 0 before the first save; a save names it, and is refused when a newer copy was saved since. */
  baseVersion?: number;
  /** Use this again: an earlier copy to show as an unsaved change, and the notice naming where it came from. */
  loaded?: { draft: RecipeDraft; notice: string };
  materials: RecipeMaterial[]; profiles: WaterProfileIons[]; unit: GravityUnit;
  /** What the brewery's finished batches measured (list_batch_measurements); Recipe numbers suggests the two assumptions from it. */
  measurements: BatchMeasurement[];
  /** What each material costs now (list_material_costs); the sheet's cost is worked out from it as the lines change. */
  costs: Record<string, MaterialCost>;
}) {
  const router = useRouter();
  const action = useCommandAction();
  const brandAction = useCommandAction();
  const nameAction = useCommandAction();
  const baseAction = useCommandAction();
  // From a save until the page has loaded what it saved.
  const [loadingSaved, startLoadingSaved] = useTransition();
  const saving = action.busy || loadingSaved;
  const context = useCommandContext();
  const key = recipeDraftKey(context, recipeId);
  const checked = useKeptChecked();
  const creating = recipeId === undefined;
  const start = initial ?? BLANK_DRAFT;
  const [parent, setParent] = useState(BLANK_RECIPE);
  const [draft, setDraft] = useState(loaded?.draft ?? start);
  const [notice, setNotice] = useState<string | null>(loaded?.notice ?? null);
  // The notice came with a refresh of this open editor, so it must not move the page under someone's hands.
  const [whileTyping, setWhileTyping] = useState(false);
  // The create_recipe request still without an answer. Its fields lock, because only the same recipe can be sent again under it.
  const [sentId, setSentId] = useState<string>();
  // The one Recipe numbers sheet and the one Water sheet: which is open, whichever fact or action opened it.
  const [sheetOpen, setSheetOpen] = useState<"numbers" | "water" | null>(null);
  const [newBrandOpen, setNewBrandOpen] = useState(false);
  const { batchBbl, numbers, notes, lines, mashSchedule, fermentationSchedule, water } = draft;
  const previousCopy = useRef<{ draft: RecipeDraft; versionId: string | null; loaded: typeof loaded } | null>(null);
  const savedHere = useRef(false);
  const editingSheet = useRef(false);
  // A first size typed as "1", "15" sets the basis; it must not multiply an unsized recipe by 15.
  const resizeFrom = useRef<RecipeDraft | null>(null);

  const { setError } = action;
  useEffect(() => {
    const settle = () => {
      const previous = previousCopy.current;
      previousCopy.current = { draft: start, versionId: baseVersionId, loaded };
      if (loaded && loaded !== previous?.loaded) {
        resizeFrom.current = null;
        setDraft(loaded.draft);
        setNotice(loaded.notice);
        setWhileTyping(false);
        // Use this again: keep the loaded copy as this tab's unsaved change, then drop ?from from the address,
        // so a reload restores it with whatever was changed since instead of loading the copy afresh.
        // A search-only replace keeps this editor mounted, so the sheet and the notice stay on screen.
        try {
          // An unsaved change already kept in this tab is replaced; the notice says so instead of dropping it silently.
          const before = sessionStorage.getItem(key);
          writeRecipeDraft(sessionStorage, key, baseVersionId, loaded.draft);
          if (before !== null && before !== sessionStorage.getItem(key)) setNotice(`${loaded.notice} It replaced your earlier unsaved changes.`);
        } catch { setError(NOT_KEPT); }
        router.replace(`/recipes/${recipeId}`, { scroll: false });
        return;
      }
      if (previous) {
        // Catalog/brand/name refreshes do not restore or replace a still-mounted draft.
        if (previous.versionId === baseVersionId) return;
        const preserve = !savedHere.current && (editingSheet.current || shouldKeepDraft(previous.draft, draft));
        savedHere.current = false;
        if (preserve) {
          // Keep the lists beneath unfinished sheets too: their row indexes still name this copy.
          setNotice(STALE_DRAFT);
          setWhileTyping(true);
          return;
        }
        resizeFrom.current = null;
        setDraft(start);
        setNotice(null);
        return;
      }
      let kept: ReturnType<typeof readRecipeDraft>;
      try { kept = readRecipeDraft(sessionStorage.getItem(key), baseVersionId); }
      catch {
        // A record that cannot be read is dropped; starting from the saved recipe is safe,
        // because that is what the brewer started the change from.
        sessionStorage.removeItem(key);
        setError(creating ? "Your unsaved recipe could not be read; starting from a blank one." : "Your unsaved changes could not be read; starting from the saved recipe.");
        return;
      }
      if (!kept) return;
      setDraft(kept.draft);
      if (kept.newRecipe) {
        setParent(kept.newRecipe.fields);
        setSentId(kept.newRecipe.requestId);
      }
      setNotice(kept.stale ? STALE_DRAFT : "Restored your unsaved changes");
    };
    if (checked) settle();
  }, [key, baseVersionId, checked, creating, loaded, recipeId, router, setError, start, draft]);

  // A parent that saved before its sheet failed is kept, so a retry writes
  // only the sheet instead of a second recipe; the parent fields lock at
  // that point, and the name and note are edited on the recipe's own page.
  const [createdId, setCreatedId] = useState(recipeId);
  const parentLocked = creating && createdId !== undefined;

  /** Whether the brewer has changed anything: the sheet, or a field above a recipe not created yet. */
  function changed(sheet: RecipeDraft, fields: NewRecipeValues) {
    return shouldKeepDraft(start, sheet) || Object.values(fields).some(Boolean);
  }
  // Every change is kept as it is made, so mounting writes only for Use this again.
  // An untouched copy is not kept: its key is removed, so returning shows no notice.
  function keep(sheet: RecipeDraft, fields: NewRecipeValues, { id, requestId }: { id?: string; requestId?: string } = { id: createdId, requestId: sentId }) {
    const keptAt = recipeDraftKey(context, id);
    try {
      if (changed(sheet, fields)) writeRecipeDraft(sessionStorage, keptAt, baseVersionId, sheet, id === undefined ? { fields, requestId } : undefined);
      else sessionStorage.removeItem(keptAt);
    } catch { setError(NOT_KEPT); }
  }
  function change(patch: Partial<RecipeDraft>) {
    let next: RecipeDraft;
    if (patch.batchBbl !== undefined) {
      resizeFrom.current ??= draft;
      next = resizeRecipe(resizeFrom.current, patch.batchBbl);
    } else {
      resizeFrom.current = null;
      next = { ...draft, ...patch };
      if (draft.resizeBasis && (patch.water || next.numbers.preBoil !== numbers.preBoil)) {
        next.resizeBasis = batchSize(batchBbl) ? undefined : { ...draft.resizeBasis, preBoil: next.numbers.preBoil, water: next.water };
      }
    }
    setDraft(next);
    keep(next, parent);
  }
  function changeParent(next: NewRecipeValues) {
    setParent(next);
    keep(draft, next);
  }
  function discard() {
    resizeFrom.current = null;
    sessionStorage.removeItem(key);
    setDraft(start);
    setParent(BLANK_RECIPE);
    setSentId(undefined);
    setNotice(null);
    // A failed save's message, or the warning that the change could not be kept, is about the change just dropped.
    setError(null);
  }
  // The brand saves when it is picked ("" clears it). A pick made while one is saving is ignored, and so is a pick of
  // the brand the recipe already has, which would save nothing and still say "Brand saved".
  function pickBrand(value: string) {
    if (brandAction.busy || value === (brandId ?? "")) return;
    void brandAction.run("set_recipe_brand", { recipeId, brandId: value || null }, () => toast.success("Brand saved"));
  }

  // The base saves when it is picked ("" clears it), as the brand does; the page refreshes onto the recipe without or with its brew day.
  function pickBase(value: string) {
    if (baseAction.busy || value === (baseId ?? "")) return;
    void baseAction.run("set_recipe_base", { recipeId, baseRecipeId: value || null }, () => toast.success("Starts from saved"));
  }

  // The name and note save from their own sheet; true once saved, which closes it.
  function saveName(values: { name: string; note: string }) {
    return nameAction.run("update_recipe", { recipeId, name: values.name, note: storedRecipeNote(storedNote, values.note) }, () => toast.success(brandId ? "Description and note saved" : "Name and note saved"));
  }
  // A brand made in the New brand sheet: a saved recipe links it at once, a new one picks it for its create.
  function brandCreated(id: string) {
    if (recipeId === undefined) { changeParent({ ...parent, brandId: id }); toast.success("Brand created"); return; }
    void brandAction.run("set_recipe_brand", { recipeId, brandId: id }, () => toast.success("Brand created and saved"));
  }

  // Declared before the preview reads it during render (#440).
  const material = materialLookup(materials);
  const validLines = lines.filter(lineReady);
  // An ingredient's timing is bounded by this draft's boil time and fermentation schedule (#1478).
  const timingLimits = { boilMinutes: numbers.boilMin.trim() ? Number(numbers.boilMin) : undefined, fermentationDays: scheduleDays(fermentationSchedule) };
  const eff = pctToFraction(numbers.efficiency), att = pctToFraction(numbers.attenuation);

  // Recomputed every render: a handful of numbers. No gravity is predicted
  // until there is a mash ingredient, every mash ingredient's material
  // has an extract_potential, and every mash ingredient and kettle sugar (a boil
  // line with an extract_potential) has a weight unit; until then the preview
  // names the first line that blocks it, or says there is no mash ingredient.
  const gravityLines = validLines.map((l) => ({ perBblQty: Number(l.perBblQty), extractPotential: material.get(l.materialId)?.extract_potential ?? null, stage: l.stage, unit: material.unit(l.materialId) }));
  const preview = eff > 0 && eff <= 1 && att > 0 && att <= 1 && validLines.length > 0
    ? recipeGravity({ brewhouseEfficiency: eff, yeastAttenuation: att, ingredients: gravityLines })
    : null;
  const gravityWhy = gravityBlockerText(gravityBlockers(gravityLines), (n) => material.name(validLines[n].materialId), (n) => material.unit(validLines[n].materialId), { saved: false })
    ?? noMashText(validLines.map((l) => l.stage));
  /** What the sheet as it stands predicts from current Materials. */
  const live: RecipeFigures = { ogPlato: preview?.ogPlato ?? null, fgPlato: preview?.fgPlato ?? null, abv: preview?.abv ?? null, ibu: draftIbu(validLines, preview?.ogPlato ?? null, materials) };

  // A final recipe starts from a base: its base is picked in the parent fields while it is being created, else saved.
  const final = creating ? parent.baseId !== "" : Boolean(page?.startsFrom);
  /** The sheet as kept in the tab. A brewer who leaves while the recipe is being sent, comes back and changes it does so in a new editor. */
  const keptSheet = () => readRecipeDraft(sessionStorage.getItem(key), baseVersionId)?.draft ?? draft;
  /** Whether loading the page again would keep `sheet`: nothing in it is unsaved, or this tab holds it under `keptAt`. */
  function survivesReload(sheet: RecipeDraft, keptAt: string) {
    if (!shouldKeepDraft(start, sheet)) return true;
    try {
      const kept = readRecipeDraft(sessionStorage.getItem(keptAt), baseVersionId);
      return kept !== null && !shouldKeepDraft(kept.draft, sheet);
    } catch { return false; } // The tab cannot be read, so the page stays as it is, with the refusal on it.
  }
  async function submit() {
    let id = createdId;
    let sheet = draft;
    if (!id) {
      const ok = await action.run("create_recipe", { name: parent.name || undefined, brandId: parent.brandId || undefined, note: parent.note || undefined, baseRecipeId: parent.baseId || undefined }, (d) => {
        const got = (d as { id?: unknown } | null)?.id;
        if (typeof got !== "string") return;
        id = got;
        setCreatedId(got);
        setSentId(undefined);
        sheet = keptSheet();
        // The recipe exists now, so its sheet is kept under it: New recipe must not offer to create it again.
        sessionStorage.removeItem(key);
        keep(sheet, parent, { id: got });
      }, {
        requestId: sentId,
        // Kept before it goes out, so a reload mid-send knows it too.
        onSent: (requestId) => { setSentId(requestId); keep(draft, parent, { requestId }); },
        // A refused recipe was not made: its fields unlock, and the next send is a new request. A resend turned away
        // because MGR is busy never ran, so it says nothing about the first send: that request is kept.
        onFailure: ({ kind, code }) => {
          const turnedAway = code === "rate_limited" || code === "admission_unavailable";
          if (kind !== "definitive" || (sentId && turnedAway)) return;
          setSentId(undefined);
          keep(keptSheet(), parent, {});
        },
      });
      if (!ok) return;
      if (!id) { action.setError("The recipe was created but its id did not come back; open it from Recipes to finish it."); return; }
    }
    // A save on the recipe's own page stays there: adopt our own copy on refresh, not a conflicting edit.
    const savedKey = recipeDraftKey(context, id);
    const loadSaved = () => startLoadingSaved(() => { if (creating) router.push(`/recipes/${id}`); else router.refresh(); });
    await action.run("create_recipe_version", versionInput(id, sheet, final, baseVersion), (d) => {
      savedHere.current = true;
      sessionStorage.removeItem(savedKey);
      const moved = movedBatchesText((d as { moved_batches?: number } | null)?.moved_batches);
      if (moved) toast.success(moved);
      loadSaved();
    }, {
      refresh: creating,
      // A newer copy exists: load it, and the kept change comes back over it with a notice.
      onFailure: ({ code }) => { if (code === "conflict" && survivesReload(sheet, savedKey)) loadSaved(); },
    });
  }
  // What the sheet still lacks, named for the brewer; Save stays disabled until it is null.
  // A new recipe with a brand is titled by it, so only one without needs a name.
  const blockedReason = draftBlocker({ name: creating && !parent.brandId ? parent.name : undefined, lines, mashSchedule, fermentationSchedule, numbers, batchBbl, water, efficiency: numbers.efficiency, attenuation: numbers.attenuation, final });
  // A recipe being created has nothing saved to differ from: its bar is always up.
  const dirty = creating || shouldKeepDraft(start, draft);
  const touched = changed(draft, parent);
  // A create still without an answer matters more than whatever else the page of a new recipe has to say.
  const newNotice = sentId && !saving ? UNANSWERED : notice;
  // An unchanged saved sheet shows what its copy froze; a changed or unsaved one shows the live preview.
  const frozen = !dirty && savedFigures !== undefined;
  // Refresh is offered only on a sheet that can be saved as it stands. A line whose material the page cannot find
  // makes the live preview a guess, so the offer waits (materialsNowGive takes null).
  // A final recipe predicts nothing, so it has no figures to refresh.
  const refreshText = frozen && !final && !blockedReason
    ? materialsNowGive(savedFigures, lines.every((l) => material.get(l.materialId)) ? live : null, unit)
    : undefined;
  // The page loads inactive materials so every line reads its name; a picker offers one only while its own list uses it.
  const sheetMaterials = offeredMaterials(materials, lines.map((l) => l.materialId)).map((m) => ({ id: m.id, name: m.name, unit: m.base_uom, category: m.category, packSize: Number(m.purchase_uom_factor), packName: m.pack_name }));
  // What both Ingredient sheets take: the materials with their packs, the timing limits, and the batch size a line
  // can be typed in packs for (0 while the recipe has no usable one).
  const trackSheetOpen = (open: boolean) => { editingSheet.current = open; };
  const ingredientSheet = { materials: sheetMaterials, limits: timingLimits, batchBbl: batchSize(batchBbl), cellarOnly: final, onOpenChange: trackSheetOpen };
  const shares = gristShares(lines.map((l) => ({ stage: l.stage, perBbl: Number(l.perBblQty), unit: material.unit(l.materialId) })));
  const liveStrip = figureStrip(live, unit, { saved: false, why: gravityWhy });
  // The two assumptions as the brewery's batches measured them, for the sheet as typed: its grain bill and its yeast
  // pick the batches it is compared with, and each batch's attenuation is shifted to its mash rest.
  const suggestions = assumptionSuggestions({
    gristKey: gristKey(validLines.filter((l) => l.stage === "mash").map((l) => ({ materialId: l.materialId, perBbl: Number(l.perBblQty) }))),
    yeastIds: validLines.filter((l) => material.get(l.materialId)?.category === "yeast").map((l) => l.materialId),
    mashRestF: mashRestF(mashSchedule),
  }, measurements, numbers);
  // A warmer or cooler mash rest moves the typed attenuation with it, as part of the same unsaved change. Every
  // schedule change comes through here (a step saved, deleted or moved), so any of them can move the rest.
  const changeMash = (steps: MashStep[]) => change({
    mashSchedule: steps,
    numbers: { ...numbers, attenuation: attenuationAfterMashChange(numbers.attenuation, mashRestF(mashSchedule), mashRestF(steps)) },
  });
  const toggle = (sheet: "numbers" | "water") => (open: boolean) => {
    trackSheetOpen(open);
    if (!open) resizeFrom.current = null;
    setSheetOpen(open ? sheet : null);
  };
  // The new brand takes the sheet's predicted ABV, to a tenth of a percent, when it has one.
  const brandAbv = live.abv === null ? undefined : Math.round(live.abv * 10) / 10;
  return (<>
    {canCreateBrand ? <NewBrandSheet open={newBrandOpen} onOpenChange={setNewBrandOpen} abv={brandAbv} onCreated={brandCreated} /> : null}
    {/* The sheet is held still until the saved copy is on the page, so what is saved is what the brewer sent and nothing typed after it is lost. */}
    <div className="contents" inert={saving}>
    <RecipeView
      model={{
        ...page, title, backHref, batchBbl, ...numbers, notes,
        // A recipe being created picks its brand in the parent fields; a saved one in its sentence.
        brand: creating ? undefined : { value: brandId ?? "", options: brandPickOptions(brands, { value: "", label: "No brand yet" }) },
        ingredients: lines.map((l, i) => ({
          key: `${i}-${l.materialId}`, title: material.name(l.materialId), ...ingredientCells(l.stage, l.timingMinutes, l.perBblQty, material.unit(l.materialId)),
          edit: (trigger) => <IngredientSheet line={l} {...ingredientSheet} onSave={(f) => change({ lines: upsertAt(draft.lines, i, f) })} onDelete={() => change({ lines: removeAt(draft.lines, i) })} trigger={trigger} />,
          pack: ingredientPack(Number(l.perBblQty), material.get(l.materialId)),
          share: shares[i],
          onRound: (perBbl: number) => change({ lines: upsertAt(draft.lines, i, { ...l, perBblQty: String(perBbl) }) }),
        })),
        mashSchedule, fermentationSchedule, water: waterFacts(water, profiles, material.name),
        // A final recipe has no brew day to predict from, so it shows no figures.
        ...(frozen || final ? {} : { figures: liveStrip.figures, figureNotes: liveStrip.notes }),
        // While it is being created, the base picked in the parent fields makes it a final recipe.
        startsFrom: creating ? (final ? { title: bases?.find((b) => b.value === parent.baseId)?.label ?? "", href: `/recipes/${parent.baseId}` } : undefined) : page?.startsFrom,
        basePick: !creating && bases ? { value: baseId ?? "", options: [{ value: "", label: "No base recipe" }, ...bases] } : undefined,
        // The cost follows the sheet as typed, at today's prices, whether or not it is saved.
        cost: recipeCostTable(lines, costs, material, batchSize(batchBbl)),
      }}
      parentForm={creating ? <>
        {/* The row lays the parent fields out side by side; a notice takes a whole row of it. */}
        {newNotice && touched ? <div className="basis-full">{E.info(newNotice)}</div> : null}
        <NewRecipeFieldsView brands={brands} bases={bases} values={parent} onChange={changeParent} onNewBrand={canCreateBrand ? () => setNewBrandOpen(true) : undefined} busy={saving || parentLocked || sentId !== undefined} />
        {parentLocked ? <div className="basis-full">{E.info("The recipe is saved under this name; only its sheet is still to save.")}</div> : null}
      </> : notice
        // The notice is about an unsaved change, so it is hidden once the sheet is back to what is saved. It is not
        // removed: drawn again, it would scroll into view under someone's hands.
        ? <div className="basis-full" hidden={!dirty}><InView whileTyping={whileTyping}>{E.info(notice)}</InView></div>
        : undefined}
      controls={{
        // A recipe being created has no change to note: its bar asks for none.
        setNote: creating ? undefined : (value) => change({ notes: value }),
        onSubmit: () => void submit(), busy: saving, blockedReason, error: action.error,
        dirty,
        // A new recipe has something to discard once a field is filled in, until its fields are saved and lock.
        // Not while a recipe is being sent: it would be saved all the same.
        onDiscard: saving || (creating && (!touched || parentLocked)) ? undefined : discard,
        refresh: refreshText ? { text: refreshText, onRefresh: () => void submit() } : undefined,
        submitLabel: creating && !parentLocked ? "Create recipe" : undefined,
        onOpen: (sheet) => { trackSheetOpen(true); setSheetOpen(sheet); },
        brand: creating ? undefined : { onChange: pickBrand, error: brandAction.error, ...(canCreateBrand && { onNew: () => setNewBrandOpen(true) }) },
        base: creating ? undefined : { onChange: pickBase, error: baseAction.error },
      }}
      slots={{
        rename: (trigger) => <RecipeNameSheet name={storedName ?? ""} branded={Boolean(brandId)} note={page?.recipeNote ?? ""} onSave={saveName} busy={nameAction.busy} error={nameAction.error} trigger={trigger} />,
        addIngredient: (stage, trigger) => <IngredientSheet stage={stage} {...ingredientSheet} onSave={(f) => change({ lines: [...draft.lines, f] })} trigger={trigger} />,
        sheet: (sheet, trigger) => {
          if (sheet === "numbers") return <RecipeNumbersSheet open={sheetOpen === "numbers"} onOpenChange={toggle("numbers")} values={{ batchBbl, ...numbers }} suggestions={suggestions} batchOnly={final} onChange={(field, value) => change(field === "batchBbl" ? { batchBbl: value } : { numbers: { ...draft.numbers, [field]: value } })} trigger={trigger} />;
          if (sheet === "mash") return <MashScheduleSheet steps={mashSchedule} onChange={changeMash} onOpenChange={trackSheetOpen} trigger={trigger} />;
          if (sheet === "fermentation") return <FermentationScheduleSheet stages={fermentationSchedule} onChange={(fermentationSchedule) => change({ fermentationSchedule })} onOpenChange={trackSheetOpen} trigger={trigger} />;
          return <WaterSheet open={sheetOpen === "water"} onOpenChange={toggle("water")} water={water} profiles={profiles} materials={offeredMaterials(materials, water.additions.map((a) => a.materialId))} onChange={(water) => change({ water })} trigger={trigger} />;
        },
      }}
    />
    </div>
  </>);
}
