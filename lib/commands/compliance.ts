// lib/commands/compliance.ts — compliance (Program 9). The registry holds
// COLA/formula approvals and state registrations per brand and the brewery's
// state licenses. A period report is generated from the movement ledger on
// demand and filed as an immutable jsonb snapshot; MGR never transmits a
// filing. trace_lot follows a finished-goods lot back through recorded blend
// membership and every ledger movement that names it. search_colas looks up
// the brewery's label approvals on TTB's public COLA registry by its TTB
// registry number (lib/ttb/colas.ts), on demand and never stored.
import { z } from "zod";
import { periodKey, periodRange, recentPeriods, type Cadence } from "@/lib/compliance-period";
import type { LotTraceSources } from "@/lib/mgr/lot-trace-view";
import { recipientsFor } from "./recall-recipients";
import type { MaterialLotTraceSnapshot } from "@/lib/mgr/material-lot-trace-view";
import { getColaDetails, getColaImage, isColaImageUrl, matchColas, searchColasByPermit } from "@/lib/ttb/colas";
import type { ColaDetails, ColaRecord } from "@/lib/ttb/colas";
import { isoDate, breweryToday, CommandError, completeRows, defineCommand, defineQuery, inChunks, PAGE_SIZE, rows, STAFF_ROLES, stateCode, unwrap } from "./registry";
import type { Ctx } from "./registry";
import { requireAdmission } from "./admission";
import { escapeRegex } from "@/lib/escape-regex";
import { movementReferences } from "./inventory";
import { batNo } from "@/lib/mgr/doc-no";

const ROLES = ["admin", "sales"] as const;
// The three registry upserts below keep a saved value when the caller omits
// its field and clear it when the caller sends null (#522); the RPC takes the
// cleared column names in p_clear.
const day = isoDate.nullable().optional();
const text = z.string().nullable().optional();
const cleared = (fields: Record<string, unknown>) => Object.keys(fields).filter((column) => fields[column] === null);

defineCommand({
  name: "upsert_brand_approval", description: "Record or edit one brand's COLA or formula approval: ttbId is a COLA's TTB-assigned ID or a formula's number, and serialNumber is a COLA's own applicant serial (a formula takes none); imageUrl selects an official TTB label attachment and requires an approved COLA date; the same kind and ttbId on the same brand is one record; an edit keeps a field left out and clears one sent as null; changing kind or TTB ID clears an omitted image",
  compensation: "Reverse an edit with upsert_brand_approval and the previous values; a new approval cannot be deleted.",
  roles: [...ROLES],
  // Both identifiers are text: a TTB ID or serial may carry leading zeros.
  input: z.object({ id: z.string().uuid().optional().describe("The approval to edit"), brandId: z.string().uuid(), kind: z.enum(["cola", "formula"]).describe("Whether this approval is a COLA or a formula"), ttbId: z.string().min(1).describe("A COLA's TTB-assigned ID, or a formula's number"), serialNumber: text, approvedOn: day, expiresOn: day, note: text, imageUrl: z.string().refine(isColaImageUrl, "Select an official TTB label image").nullable().optional() })
    .refine((i) => i.kind === "cola" || i.serialNumber == null, { path: ["serialNumber"], message: "Only a COLA has an applicant serial number" })
    .refine((i) => i.imageUrl == null || (i.kind === "cola" && i.approvedOn != null), { path: ["imageUrl"], message: "A selected label image requires an approved COLA with its approval date" }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("upsert_brand_approval", {
    p_brewery: ctx.breweryId, p_id: i.id ?? null, p_brand: i.brandId, p_kind: i.kind, p_ttb_id: i.ttbId, p_serial_number: i.serialNumber ?? null,
    p_approved_on: i.approvedOn ?? null, p_expires_on: i.expiresOn ?? null, p_note: i.note ?? null, p_image_url: i.imageUrl ?? null, p_request_id: execution.requestId,
    p_clear: cleared({ serial_number: i.serialNumber, approved_on: i.approvedOn, expires_on: i.expiresOn, note: i.note, image_url: i.imageUrl }),
  })),
});

defineCommand({
  name: "upsert_state_registration", description: "Record or edit a brand's permission to sell in one state; an edit keeps a field left out and clears one sent as null",
  compensation: "Reverse an edit with upsert_state_registration and the previous values; a new registration cannot be deleted.",
  roles: [...ROLES],
  input: z.object({ brandId: z.string().uuid(), state: stateCode, registrationNo: text, approvedOn: day, expiresOn: day }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("upsert_state_registration", {
    p_brewery: ctx.breweryId, p_brand: i.brandId, p_state: i.state, p_registration_no: i.registrationNo ?? null,
    p_approved_on: i.approvedOn ?? null, p_expires_on: i.expiresOn ?? null, p_request_id: execution.requestId,
    p_clear: cleared({ registration_no: i.registrationNo, approved_on: i.approvedOn, expires_on: i.expiresOn }),
  })),
});

defineCommand({
  name: "upsert_brewery_state_license", description: "Record or edit one of the brewery's state licenses by state and kind (kind is stored lower-case and trimmed); an edit keeps a field left out and clears one sent as null",
  compensation: "Reverse an edit with upsert_brewery_state_license and the previous values, or remove a new license with delete_brewery_state_license.",
  roles: [...ROLES],
  input: z.object({ state: stateCode, kind: z.string().trim().min(1).describe("The license type; it is stored lower-case and trimmed"), licenseNo: text, expiresOn: day, note: text }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("upsert_brewery_state_license", {
    p_brewery: ctx.breweryId, p_state: i.state, p_kind: i.kind, p_license_no: i.licenseNo ?? null,
    p_expires_on: i.expiresOn ?? null, p_note: i.note ?? null, p_request_id: execution.requestId,
    p_clear: cleared({ license_no: i.licenseNo, expires_on: i.expiresOn, note: i.note }),
  })),
});

defineCommand({
  name: "delete_brewery_state_license", description: "Delete a brewery state license that no longer applies; use upsert_brewery_state_license to change one instead",
  compensation: "Reverse by entering the license again with upsert_brewery_state_license.",
  roles: [...ROLES],
  input: z.object({ licenseId: z.string().uuid() }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("delete_brewery_state_license", {
    p_brewery: ctx.breweryId, p_id: i.licenseId, p_request_id: execution.requestId,
  })),
});

export type Approval = { id: string; brand_id: string; kind: "cola" | "formula"; ttb_id: string; serial_number: string | null; approved_on: string | null; expires_on: string | null; note: string | null; image_url?: string | null };
export type Registration = { id: string; brand_id: string; state: string; registration_no: string | null; approved_on: string | null; expires_on: string | null };
export type License = { id: string; state: string; kind: string; license_no: string | null; expires_on: string | null; note: string | null };
export type RegistryBrand = { id: string; name: string; approvals: Approval[]; registrations: Registration[] };

defineQuery({
  name: "get_compliance_registry", description: "Every brand with its approvals and state registrations, and the brewery's state licenses",
  roles: [...ROLES],
  input: z.object({}),
  handler: async (ctx) => {
    const [brands, approvals, registrations, licenses] = await Promise.all([
      completeRows("Brands", start => ctx.db.from("brands").select("id, name", { count: "exact" }).eq("brewery_id", ctx.breweryId).order("name").order("id").range(start, start + PAGE_SIZE - 1)),
      completeRows<Approval>("Brand approvals", start => ctx.db.from("brand_approvals").select("*", { count: "exact" }).eq("brewery_id", ctx.breweryId).order("kind").order("id").range(start, start + PAGE_SIZE - 1)),
      completeRows<Registration>("State registrations", start => ctx.db.from("state_registrations").select("*", { count: "exact" }).eq("brewery_id", ctx.breweryId).order("state").order("id").range(start, start + PAGE_SIZE - 1)),
      rows<License>(ctx.db.from("brewery_state_licenses").select("*").eq("brewery_id", ctx.breweryId).order("state").order("kind")),
    ]);
    return {
      brands: brands.map((b): RegistryBrand => ({ ...b, approvals: approvals.filter((a) => a.brand_id === b.id), registrations: registrations.filter((r) => r.brand_id === b.id) })),
      licenses,
    };
  },
});

export type ColaSearch = { permit: string; rows: ColaRecord[] };

defineQuery({
  name: "search_colas", agentHidden: true, description: "Search TTB's public COLA registry for the label approvals under the brewery's TTB registry number, completed in the last 15 years, newest first; name keeps only rows whose fanciful or brand name contains it (ignoring case); refused when the brewery has no registry number; nothing is stored",
  roles: [...ROLES],
  input: z.object({ name: z.string().optional().describe("Only rows whose fanciful or brand name contains this text") }),
  handler: async (ctx, i): Promise<ColaSearch> => {
    const permit = await colaPermit(ctx);
    // A TTB failure is an error, never an empty list: no match and no answer differ.
    const found = await searchColasByPermit(permit).catch((error: unknown) => {
      throw new CommandError(`TTB's COLA registry did not answer: ${error instanceof Error ? error.message : String(error)}`, 502, "upstream_unavailable");
    });
    return { permit, rows: matchColas(found, i.name) };
  },
});

const colaId = z.string().regex(/^\d{14}$/, "A TTB ID has exactly 14 digits").describe("A COLA's 14-digit TTB ID");

async function colaPermit(ctx: Ctx): Promise<string> {
  const brewery = await unwrap(ctx.db.from("breweries").select("ttb_registry_no").eq("id", ctx.breweryId).single());
  const permit = brewery?.ttb_registry_no?.trim();
  if (!permit) throw new CommandError("Set the brewery's TTB registry number on Settings to use TTB's COLA registry.", 400, "bad_request");
  return permit;
}

function colaUpstreamError(error: unknown): never {
  throw new CommandError(`Could not retrieve this COLA from TTB: ${error instanceof Error ? error.message : String(error)}`, 502, "upstream_unavailable");
}

defineQuery({
  name: "get_cola_details", agentHidden: true,
  description: "Retrieve an approved COLA's label image identifiers from TTB; refused unless its principal permit matches the brewery's TTB registry number; images render through get_cola_image",
  roles: [...ROLES],
  input: z.object({ ttbId: colaId }),
  handler: async (ctx, i): Promise<ColaDetails> => {
    const permit = await colaPermit(ctx);
    const details = await getColaDetails(i.ttbId).catch(colaUpstreamError);
    if (details.permit !== permit) throw new CommandError("This COLA does not belong to the brewery's TTB registry number.", 403, "permission_denied");
    if (details.status !== "APPROVED") throw new CommandError(`This COLA is ${details.status}, not APPROVED.`, 400, "bad_request");
    if (!details.approvedOn) throw new CommandError("TTB reports this COLA as approved but provides no approval date. Open the COLA on TTB to review it.", 502, "upstream_unavailable");
    return details;
  },
});

defineQuery({
  name: "get_cola_image", agentHidden: true,
  description: "Render one official approved COLA label as a bounded image data URL; a label saved on a brand is fetched from TTB once with a fresh session and served from MGR's copy afterwards; admin/sales may preview brewery-owned labels, other staff may view only an approved image saved on a brand",
  roles: STAFF_ROLES,
  input: z.object({ ttbId: colaId, url: z.string().refine(isColaImageUrl, "Use an official TTB label image URL") }),
  handler: async (ctx, i): Promise<{ dataUrl: string }> => {
    let permit: string;
    if (ctx.roles.some((role) => role === "admin" || role === "sales")) {
      permit = await colaPermit(ctx);
    } else {
      const savedPermit = await unwrap(ctx.db.rpc("get_saved_cola_image_permit", {
        p_brewery: ctx.breweryId, p_ttb_id: i.ttbId, p_image_url: i.url,
      }));
      permit = savedPermit?.trim() ?? "";
      if (!permit) throw new CommandError("Set the brewery's TTB registry number on Settings to use TTB's COLA registry.", 400, "bad_request");
    }
    const label = { p_brewery: ctx.breweryId, p_ttb_id: i.ttbId, p_image_url: i.url };
    const stored = await unwrap(ctx.db.rpc("get_stored_cola_label_image", label));
    if (stored) return { dataUrl: stored };
    await requireAdmission(ctx.db);
    const image = await getColaImage(i.ttbId, i.url, permit).catch(colaUpstreamError);
    await (await import("@/lib/supabase/cola-label-images")).storeColaLabelImage(ctx.breweryId, i.ttbId, i.url, image.dataUrl);
    return image;
  },
});

export type ReportLine = { class: "keg" | "can" | "bottle"; begin: number; in: number; out: number; end: number };
export type StateTransaction = { state: string; kind: string; eventDate: string; document?: string | null; customer?: string | null; sourceId: string; originalSourceId: string | null; volumeBbl: number; salesCents: number; sourceStatus: string };
/** Per-state sums of the facts; computed by destinationStateTotals, not returned by the report. */
export type StateTotal = { state: string; volumeBbl: number; outwardBbl: number; returnedBbl: number; adjustmentBbl: number; invoicedCents: number; creditedCents: number; salesCents: number };
/** Direct sums for lines of the TTB form. A snapshot filed before they were added has none. */
export type FormFigure = "beerProduced" | "returnedToBrewery" | "countOverage" | "openingStock" | "countShortage";
export type Report = {
  figures: { stateTransactions?: StateTransaction[]; jurisdiction: string; periodStart: string; periodEnd: string; lines: ReportLine[]; removals: Record<string, number>; cellarRemovals: Record<string, number>; byState: Record<string, number>; packaged: number; inProcess: number; inProcessAsOf?: string; balances: boolean } & Partial<Record<FormFigure, number>>;
  warnings: string[];
  /** Names these exact figures for file_compliance_report's expectedVersion; a filed snapshot shown again has none. */
  version?: string;
};

/** One row the report counts. `line` is its key in the report's figures (packaged, a form figure, or a key of removals);
 *  null for a move inside the brewery. qty and bbl are as the line counts them, so beer out is positive.
 *  A move is negative where beer leaves and positive where it arrives. */
export type ReportTransaction = {
  countsOn: string; line: string | null; class: ReportLine["class"] | "cellar"; side: "in" | "out" | "transfer" | null; type: string;
  beer: string | null; package: string | null; qty: number | null; bbl: number; state: string | null; document: string | null; customer: string | null;
};
/** The figures come from the same moment as the rows; filedFigures only when this exact period is filed. */
export type ReportTransactions = { figures: Report["figures"]; filedFigures: Report["figures"] | null; rows: ReportTransaction[] };

const period = z.object({ jurisdiction: z.string().regex(/^[A-Z-]+$/, "TTB or US-XX"), periodStart: isoDate, periodEnd: isoDate });

const positiveBblText = z.string()
  .regex(/^(?:\d+(?:\.\d{0,8})?|\.\d{1,8})$/, "positive decimal BBL with at most eight fractional digits")
  .refine((value) => /[1-9]/.test(value), "BBL must be positive");
const positiveBblNumber = z.number().finite().positive()
  .refine((value) => {
    const [coefficient, exponentText] = String(value).toLowerCase().split("e");
    const fractionDigits = coefficient.split(".")[1]?.length ?? 0;
    return Math.max(0, fractionDigits - Number(exponentText ?? 0)) <= 8;
  }, "BBL must have at most eight fractional digits");
const exactPositiveBbl = z.union([positiveBblText, positiveBblNumber]);

defineQuery({
  name: "generate_compliance_report", description: "Compute a period report from finished-goods and cellar ledgers (each finished-goods movement counts on its effective date, such as Packaged on for a packaging close or Counted on for a dated adjustment): package-class balances, one additive removal total, an explanatory cellar breakdown, packaged volume, beer in process, and exact destination-state movement/invoice facts (per-state totals are sums of those facts); balances is false for a negative Begin or End in any package class after rounding to two decimals, even when Begin + In - Out = End, with a warning naming the class; check missing opening stock and stock excluded by Books opened on; a tank emptied by the period end and still awaiting packaging counts also leaves balances false, with a warning naming its barrels; nothing is stored; refused for a period that starts before the books opened",
  roles: [...ROLES], input: period,
  handler: (ctx, i) => unwrap(ctx.db.rpc("generate_compliance_report", { p_brewery: ctx.breweryId, p_jurisdiction: i.jurisdiction, p_start: i.periodStart, p_end: i.periodEnd })) as Promise<Report>,
});

defineQuery({
  name: "list_compliance_transactions", description: "Every transaction a period report counts, finished goods and cellar removals, dated on the day it counts, with the report line it belongs to, its beer, package, quantity, bbl, document and customer; the rows of a line add up to that figure before the report rounds it; returned with the figures from the same moment, and the filed figures when this exact period is filed; it does not cover begin, beer in process, beer produced or invoices; refused for a period that starts before the books opened",
  roles: ["admin"], input: period,
  handler: async (ctx, i): Promise<ReportTransactions> => {
    type Row = Omit<ReportTransaction, "document" | "customer"> & { ref: string | null; originalRef: string | null; batchNo: number | null };
    const { rows, ...figures } = await unwrap(ctx.db.rpc("list_compliance_transactions", {
      p_brewery: ctx.breweryId, p_jurisdiction: i.jurisdiction, p_start: i.periodStart, p_end: i.periodEnd,
    })) as unknown as Omit<ReportTransactions, "rows"> & { rows: Row[] };
    const references = await movementReferences(ctx, rows.flatMap(row => [row.ref, row.originalRef]));
    return { ...figures, rows: rows.map(({ ref, originalRef, batchNo, ...row }) => {
      // A packaging correction names its own record, so it shows the run it corrects.
      const source = references.get(ref ?? "") ?? references.get(originalRef ?? "");
      return { ...row, document: batchNo ? batNo(batchNo) : source?.ref_label ?? null, customer: source?.customer ?? null };
    }) };
  },
});

export type LossAllocation = {
  id: string; bbl: string; classification: "sample" | "taproom" | "destruction";
  destination_state: string | null; tax_treatment: string | null; created_at: string; created_by: string;
};
/** A generic loss from batch completion, a cellar transfer, or the beer left in its source tank.
 * Non-completion losses post while the batch is open (closed_at null). */
export type LossReview = {
  adjustment_id: string; batch_id: string; batch_no: number; closed_at: string | null; kind: "completion" | "transfer";
  /** The day the loss counts on, and the tank it left. */
  lost_on: string; vessel: string;
  original_bbl: string; recovered_bbl?: string; remaining_bbl: string; allocations: LossAllocation[];
};

defineQuery({
  name: "get_loss_review",
  description: "List generic cellar losses (batch completion, cellar transfer and remaining-tank losses) posted in a period with exact original, recovered through packaging, allocated, and remaining BBL",
  roles: [...ROLES],
  input: z.object({ periodStart: isoDate, periodEnd: isoDate }),
  handler: (ctx, i) => unwrap(ctx.db.rpc("get_loss_review", {
    p_brewery: ctx.breweryId, p_start: i.periodStart, p_end: i.periodEnd,
  })) as Promise<LossReview[]>,
});

defineCommand({
  name: "reattribute_loss",
  description: "Allocate part of a generic cellar loss (batch completion, cellar transfer or remaining-tank loss) to samples, direct cellar Taproom removals, or destruction while preserving the original and exact total; it counts on the day of the loss, or today once a report is filed for a period ending on or after that day; Sample requires a destination state",
  compensation: "Cannot be undone; the allocated barrels stay reclassified.",
  roles: [...ROLES],
  input: z.object({
    adjustmentId: z.string().uuid(),
    bbl: exactPositiveBbl,
    classification: z.enum(["sample", "taproom", "destruction"]),
    destinationState: stateCode.optional(),
  })
    .refine((input) => input.classification !== "sample" || Boolean(input.destinationState), {
      path: ["destinationState"], message: "Sample requires a destination state",
    })
    .refine((input) => input.classification === "sample" || !input.destinationState, {
      path: ["destinationState"], message: "Destination state is only valid for Sample",
    }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("reattribute_loss", {
    p_brewery: ctx.breweryId, p_adjustment: i.adjustmentId, p_bbl: typeof i.bbl === "number" ? String(i.bbl) : i.bbl,
    p_classification: i.classification, p_destination_state: i.destinationState ?? null,
    p_request_id: execution.requestId,
  })),
});

export type ReportingBasisCorrection = { id: string; old_basis: string | null; new_basis: string | null; corrected_by: string; corrected_at: string; reason: string };
export type BasisAmendment = { filing_id: string; correction_id: string; old_figures: Report["figures"]; new_figures: Report["figures"]; correction: ReportingBasisCorrection };
/** What every filing read returns about a filing, besides its figures. */
export type FilingRecord = { id: string; jurisdiction: string; period_start: string; period_end: string; filed_at: string | null; filed_by: string | null; note: string | null; created_at: string; needs_amendment?: boolean; basis_amendments?: Pick<BasisAmendment, "filing_id" | "correction_id" | "correction">[] };
/** One filing in a list: its taxpaid barrels in place of the snapshot; null when nothing was taxpaid. */
export type FilingSummary = FilingRecord & { taxable_bbl: number | null };
/** One filing with the figures as filed, and those of each basis correction since. */
export type Filing = Omit<FilingRecord, "basis_amendments"> & { figures: Report["figures"]; basis_amendments?: BasisAmendment[] };

defineCommand({
  name: "correct_reporting_basis",
  description: "Admin correction after filing: record immutable old/new books-opened basis, actor, time and reason, and flag every affected filed period as needing amendment; original snapshots stay unchanged",
  compensation: "Reverse with correct_reporting_basis and the earlier date; periods it flagged for amendment stay flagged.",
  roles: ["admin"],
  input: z.object({ booksOpenedOn: isoDate.nullable(), expectedBooksOpenedOn: isoDate.nullable(), reason: z.string().trim().min(1).describe("Why the reporting basis is corrected") }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("correct_reporting_basis", {
    p_brewery: ctx.breweryId, p_books_opened_on: i.booksOpenedOn, p_expected_books_opened_on: i.expectedBooksOpenedOn,
    p_reason: i.reason, p_request_id: execution.requestId,
  })),
});

defineQuery({
  name: "list_reporting_basis_corrections",
  description: "Immutable reporting-basis correction history, newest first, including old/new values, actor, time and reason",
  roles: [...ROLES], input: z.object({}),
  handler: (ctx) => completeRows<ReportingBasisCorrection>("Reporting basis history", start => ctx.db.from("reporting_basis_corrections")
    .select("*", { count: "exact" }).eq("brewery_id", ctx.breweryId).order("corrected_at", { ascending: false }).order("id").range(start, start + PAGE_SIZE - 1)),
});

defineCommand({
  name: "file_compliance_report", description: "Generate and save an immutable filed snapshot; refused for imbalance, a negative Begin or End in any package class after rounding to two decimals (even when the figures add up), an overlapping filing, a period not yet over, a period that starts before the books opened, a TTB period that is not exactly one calendar month, quarter, or year. MGR does not transmit the filing; filing takes the cellar workflow lock to wait for packaging closes and books-opened changes, rechecks the date, and fixes that reporting basis after the first filing",
  compensation: "Cannot be undone; a filed report is corrected by amending it outside MGR.",
  roles: [...ROLES],
  // A partial TTB range would claim days of a real period and block its filing (#486).
  input: period.extend({
    note: z.string().optional(),
    expectedVersion: z.string().optional().describe("version from generate_compliance_report; refused when the period's figures have changed since"),
  }).refine(
    (i) => i.jurisdiction !== "TTB" || periodKey(i.periodStart, i.periodEnd) !== null,
    { message: "a TTB filing covers one calendar month, quarter, or year", path: ["periodEnd"] },
  ),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("file_compliance_report", {
    p_brewery: ctx.breweryId, p_jurisdiction: i.jurisdiction, p_start: i.periodStart, p_end: i.periodEnd, p_note: i.note ?? null, p_request_id: execution.requestId,
    p_expected_version: i.expectedVersion,
  })),
});

const FULL_FILING: string = "*, basis_amendments:report_basis_amendments(*, correction:reporting_basis_corrections(*))";
const FILING_SUMMARY: string = "id, jurisdiction, period_start, period_end, filed_at, filed_by, note, created_at, taxable_bbl:figures->removals->taxable, basis_amendments:report_basis_amendments(filing_id, correction_id, correction:reporting_basis_corrections(*))";

const CADENCES: Cadence[] = ["month", "quarter", "year"];

/** The brewery's today and books-opened date, read together. */
async function todayAndBooksOpened(ctx: Ctx) {
  const [today, brewery] = await Promise.all([breweryToday(ctx),
    unwrap(ctx.db.from("breweries").select("books_opened_on").eq("id", ctx.breweryId).single())]);
  return { today, booksOpenedOn: brewery?.books_opened_on ?? null };
}

defineQuery({
  name: "list_compliance_reports", description: "Filed snapshots, newest period first, optionally one jurisdiction and exact period, or all snapshots overlapping a complete period when overlapping is true, plus the brewery's today and books-opened date; only one exact period (periodStart and periodEnd without overlapping) returns its figures, every other list returns taxable_bbl instead; activity for displayed periods is list_compliance_active_periods",
  roles: [...ROLES], input: period.partial().extend({
    overlapping: z.boolean().optional().describe("Return snapshots sharing any day with periodStart through periodEnd; requires both dates"),
  }).refine(i => !i.overlapping || Boolean(i.periodStart && i.periodEnd), {
    message: "overlapping snapshots require both period dates", path: ["overlapping"],
  }),
  handler: async (ctx, i) => {
    // A snapshot holds every transaction of its period, so a list of filings leaves the snapshots in the database (#2711).
    const onePeriod = i.periodStart && i.periodEnd && !i.overlapping;
    let q = ctx.db.from("report_filings").select(onePeriod ? FULL_FILING : FILING_SUMMARY)
      .eq("brewery_id", ctx.breweryId).order("period_start", { ascending: false }).order("jurisdiction");
    if (i.jurisdiction) q = q.eq("jurisdiction", i.jurisdiction);
    if (i.overlapping) {
      q = q.lte("period_start", i.periodEnd!).gte("period_end", i.periodStart!);
    } else {
      if (i.periodStart) q = q.eq("period_start", i.periodStart);
      if (i.periodEnd) q = q.eq("period_end", i.periodEnd);
    }
    const [filings, dates] = await Promise.all([rows<FilingSummary | Filing>(q), todayAndBooksOpened(ctx)]);
    return {
      filings: filings.map(filing => {
        const affected = (filing.basis_amendments ?? []).sort((a, b) => b.correction.corrected_at.localeCompare(a.correction.corrected_at));
        return { ...filing, needs_amendment: affected.length > 0, basis_amendments: affected };
      }),
      ...dates,
    };
  },
});

// Its own query because the activity scan is the slowest compliance read, and
// only the Compliance list needs it; Settings and a period page do not (#1491).
defineQuery({
  name: "list_compliance_active_periods", description: "The keys of the requested month, quarter and year periods holding any row the period report reads (a finished-goods movement, brew turn, cellar removal or invoice line); an inspected period not listed has no activity. Omit periods to inspect recent periods of every cadence",
  roles: [...ROLES], input: z.object({
    periods: z.array(z.string().refine(key => periodRange(key) !== null, "Use a calendar month, quarter or year key")).optional()
      .describe("The displayed period keys to inspect, including older unfiled periods; an empty list scans nothing"),
  }),
  handler: async (ctx, i) => {
    const { today, booksOpenedOn } = await todayAndBooksOpened(ctx);
    const keys = i.periods ?? CADENCES.flatMap((cadence) => recentPeriods(today, cadence, booksOpenedOn));
    const periods = [...new Set(keys)].map((key) => ({ key, ...periodRange(key)! })).filter(p => p.periodStart <= today);
    if (periods.length === 0) return [];
    const start = periods.reduce((day, p) => p.periodStart < day ? p.periodStart : day, today);
    const end = periods.reduce((day, p) => p.periodEnd > day ? p.periodEnd : day, periods[0].periodEnd);
    // The function returns '{}', never null, for a range with no activity.
    const months = await unwrap(ctx.db.rpc("list_compliance_active_months", {
      p_brewery: ctx.breweryId, p_start: start, p_end: end < today ? end : today,
    })) as string[];
    return periods.filter((p) => months.some((m) => m >= p.periodStart && m <= p.periodEnd)).map((p) => p.key);
  },
});

export type LotRowOut = { id: string; code: string; packaged_on: string; brands: { name: string } | null };

defineQuery({
  name: "list_lots", description: "Finished-goods lots matching a lot code or beer name, newest packaged first and at most 50, as the entry to a lot trace",
  roles: [...ROLES],
  input: z.object({ q: z.string().trim().max(100).optional().describe("Only lots whose code or beer name contains this text, ignoring case") }),
  handler: async (ctx, i) => {
    const query = (select: string) => ctx.db.from("lots").select(select).eq("brewery_id", ctx.breweryId)
      .order("packaged_on", { ascending: false }).order("id").limit(50);
    if (!i.q) return rows<LotRowOut>(query("id, code, packaged_on, brands(name)"));
    const pattern = escapeRegex(i.q);
    const [byCode, byBeer] = await Promise.all([
      rows<LotRowOut>(query("id, code, packaged_on, brands(name)").regexIMatch("code", pattern)),
      rows<LotRowOut>(query("id, code, packaged_on, brands!inner(name)").regexIMatch("brands.name", pattern)),
    ]);
    return [...new Map([...byCode, ...byBeer].map(lot => [lot.id, lot])).values()]
      .sort((a, b) => b.packaged_on.localeCompare(a.packaged_on) || a.id.localeCompare(b.id)).slice(0, 50);
  },
});

type TraceBatch = { id: string; batch_no: number | null; brewed_on: string | null };
type LotRow = {
  id: string; code: string; packaged_on: string; best_by: string | null; brands: { name: string } | null;
  packaging_runs: { id: string; run_no: number | null; bbl_drawn: number | null; vessel_occupancies: { vessels: { name: string } | null; batches: TraceBatch | null } | null; batches: TraceBatch | null } | null;
};
type LotMovement = { id: string; type: string; qty: number; bbl: number; sku_id: string; bin_id: string; ref: string | null; source_movement_id: string | null; compensates_id: string | null; created_at: string; occurred_on: string; skus: { name: string } | null; bins: { name: string } | null; locations: { name: string } | null };

defineQuery({
  name: "trace_lot", description: "One finished-goods lot: its packaging run, member batches and recorded transfers before packaging, unreconciled ingredient turns in those batches, every ledger movement that names the lot, and units still on hand; membership is not a proportional share",
  roles: [...ROLES],
  input: z.object({ lotId: z.string().uuid().describe("The finished-goods lot to trace") }),
  handler: async (ctx, i) => {
    // All four reads need only the lot id, so they start together (#1491).
    const [lot, sources, movements, ingredients] = await Promise.all([
      unwrap(ctx.db.from("lots")
        .select("id, code, packaged_on, best_by, brands(name), packaging_runs(id, run_no, bbl_drawn, vessel_occupancies(vessels(name), batches(id, batch_no, brewed_on)), batches(id, batch_no, brewed_on))")
        .eq("id", i.lotId).eq("brewery_id", ctx.breweryId).single()) as unknown as Promise<LotRow>,
      unwrap(ctx.db.rpc("trace_lot_sources", { p_brewery: ctx.breweryId, p_lot: i.lotId })) as unknown as Promise<LotTraceSources>,
      completeRows("Lot trace", start => ctx.db.from("inventory_movements").select("id,type,qty,bbl,sku_id,bin_id,ref,source_movement_id,compensates_id,created_at,occurred_on,skus(name),bins(name),locations(name)", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).eq("lot_id", i.lotId).order("created_at").order("id").range(start, start + PAGE_SIZE - 1)) as unknown as Promise<LotMovement[]>,
      unwrap(ctx.db.rpc("trace_lot_ingredients", { p_brewery: ctx.breweryId, p_lot: i.lotId })),
    ]);
    const orderIds = [...new Set(movements.filter(m => m.type === "sale_removal" && m.ref).map(m => m.ref!))];
    const [recipients, references] = await Promise.all([
      recipientsFor(ctx, orderIds),
      movementReferences(ctx, movements.map(movement => movement.ref)),
    ]);
    const run = lot.packaging_runs;
    const occ = run?.vessel_occupancies;
    const moves = movements.map((m) => {
      const reference = references.get(m.ref ?? "");
      return {
        id: m.id, type: m.type, qty: Number(m.qty), bbl: Number(m.bbl),
        sku_id: m.sku_id, bin_id: m.bin_id, bin: m.bins?.name ?? "",
        ref: m.ref, ref_label: reference?.ref_label ?? null, ref_kind: reference?.ref_kind ?? null,
        source_movement_id: m.source_movement_id, compensates_id: m.compensates_id, created_at: m.created_at, occurred_on: m.occurred_on,
        sku: m.skus?.name ?? "", location: m.locations?.name ?? "",
      };
    });
    const balances = new Map<string, { sku_id: string; sku: string; bin_id: string; bin: string; location: string; qty: number; bbl: number }>();
    for (const m of moves) {
      const key = `${m.sku_id}:${m.bin_id}`;
      const b = balances.get(key) ?? { sku_id: m.sku_id, sku: m.sku, bin_id: m.bin_id, bin: m.bin, location: m.location, qty: 0, bbl: 0 };
      b.qty += m.qty; b.bbl += m.bbl; balances.set(key, b);
    }
    return {
      lot: { id: lot.id, code: lot.code, brand: lot.brands?.name ?? "", packaged_on: lot.packaged_on, best_by: lot.best_by },
      run: run ? { id: run.id, run_no: run.run_no, bbl_drawn: run.bbl_drawn, vessel: occ?.vessels?.name ?? "" } : null,
      // A historical run has no tank; it names its batch directly (historical-packaging.md).
      batch: occ?.batches ?? run?.batches ?? null,
      ...sources,
      ingredients,
      movements: moves,
      balances: [...balances.values()], on_hand_bbl: moves.reduce((n, m) => n + m.bbl, 0), recipients,
      // Compatibility only when all units are the same SKU; never sum package units.
      on_hand: new Set(moves.map(m => m.sku_id)).size <= 1 ? moves.reduce((n, m) => n + m.qty, 0) : null,
      warning: "Stock recorded without this lot code is not traced here.",
    };
  },
});


defineQuery({
  name: "trace_material_lot",
  description: "One ingredient or packaging-material lot: effective consumption in batches and runs, every affected tank through splits and time-specific transfers (including emptied tanks awaiting packaging counts), finished lots with beer names through recorded blend lineage, actual shipment recipients with dated SKU shipments and linked returns, and remaining recorded material; corrections reverse prior usage. Brewery-wide pending brew turns flag unknown use without assigning this material lot or inferring recipients",
  roles: [...ROLES],
  input: z.object({ materialLotId: z.string().uuid() }),
  handler: async (ctx, input) => {
    const trace = await unwrap(ctx.db.rpc("trace_material_lot", { p_brewery: ctx.breweryId, p_material_lot: input.materialLotId })) as unknown as Omit<MaterialLotTraceSnapshot, "lots" | "movements" | "recipients"> & {
      lots: Omit<MaterialLotTraceSnapshot["lots"][number], "brand">[]; order_ids: string[];
    };
    const { order_ids, ...snapshot } = trace;
    const lotIds = snapshot.lots.map(lot => lot.id);
    const [recipients, lots, movements] = await Promise.all([
      recipientsFor(ctx, order_ids),
      inChunks(lotIds, chunk => completeRows("Recall finished lots", start => ctx.db.from("lots")
        .select("id, brands(name)", { count: "exact" }).eq("brewery_id", ctx.breweryId)
        .in("id", chunk).order("id").range(start, start + PAGE_SIZE - 1))),
      inChunks(lotIds, chunk => completeRows("Recall shipments", start => ctx.db.from("inventory_movements")
        .select("id, type, qty, ref, source_movement_id, occurred_on, skus(name), lots(code)", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).in("lot_id", chunk).in("type", ["sale_removal", "return_in"])
        .order("occurred_on").order("id").range(start, start + PAGE_SIZE - 1))),
    ]);
    const byId = new Map(lots.map(lot => [lot.id, lot]));
    return {
      ...snapshot,
      lots: snapshot.lots.map(lot => ({ ...lot, brand: byId.get(lot.id)!.brands!.name })),
      movements: movements.map(m => ({
        id: m.id, type: m.type, qty: Number(m.qty), ref: m.ref, source_movement_id: m.source_movement_id,
        occurred_on: m.occurred_on, sku: m.skus!.name, lot_code: m.lots!.code,
      })),
      recipients,
      warning: "Only recorded material identities and effective consumption are traced. Historical untracked stock cannot be assigned to a lot; recorded blend membership is not a proportional share.",
    };
  },
});
