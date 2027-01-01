import { readFileSync } from "node:fs";
import { type ReactNode } from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MonthlyComplianceView, PeriodBeforeBooksView } from "../components/mgr/views/monthly-compliance";
import { DestinationStateExport } from "../components/mgr/views/destination-state-export";
import { monthlyComplianceAmended, monthlyComplianceAugust, monthlyComplianceSeptember, monthlyComplianceUnbalanced } from "./fixtures/monthly-compliance";
import { beforeBooksState, toMonthlyComplianceViewProps } from "../lib/mgr/monthly-compliance-view";
import { helpTexts } from "./help-texts";

const htmlOf = (node: ReactNode) => renderToStaticMarkup(createElement("div", null, node));
const BEFORE_BOOKS_REASON = "MGR reports from the first full period that starts on or after that day, so this period cannot be reported in MGR.";

describe("compliance period status (#1310)", () => {
  it.each([
    ["2026-08-01", "2026-08-31", "Past"],
    ["2026-09-01", "2026-09-30", "Current"],
    ["2026-10-01", "2026-10-31", "Upcoming"],
    ["2026-07-01", "2026-09-30", "Current"],
    ["2025-01-01", "2025-12-31", "Past"],
    ["2030-01-01", "2030-12-31", "Upcoming"],
  ])("labels %s through %s as %s independently of report balance", (periodStart, periodEnd, status) => {
    const report = { figures: { ...monthlyComplianceAugust.report.figures, periodStart, periodEnd, inProcessAsOf: status === "Past" ? periodEnd : undefined }, warnings: [] };
    const model = toMonthlyComplianceViewProps({ ...monthlyComplianceAugust, today: "2026-09-30", report });
    expect(model.periodStatus).toBe(status);
    const html = htmlOf(createElement(MonthlyComplianceView, { model }));
    expect(html).toContain(`>${status}</span>`);
    expect(html).toContain("Live figures");
    expect(helpTexts(createElement(MonthlyComplianceView, { model }))["generated figures"]).toContain("not a saved filing");
    if (status !== "Past") {
      expect(html).not.toContain("Save filed snapshot");
    }
    if (status === "Upcoming") expect(html).toContain("This period has not started");
  });

  it("does not relabel an unbalanced past report as current or replace a filed snapshot", () => {
    const model = toMonthlyComplianceViewProps(monthlyComplianceUnbalanced);
    expect(model.periodStatus).toBe("Past");
    const html = htmlOf(createElement(MonthlyComplianceView, { model }));
    expect(html).toContain(">Past</span>");
    expect(html).toContain("Blocking warnings");
    const filed = htmlOf(createElement(MonthlyComplianceView, { model: toMonthlyComplianceViewProps(monthlyComplianceAmended) }));
    expect(filed).toContain("Filed Sep 2, 2026");
    expect(helpTexts(createElement(MonthlyComplianceView, { model: toMonthlyComplianceViewProps(monthlyComplianceAmended) }))).not.toHaveProperty("generated figures");
    expect(filed).not.toContain("Save filed snapshot");
  });

  it("says when a reattribution counts, for an unfiled and a filed period", () => {
    const html = (snapshot: typeof monthlyComplianceAugust) => htmlOf(createElement(MonthlyComplianceView, { model: toMonthlyComplianceViewProps(snapshot) }));
    expect(html(monthlyComplianceAugust)).toContain("A reattribution counts on the day of the loss, so the figures below change.");
    expect(html(monthlyComplianceAmended)).toContain("A reattribution saved now counts on the day you save it.");
    expect(html(monthlyComplianceAmended)).not.toContain("the figures below change");
  });

  it.each([monthlyComplianceAugust, monthlyComplianceAmended])("keeps explanations in heading help, but filing cautions visible", (snapshot) => {
    const node = createElement(MonthlyComplianceView, { model: toMonthlyComplianceViewProps(snapshot) });
    const html = htmlOf(node);
    const help = helpTexts(node);
    expect(help["cellar losses"]).toContain("Losses recorded when a batch completed");
    expect(help["package-class balances"]).toContain("Begin + In − Out = End");
    expect(help["Destination-state totals"]).toContain("State taxes and state filing forms are done outside MGR.");
    expect(html).not.toContain("Every package class balances:");
    expect(html).not.toContain("Beer moves and beer sales count on their own dates.");
    expect(html).not.toContain("Losses recorded when a batch completed");
    expect(html).toContain("MGR does not file with TTB or the state.");
    expect(html).toContain("Do not add it again.");
  });

  it("explains an empty state export and disables its download", () => {
    const report = { figures: { ...monthlyComplianceAugust.report.figures, stateTransactions: [] }, warnings: [] };
    const model = toMonthlyComplianceViewProps({ ...monthlyComplianceAugust, report });
    const html = htmlOf(createElement(MonthlyComplianceView, { model }));
    expect(html).toContain("No transactions in this period. Nothing to export.");
    // No state rows: no column headers over an empty body.
    expect(html).not.toContain("Removed (bbl)");
    expect(htmlOf(createElement(MonthlyComplianceView, { model: toMonthlyComplianceViewProps(monthlyComplianceAugust) }))).toContain("Removed (bbl)");
    expect(html.match(/<button[^>]*>Export state transactions<\/button>/)?.[0]).toContain('disabled=""');
    const exportButton = DestinationStateExport(model.stateExport!).props.children[1];
    expect(exportButton.props.disabled).toBe(true);
    expect(exportButton.props.onClick).toBeUndefined();
    const populated = toMonthlyComplianceViewProps(monthlyComplianceAugust);
    const populatedButton = DestinationStateExport(populated.stateExport!).props.children[1];
    expect(populatedButton.props.disabled).toBe(false);
    expect(populatedButton.props.onClick).toBeTypeOf("function");
  });
});

describe("Monthly compliance view", () => {
  it("explains a period that starts before the books opened instead of failing (#987)", () => {
    expect(beforeBooksState("2026-10-15", true, "2026-10-20")).toEqual({
      title: "Books opened Oct 15, 2026",
      detail: BEFORE_BOOKS_REASON,
      action: { label: "Open Settings", href: "/settings/brewery" },
    });
    const admin = htmlOf(createElement(PeriodBeforeBooksView, { title: "October 2026", state: beforeBooksState("2026-10-15", true, "2026-10-20"), backHref: "/compliance" }));
    expect(admin).toMatch(/href="\/settings\/brewery"[^>]*>Open Settings/);
    expect(admin).toMatch(/Oct 15, 2026/);
  });

  it("gives Sales no Settings button, which would land on No access (#987 review)", () => {
    const sales = htmlOf(createElement(PeriodBeforeBooksView, { title: "October 2026", state: beforeBooksState("2026-10-15", false, "2026-10-20"), backHref: "/compliance" }));
    expect(sales).toContain("Books opened Oct 15, 2026");
    // The reason the period has no report, not only the date.
    expect(sales).toContain(BEFORE_BOOKS_REASON);
    expect(sales).not.toContain("Open Settings");
    expect(sales).not.toContain("/settings");
  });

  it("says the books open, not opened, while that day is still ahead (#1496)", () => {
    expect(beforeBooksState("2026-11-01", false, "2026-10-26").title).toBe("Books open Nov 1, 2026");
  });


  it("shows beer produced and what else is in In and Out, and leaves them off a snapshot saved without them", () => {
    const rows = toMonthlyComplianceViewProps(monthlyComplianceAugust).formFigures.map(row => [row.title, row.bbl]);
    expect(rows).toEqual([["Beer produced", "52.00 bbl"], ["Returned to brewery", "0.00 bbl"], ["Count overage", "0.00 bbl"], ["Opening stock entered", "0.00 bbl"], ["Count shortage", "0.30 bbl"]]);
    const html = htmlOf(createElement(MonthlyComplianceView, { model: toMonthlyComplianceViewProps(monthlyComplianceAugust) }));
    for (const [title, bbl] of rows) expect(html).toMatch(new RegExp(`>${title}<.*?>${bbl}<`));

    // A snapshot filed before these figures existed has no value for them; zero would be a claim.
    const figures = { ...monthlyComplianceAugust.report.figures, beerProduced: undefined, returnedToBrewery: undefined, countOverage: undefined, openingStock: undefined, countShortage: undefined };
    const older = toMonthlyComplianceViewProps({ ...monthlyComplianceAugust, report: { figures, warnings: [] } });
    expect(older.formFigures).toEqual([]);
  });

  it("dates the filing by the brewery's day, not filed_at's UTC prefix (#991)", () => {
    const model = toMonthlyComplianceViewProps({ ...monthlyComplianceAmended, timeZone: "America/New_York", filing: { ...monthlyComplianceAmended.filing!, filed_at: "2026-09-03T02:00:00Z" } });
    expect(model.filing?.date).toBe("Sep 2, 2026");
  });

  it("draws the period in progress: reviewable, a when-to-record line replaces Save (#579, #1143)", () => {
    const model = toMonthlyComplianceViewProps(monthlyComplianceSeptember);
    expect(model.periodStatus).toBe("Current");
    const html = htmlOf(createElement(MonthlyComplianceView, { model }));
    expect(html).toMatch(/September 2026/);
    expect(html).toMatch(/You can record the filing after September 2026 ends/);
    expect(html).not.toMatch(/Save filed snapshot/);
  });

  it("says before Save that MGR does not file with TTB, in plain sentence-case copy (#1143)", () => {
    const html = htmlOf(createElement(MonthlyComplianceView, { model: toMonthlyComplianceViewProps(monthlyComplianceAugust) }));
    const notice = html.indexOf("MGR does not file with TTB");
    expect(notice).toBeGreaterThan(-1);
    expect(notice).toBeLessThan(html.indexOf("Save filed snapshot"));
    expect(html).not.toMatch(/auto-reconciled|immutable|transmit|\bfacts\b|outward|removal category|allocations change/i);
    for (const header of ["Class", "Begin", "In", "Out", "End", "State", "Removed (bbl)", "Returned (bbl)", "Adjustments (bbl)", "Net (bbl)", "Sales", "Credits", "Net sales"]) expect(html).toContain(`>${header}</th>`);
    expect(toMonthlyComplianceViewProps(monthlyComplianceAugust).lines.map((line) => line[0])).toEqual(["Kegs", "Cans", "Bottles"]);
  });

  // Eight columns do not fit a phone: there each state is a card of labeled
  // figures, and the table shows from md up (RecordTable).
  it("draws destination-state totals as labeled cards on a phone", () => {
    const html = htmlOf(createElement(MonthlyComplianceView, { model: toMonthlyComplianceViewProps(monthlyComplianceAugust) }));
    for (const header of ["Removed (bbl)", "Net (bbl)", "Net sales"]) expect(html).toMatch(new RegExp(`<dt[^>]*>${header.replace(/[()]/g, "\\$&")}</dt>`));
    expect(html).toMatch(/<span class="[^"]*font-medium[^"]*">PA<\/span>/);
  });

  it("names why Save is off beside it, in the same words as the step 2 notes (#1143, #1122)", () => {
    expect(toMonthlyComplianceViewProps(monthlyComplianceAugust).fileReason).toBeNull();
    const model = toMonthlyComplianceViewProps(monthlyComplianceUnbalanced);
    // The non-blocking Unassigned note stays in step 2 and out of the reason.
    expect(model.warnings).toEqual([
      "Kegs do not balance.",
      "Keg swap movements have no report column.",
      "Some transactions have no recorded destination. Check the Unassigned row; MGR does not guess a state.",
    ]);
    expect(model.fileReason).toBe("Save is off: Kegs do not balance. Keg swap movements have no report column.");
    const html = htmlOf(createElement(MonthlyComplianceView, { model }));
    expect(html).not.toMatch(/\bfacts\b|does not balance|unclassified/);
    const save = html.match(/<button[^>]*>Save filed snapshot<\/button>/)?.[0] ?? "";
    expect(save).toMatch(/\sdisabled=""/);
    const describedBy = save.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(html).toContain(`<p id="${describedBy}" class="text-sm text-muted-foreground md:self-center">${model.fileReason}</p>`);
  });

  it.each(["keg", "can", "bottle"] as const)("names negative %s stock and both possible causes in live figures and stored amendments", (packageType) => {
    for (const edge of ["begin", "end"] as const) {
      const figures = {
        ...monthlyComplianceAugust.report.figures, balances: false,
        lines: monthlyComplianceAugust.report.figures.lines.map(line => line.class === packageType
          ? { ...line, begin: edge === "begin" ? -1 : 0, in: edge === "begin" ? 2 : 0, out: edge === "end" ? 1 : 0, end: edge === "end" ? -1 : 1 }
          : line),
      };
      const live = toMonthlyComplianceViewProps({
        ...monthlyComplianceAugust, report: { figures, warnings: [`${packageType} has negative stock`] },
      });
      const liveHtml = htmlOf(createElement(MonthlyComplianceView, { model: live }));
      expect(liveHtml).toContain(">Blocking warnings</span>");
      expect(liveHtml).not.toContain("Does not balance");
      expect(liveHtml).toContain("Check opening stock and source records for missing beer.");
      expect(liveHtml).toContain("Beer entered before Books opened on is not counted");
      expect(live.fileReason).toContain("Correct reporting basis after a filing");
      const filing = monthlyComplianceAmended.filing!;
      const amended = toMonthlyComplianceViewProps({
        ...monthlyComplianceAmended,
        filing: { ...filing, basis_amendments: filing.basis_amendments!.map(row => ({ ...row, new_figures: figures })) },
      });
      const amendedHtml = htmlOf(createElement(MonthlyComplianceView, { model: amended }));
      expect(amendedHtml).toContain(`${{ keg: "Kegs", can: "Cans", bottle: "Bottles" }[packageType]} show less than zero stock.`);
      expect(amendedHtml).toContain("Check opening stock and source records for missing beer.");
      expect(amendedHtml).toContain("Books opened on");
      expect(amendedHtml).toContain("Correct reporting basis after a filing");
      expect(amendedHtml).not.toContain("The corrected figures do not balance");
      expect(amended.lines).toEqual(toMonthlyComplianceViewProps(monthlyComplianceAmended).lines);
      expect(amendedHtml).not.toContain("Save filed snapshot");
    }
  });

  it("still names a non-stock amendment imbalance as a source-record problem", () => {
    const filing = monthlyComplianceAmended.filing!;
    const model = toMonthlyComplianceViewProps({
      ...monthlyComplianceAmended,
      filing: { ...filing, basis_amendments: filing.basis_amendments!.map(row => ({
        ...row, new_figures: { ...row.new_figures, balances: false },
      })) },
    });
    expect(htmlOf(createElement(MonthlyComplianceView, { model }))).toContain("The corrected figures do not balance. Resolve the source records");
  });

  it("passes an unknown server warning through unchanged and still withholds Save", () => {
    const report = { figures: { ...monthlyComplianceAugust.report.figures, balances: false }, warnings: ["something new"] };
    const model = toMonthlyComplianceViewProps({ ...monthlyComplianceAugust, report });
    expect(model.warnings).toEqual(["something new"]);
    expect(model.fileReason).toBe("Save is off: something new");
  });

  it("keeps a filed snapshot read-only even when its filing date is unknown", () => {
    const snapshot = { ...monthlyComplianceAmended, filing: { ...monthlyComplianceAmended.filing!, filed_at: null } };
    const model = toMonthlyComplianceViewProps(snapshot);
    const html = htmlOf(createElement(MonthlyComplianceView, { model }));
    expect(html).toContain("Review original filed figures");
    expect(html).toContain("Snapshot saved");
    expect(html).not.toContain("Save filed snapshot");
    expect(helpTexts(createElement(MonthlyComplianceView, { model }))).not.toHaveProperty("generated figures");
  });

  it.each([
    [[], "All of this loss was packaged later. Nothing is left to reattribute."],
    [monthlyComplianceAugust.losses[0].allocations, "All of this loss was packaged later or reattributed. Existing allocations stay in history."],
  ])("does not call packaged beer reattributed (%#)", (allocations, reason) => {
    const loss = { ...monthlyComplianceAugust.losses[0], recovered_bbl: "0.03741935", remaining_bbl: "0.00000000", allocations };
    expect(toMonthlyComplianceViewProps({ ...monthlyComplianceAugust, losses: [loss] }).losses[0].reason).toBe(reason);
  });

  it("explains a fully reattributed loss and disables its inventory action", () => {
    const loss = { ...monthlyComplianceAugust.losses[0], remaining_bbl: "0.00000000" };
    const model = toMonthlyComplianceViewProps({ ...monthlyComplianceAugust, losses: [loss] });
    const html = htmlOf(createElement(MonthlyComplianceView, { model }));
    expect(html).toContain("All of this loss has already been reattributed.");
    expect(html.match(/<button[^>]*>Reattribute loss<\/button>/)?.[0]).toContain('disabled=""');
  });

  it("on a filed period says the snapshot is the record, not to record it again (#1143)", () => {
    const html = htmlOf(createElement(MonthlyComplianceView, { model: toMonthlyComplianceViewProps(monthlyComplianceAmended) }));
    expect(html).toContain("MGR does not file with TTB or the state. This snapshot records the figures as filed.");
    expect(html).not.toMatch(/then record the filing here/);
    expect(html).toContain(">Needs amendment</span>");
    expect(html).not.toContain(">Done</span>");
  });

  it("keeps fixture actions inert and supports null live actions", () => {
    const model = toMonthlyComplianceViewProps(monthlyComplianceAugust);
    const fixture = htmlOf(createElement(MonthlyComplianceView, { model }));
    expect(fixture).not.toMatch(/href="\/compliance/);
    expect(fixture).toMatch(/0\.05741935 bbl/);
    expect(fixture).toMatch(/Destination PA · reattributed earlier/);
    expect(fixture).toMatch(/recorded 0\.05741935 bbl · 0\.03741935 bbl left to reattribute/);
    expect(fixture).not.toMatch(/generic|prior allocation|Frozen|non-additive/);
    expect(htmlOf(createElement(MonthlyComplianceView, { model, lossAction: () => null, fileAction: null }))).not.toMatch(/Reattribute loss|Save filed snapshot/);
  });

  it("names which loss each review row is, since a batch can have several (#485)", () => {
    const [completion] = monthlyComplianceAugust.losses;
    const model = toMonthlyComplianceViewProps({ ...monthlyComplianceAugust, losses: [completion, { ...completion, adjustment_id: "loss-transfer", kind: "transfer", closed_at: null }] });
    expect(model.losses.map((loss) => loss.title)).toEqual(["B-1042 · completion loss", "B-1042 · transfer loss"]);
  });

  it("tells two losses of one batch apart by tank and day (#2741)", () => {
    const loss = { ...monthlyComplianceAugust.losses[0], kind: "transfer" as const, original_bbl: "0.50000000", remaining_bbl: "0.50000000", allocations: [] };
    const model = toMonthlyComplianceViewProps({ ...monthlyComplianceAugust, losses: [{ ...loss, vessel: "FV2", lost_on: "2026-08-25" }, { ...loss, vessel: "BBT1", lost_on: "2026-08-27" }] });
    expect(model.losses.map(({ title, detail }) => `${title} | ${detail}`)).toEqual([
      "B-1042 · transfer loss | From FV2 · Aug 25, 2026 · recorded 0.5 bbl · 0.5 bbl left to reattribute",
      "B-1042 · transfer loss | From BBT1 · Aug 27, 2026 · recorded 0.5 bbl · 0.5 bbl left to reattribute",
    ]);
  });

  it("shows who recorded a filing, its note, and who corrected its basis (#2740)", () => {
    const filing = { ...monthlyComplianceAmended.filing!, filed_by: "user-dana", note: " Filed on Pay.gov, tracking 0042 " };
    const corrector = filing.basis_amendments![0].correction.corrected_by;
    const draw = (snapshot: Partial<typeof monthlyComplianceAmended>) => {
      const model = toMonthlyComplianceViewProps({ ...monthlyComplianceAmended, filing, ...snapshot });
      return { model, html: htmlOf(createElement(MonthlyComplianceView, { model })) };
    };
    const known = draw({ names: new Map([["user-dana", "Dana <dana@example.com>"], [corrector, "Sam <sam@example.com>"]]) });
    expect(known.model.filing).toMatchObject({ by: "Dana <dana@example.com>", note: "Filed on Pay.gov, tracking 0042" });
    expect(known.html).toMatch(/Recorded by.*Dana &lt;dana@example\.com&gt;.*Note.*Filed on Pay\.gov, tracking 0042/);
    expect(known.html).toContain("Actor Sam &lt;sam@example.com&gt;");
    expect(known.html).not.toContain(corrector);
    // Someone who has left the team has no name here, and a filing saved without a note shows no empty field.
    const left = draw({ filing: { ...filing, note: "" }, names: new Map() });
    expect(left.html).toContain("Snapshot saved Sep 2, 2026");
    expect(left.html).not.toContain("Recorded by");
    expect(left.html).not.toContain(">Note<");
    expect(left.html).toContain("Actor Former team member");
  });

  it.each([["an ended", "2026-09-15"], ["a current", "2026-08-15"]])("does not tell the reader to file %s period that another filing covers (#2739)", (_, today) => {
    const quarter = { ...monthlyComplianceAmended.filing!, period_start: "2026-07-01", period_end: "2026-09-30" };
    const model = toMonthlyComplianceViewProps({ ...monthlyComplianceAugust, today, filings: [quarter] });
    const html = htmlOf(createElement(MonthlyComplianceView, { model }));
    expect(html).toContain("MGR does not file with TTB or the state.");
    expect(html).not.toMatch(/File your report there yourself|You can record the filing after/);
    expect(html).toContain("Save is off: A filed snapshot already covers Q3 2026.");
  });

  it("the live route mounts the shared view and slots both mutation controls", () => {
    const page = readFileSync("app/(app)/compliance/[period]/page.tsx", "utf8");
    expect(page).toMatch(/from "@\/components\/mgr\/views\/monthly-compliance"/);
    expect(page).toMatch(/<MonthlyComplianceView\b/);
    expect(page).toMatch(/<LossReviewForm\b/);
    expect(page).toMatch(/<FileButton\b/);
    // Save names the figures on the page, so changed ones are refused (#2738).
    expect(page).toMatch(/expectedVersion=\{report\.version\}/);
    // The transactions download is an Admin's (#2527); Sales opens the same page without it.
    expect(page).toMatch(/isAdmin && <TransactionsButton\b/);
    expect(page).not.toMatch(/\bE\./);
  });
});

it("puts the transactions download beside the state export, once, and not on a corrected report's figures (#2527)", () => {
  const draw = (snapshot: typeof monthlyComplianceAugust, transactionsExport?: ReactNode) =>
    htmlOf(createElement(MonthlyComplianceView, { model: toMonthlyComplianceViewProps(snapshot), transactionsExport }));
  const button = createElement("button", null, "Export report transactions");
  expect(draw(monthlyComplianceAugust)).not.toContain("Export report transactions");
  const live = draw(monthlyComplianceAugust, button);
  expect(live.indexOf("Export report transactions")).toBeGreaterThan(live.indexOf("Export state transactions"));
  expect(live.indexOf("Export report transactions")).toBeLessThan(live.indexOf("3 · Record the filing"));
  expect(draw(monthlyComplianceAmended, button).match(/Export report transactions/g)).toHaveLength(1);
  // An older snapshot has no state transactions of its own, but its report still has rows behind it.
  const legacy = { ...monthlyComplianceAugust, report: { ...monthlyComplianceAugust.report, figures: { ...monthlyComplianceAugust.report.figures, stateTransactions: undefined } } };
  expect(draw(legacy, button)).toContain("Export report transactions");
});

it("exports the same retained facts and never invents an export for an older filing", () => {
  const model = toMonthlyComplianceViewProps(monthlyComplianceAugust);
  expect(model.stateExport?.facts.map(row => row.sourceId)).toContain("shipment-PA");
  expect(model.stateRows.find(row => row[0] === "PA")?.at(-1)).toBe("$24,600.00");
  const legacy = { ...monthlyComplianceAugust, report: { ...monthlyComplianceAugust.report, figures: { ...monthlyComplianceAugust.report.figures, stateTransactions: undefined } } };
  expect(toMonthlyComplianceViewProps(legacy).stateExport).toBeUndefined();
  expect(htmlOf(createElement(MonthlyComplianceView, { model }))).toContain("Export state transactions");
});
