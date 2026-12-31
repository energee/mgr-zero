import { batNo } from "./doc-no";
import { isNumber } from "./quantity-input";
import { submitReason } from "./submit-reason";

export type TransferOccupancy = { occupancy_id: string; vessel_id: string; vessel_name: string | null; batch_no: number | null; brand_name: string | null; bbl: number; has_transfer_out: boolean };
export type TransferVessel = { id: string; name: string; capacity_bbl: number };

type TransferSide = { vessel_name: string; batch_id: string; batch_no: number | null; brand_name: string | null };
/** A list_batch_transfers row; `moved_on` is the brewery's day. */
export type BatchTransfer = { id: string; moved_on: string; bbl: number; from: TransferSide; to: TransferSide };

/** "Pils · B-0409": how every cellar picker names an occupancy. */
export const occupancyIdentity = (o: Pick<TransferOccupancy, "brand_name" | "batch_no">) => [o.brand_name, o.batch_no == null ? null : batNo(o.batch_no)].filter(Boolean).join(" · ");

/** The unstarted plans a transfer can start (list_batches({ open: false })), named like an occupancy: "Pils · B-0420". */
export const plannedBatchChoices = (batches: { id: string; batch_no: number | null; brand_name: string | null }[]) =>
  batches.map(b => ({ id: b.id, label: occupancyIdentity({ ...b, brand_name: b.brand_name ?? "No brand yet" }) }));

/** The tank a cellar sheet starts on when it was opened for none: the only open one, else none, so a choice is never guessed (#1508). */
export const onlyOccupancy = (occupancies: { occupancy_id: string }[]) => occupancies.length === 1 ? occupancies[0].occupancy_id : "";

// Shift the typed decimal before parsing, so half ticks such as 4.0005 do not
// become 4000.4999999999995 through floating-point multiplication.
const storedBbl = (value: string) => Math.round(Number(`${value.trim() || "0"}e3`)) / 1000;

export function transferPreview(available: number | undefined, volume: string, lossValue: string) {
  const moving = storedBbl(volume), loss = storedBbl(lossValue);
  const total = Number((moving + loss).toFixed(3));
  const remainder = available === undefined ? undefined : Number((available - total).toFixed(8));
  // Match the RPC's raw half-tick allowance as well as its stored-volume guard.
  return { moving, loss, remainder, valid: available !== undefined && Number.isFinite(available) && isNumber(volume) && moving > 0 && (lossValue.trim() === "" || isNumber(lossValue)) && Number(lossValue) >= 0 && Number(volume) + Number(lossValue) <= available + 0.0005 && remainder !== undefined && remainder >= 0 };
}

/** The Remainder read-out. Moving and loss above what the tank holds would leave a negative figure,
 *  so it names what the tank holds instead; Save is already withheld by transferReason. */
export function remainderText(source: Pick<TransferOccupancy, "bbl" | "vessel_name">, remainder: number | undefined): string {
  if (remainder === undefined || !Number.isFinite(remainder)) return "—";
  return remainder < 0 ? `More than ${source.vessel_name ?? "the tank"} holds (${source.bbl} bbl)` : `${remainder} bbl`;
}

/** The `toBatchId` that splits into a batch the transfer creates (split_batch), of the brand `newBrandId`. */
export const NEW_BATCH = "new";

/** A recipe as list_recipes returns it, with what splitRecipe reads. */
export type SplitRecipeChoice = { id: string; brand_id: string | null; title: string; latest_version_id: string | null; base_recipe_id: string | null };

/** The recipe split_batch gives a new batch of `brandId`: the one recipe that brews that brand, when it has a saved
 *  version (the batch takes the latest). With no such recipe, several, or one with no version, none: the same rule as
 *  split_batch in 20261215052200_recipe_base.sql. `recipes` is the brewery's whole list_recipes (no q), so a recipe's
 *  base is in it too; baseTitle is that base's title, null for a recipe with no base. */
export function splitRecipe(brandId: string, recipes: SplitRecipeChoice[]): (SplitRecipeChoice & { baseTitle: string | null }) | null {
  const brewing = recipes.filter(recipe => recipe.brand_id === brandId);
  const [recipe] = brewing;
  if (brewing.length !== 1 || !recipe.latest_version_id) return null;
  return { ...recipe, baseTitle: recipes.find(base => base.id === recipe.base_recipe_id)?.title ?? null };
}

export type TransferFields = {
  fromId: string; toId: string; volume: string; loss: string;
  toBatchId: string; newBrandId: string; on: string;
  /** Exact remainder the brewer chose to leave, not a default for the next volume. */
  keepBbl: number | null;
};

/** `plannedBatches` are the unstarted plans this transfer may start; `toBatchId` is the one chosen, NEW_BATCH for a
 *  new batch of `newBrandId` (one of `brands`), "" for none: the beer then stays in its batch. `recipes` are the
 *  brewery's recipes, which name the recipe a new batch takes (splitRecipe). Another batch can
 *  only start in an empty destination. `on` is the day the beer moved, `today` the brewery's date and its latest.
 *  `addVesselHref` is Add vessel for an admin; null for anyone else (vessels are
 *  admin-managed), and absent in the inventory, whose link stays "#". */
export type CellarTransferViewModel = TransferFields & {
  occupancies: TransferOccupancy[]; vessels: TransferVessel[];
  plannedBatches: { id: string; label: string }[];
  brands: { id: string; name: string; alias?: string | null }[];
  recipes: SplitRecipeChoice[];
  today: string;
  addVesselHref?: string | null;
};

/** A source tank is never a transfer destination, including for a stale selection. */
export function transferDestinations(model: CellarTransferViewModel): TransferVessel[] {
  const source = model.occupancies.find(o => o.occupancy_id === model.fromId);
  return model.vessels.filter(v => v.id !== source?.vessel_id);
}

/** The patch for a newly chosen destination. A tank that holds beer keeps its own batch, so the chosen planned batch is dropped. */
export function destinationChange(model: CellarTransferViewModel, toId: string): { toId: string; toBatchId?: "" } {
  return model.occupancies.some(o => o.vessel_id === toId) ? { toId, toBatchId: "" } : { toId };
}

/** What Record transfer still needs. The volume moving must fit the room left in the destination (its capacity
 *  less what it already holds), as record_cellar_transfer refuses more. It also refuses a planned batch in a tank that holds beer. */
export function transferReason(model: CellarTransferViewModel): string | null {
  const source = model.occupancies.find(o => o.occupancy_id === model.fromId);
  const destinations = transferDestinations(model);
  const target = destinations.find(v => v.id === model.toId);
  const preview = transferPreview(source?.bbl, model.volume, model.loss);
  const missing: string[] = [];
  if (!source) missing.push("a source tank with beer");
  if (!destinations.length) missing.push("another vessel to transfer into");
  else if (!target) missing.push("a different destination vessel");
  else {
    const occupied = model.occupancies.find(o => o.vessel_id === target.id);
    const room = Number((target.capacity_bbl - (occupied?.bbl ?? 0)).toFixed(8));
    if (Number(model.volume) > room || preview.moving > room) missing.push(`at most ${room} bbl into ${target.name}`);
    if (occupied && model.toBatchId) missing.push("an empty destination vessel to start another batch");
  }
  if (model.toBatchId === NEW_BATCH && !model.newBrandId) missing.push("a brand for the new batch");
  // ISO dates compare as text.
  if (!model.on || model.on > model.today) missing.push("a transfer date no later than today");
  // record_cellar_transfer refuses a loss on an earlier day: the reports date a loss by when it was recorded.
  else if (model.on < model.today && preview.loss > 0) missing.push("no loss on a transfer dated before today");
  if (!isNumber(model.volume) || preview.moving <= 0) missing.push("barrels moving above zero");
  if (model.loss.trim() !== "" && (!isNumber(model.loss) || Number(model.loss) < 0)) missing.push("a loss of zero or more");
  if (source && (Number(model.volume) + Number(model.loss) > source.bbl + 0.0005 || (preview.remainder !== undefined && preview.remainder < 0))) missing.push(`at most ${source.bbl} bbl moving and loss combined`);
  if (!missing.length && preview.remainder !== undefined && preview.remainder > 0 && preview.remainder !== model.keepBbl) {
    missing.push("a choice for the remainder");
  }
  return submitReason(missing);
}

/** The command Record transfer sends: split_batch for a new batch, else record_cellar_transfer.
 *  `transferredOn` is left out for today, so the transfer is timed now. */
export function transferSubmission(model: CellarTransferViewModel) {
  // Keep the operator's raw values for capacity checks and request identity.
  const moved = { fromOccupancyId: model.fromId, toVesselId: model.toId, volumeBbl: Number(model.volume), lossBbl: model.loss ? Number(model.loss) : undefined };
  const transferredOn = model.on === model.today ? undefined : model.on;
  return model.toBatchId === NEW_BATCH
    ? { command: "split_batch", input: { ...moved, intendedBrandId: model.newBrandId, transferredOn } }
    : { command: "record_cellar_transfer", input: { ...moved, toBatchId: model.toBatchId || undefined, transferredOn } };
}
