// tests/proposal-view.test.ts — what a person sees when approving an agent's change.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProposalCard, ProposalView } from "@/components/mgr/views/proposal";
import { ProposalsView } from "@/components/mgr/views/proposals";
import { proposalEdits, proposalsNotice, toProposalViewProps } from "@/lib/mgr/proposal-view";

const proposal = {
  agentName: "Claude", command: "create_bin", description: "Add a bin to a location", undo: "Reverse with delete_bin while it is empty.",
  timeZone: "America/New_York",
  status: "pending", failure: null, rows: [{ field: "name", meaning: "The bin's name.", value: "Cooler A" }],
};

describe("when a change was proposed (#1966)", () => {
  const model = toProposalViewProps({ ...proposal, proposed: { at: "2026-12-11T20:14:00Z", today: "2026-12-12" } });

  it("uses Today only on the brewery's current day, even across UTC midnight", () => {
    const proposed = { at: "2026-12-12T01:14:00Z", today: "2026-12-11" };
    expect(toProposalViewProps({ ...proposal, proposed }).proposed).toBe("Today at 8:14 PM");
    expect(toProposalViewProps({ ...proposal, proposed: { ...proposed, today: "2026-12-12" } }).proposed).toBe("Dec 11, 2026, 8:14 PM");
  });

  it("reads the proposal's creation time in the brewery's zone", () => {
    expect(model.proposed).toBe("Dec 11, 2026, 3:14 PM");
    expect(toProposalViewProps(proposal).proposed).toBeUndefined();
  });

  it("shows on each card of Changes to approve and on Review change", () => {
    expect(renderToStaticMarkup(createElement(ProposalsView, { rows: [{ id: "p", model }] }))).toContain("From Claude · Dec 11, 2026, 3:14 PM");
    expect(renderToStaticMarkup(createElement(ProposalView, { model }))).toContain("Proposed by Claude · Dec 11, 2026, 3:14 PM");
  });
});

describe("changes that expired undecided", () => {
  const row = (id: string, status: string) => ({ id, model: toProposalViewProps({ ...proposal, status, slackChannel: "C0123456789", slackThreadTs: "1700000000.000006" }) });
  const page = (rows: ReturnType<typeof row>[], expired: ReturnType<typeof row>[]) =>
    renderToStaticMarkup(createElement(ProposalsView, { rows, expired, decide: () => "LIVE DECISION" }));

  it("lists them under Expired with their Slack thread and no decision", () => {
    const html = page([row("a", "pending")], [row("b", "expired")]);
    const [waiting, expired] = html.split("Expired</h2>");
    expect(waiting).toContain("LIVE DECISION");
    expect(expired).toContain("View Slack thread");
    expect(expired).toContain("Ask your agent to propose it again");
    expect(expired).not.toMatch(/LIVE DECISION|Approve|Decline/);
  });

  it("still says when nothing is waiting, and leaves the heading out when nothing expired", () => {
    expect(page([], [row("b", "expired")])).toContain("Nothing is waiting for your approval.");
    expect(page([row("a", "pending")], [])).not.toContain("Expired");
  });

  it.each([
    [[], ""],
    [["pending"], "1 change to approve"],
    [["expired"], "1 change expired"],
    [["expired", "expired"], "2 changes expired"],
    [["pending", "expired", "pending"], "2 changes to approve · 1 expired"],
  ])("counts them on Today: %j", (statuses, text) => {
    expect(proposalsNotice(statuses.map(status => ({ status, slack_requester_name: null })))?.title ?? "").toBe(text);
  });
});

describe("proposal Slack attribution", () => {
  it("credits one linked requester on Today without attributing other people's changes to them", () => {
    const sam = { status: "pending", slack_requester_name: "Sam <sam@mgr.test>" };
    const expired = { ...sam, status: "expired" };
    const unlinked = { status: "pending", slack_requester_name: null };
    expect(proposalsNotice([sam, expired])).toEqual({
      title: "1 change to approve · 1 expired", source: "Proposed by Sam via Slack", waiting: true,
    });
    expect(proposalsNotice([expired])?.waiting).toBe(false);
    expect(proposalsNotice([unlinked])?.source).toBe("Proposed by your agents");
    const anotherSam = { ...expired, slack_requester_name: "Sam <other@mgr.test>" };
    for (const mixed of [[sam, unlinked], [unlinked, sam], [sam, anotherSam]]) {
      expect(proposalsNotice(mixed)?.source).toBe("See who proposed each change");
    }
  });

  it.each([
    ["Sam Lee <sam@mgr.test>", "Sam Lee"],
    ["Sam Lee (sam@mgr.test)", "Sam Lee"],
    ["Sam (Brewer) <sam@mgr.test>", "Sam (Brewer)"],
    ["sam@mgr.test", "a teammate"],
    ["sam@mgr.test <sam@mgr.test>", "a teammate"],
  ])("keeps the address out of requester bylines for %s", (identity, name) => {
    const model = toProposalViewProps({ ...proposal, slackRequesterName: identity });
    expect(model.requesterName).toBe(name);
    expect(proposalsNotice([{ status: "pending", slack_requester_name: identity }])?.source).toBe(`Proposed by ${name} via Slack`);
  });

  it.each(["C0123456789", "G0123456789"])("links each approval card to the root message in %s", channel => {
    const model = toProposalViewProps({ ...proposal, slackChannel: channel, slackThreadTs: "1700000000.000006" });
    const href = `https://slack.com/archives/${channel}/p1700000000000006`;
    expect(model.slackThreadHref).toBe(href);
    const screens = [
      createElement(ProposalView, { model }),
      createElement(ProposalView, { model, decide: createElement(ProposalCard, { model }) }),
      createElement(ProposalsView, { rows: [{ id: "p", model }], decide: (_id, card, title) => createElement(ProposalCard, { model: card, title }) }),
    ];
    for (const screen of screens) {
      const html = renderToStaticMarkup(screen);
      expect(html).toContain(`href="${href}" target="_blank" rel="noopener noreferrer"`);
      expect(html.match(/View Slack thread/g)).toHaveLength(1);
    }
    expect(model.canDecide).toBe(true);
  });

  it.each(["pending", "committed", "expired"])("credits the linked account via Slack on a %s change", status => {
    const model = toProposalViewProps({
      ...proposal, status, agentName: "MGR connector", slackRequesterName: "Sam <sam@mgr.test>",
      slackChannel: "C0123456789", slackThreadTs: "1700000000.000006",
    });
    const detail = renderToStaticMarkup(createElement(ProposalView, { model }));
    expect(detail).toMatch(/Sam via <a [^>]*>Slack<\/a>/);
    expect(detail).not.toMatch(/sam@mgr\.test|MGR connector/);
    if (status === "committed") return;
    const rows = [{ id: "p", href: "/proposals/p", model }];
    const list = renderToStaticMarkup(createElement(ProposalsView, status === "expired" ? { rows: [], expired: rows } : { rows }));
    expect(list).toMatch(/href="\/proposals\/p"[^>]*>.*?Create bin.*?<\/a>.*?Sam via <a [^>]*>Slack<\/a>/);
    expect(list).not.toMatch(/sam@mgr\.test|MGR connector/);
  });

  it.each([undefined, null])("does not invent a requester when its trusted label is %s", slackRequesterName => {
    const model = toProposalViewProps({ ...proposal, slackRequesterName, slackChannel: "C0123456789", slackThreadTs: "1700000000.000006" });
    const html = renderToStaticMarkup(createElement(ProposalsView, { rows: [{ id: "p", model }] }));
    expect(html).not.toContain("via Slack");
    expect(html).toContain("From Claude");
    expect(html).toContain("View Slack thread");
  });

  it.each([
    {}, { slackChannel: null, slackThreadTs: null },
    { slackChannel: "C0123456789", slackThreadTs: null },
    { slackChannel: null, slackThreadTs: "1700000000.123456" },
  ])("omits the link without both stored Slack identifiers: %j", source => {
    const model = toProposalViewProps({ ...proposal, ...source });
    expect(model.slackThreadHref).toBeUndefined();
    const html = renderToStaticMarkup(createElement(ProposalView, { model }));
    expect(html).not.toContain("View Slack thread");
    expect(html).not.toContain("via Slack");
    expect(html).toContain("Proposed by Claude");
    expect(model.canDecide).toBe(true);
  });

  it.each(["committed", "declined", "expired", "failed"])("keeps the conversation accessible after %s without offering approval", status => {
    const model = toProposalViewProps({ ...proposal, status, slackChannel: "C0123456789", slackThreadTs: "1700000000.123456" });
    const html = renderToStaticMarkup(createElement(ProposalView, { model }));
    expect(html).toContain('href="https://slack.com/archives/C0123456789/p1700000000123456"');
    expect(model.canDecide).toBe(false);
    expect(html).not.toContain(">Approve<");
  });
});

describe("toProposalViewProps", () => {
  it("offers a decision while it is waiting, and says how to undo it", () => {
    const model = toProposalViewProps(proposal);
    expect(model.canDecide).toBe(true);
    expect(model.note).toBeNull();
    expect(model.title).toBe("Create bin");
    expect(model.undo).toContain("before it has any recorded stock");
  });

  it.each([
    ["push_invoice_to_qbo", "Push invoice to QuickBooks"],
    ["replace_format_bom", "Replace packaging materials"],
    ["publish_pos_menu", "Publish Square menu"],
  ])("uses staff terminology for %s", (command, title) => {
    expect(toProposalViewProps({ ...proposal, command }).title).toBe(title);
  });

  it("keeps SKU capitalized in the heading and the undo instructions", () => {
    const model = toProposalViewProps({ ...proposal, command: "create_sku", undo: "Reverse with update_sku." });
    expect(model.title).toBe("Create SKU");
    expect(model.undo).toBe("Reverse with update SKU.");
  });

  it("labels a pH input once and keeps the temperature unit when editing a reading", () => {
    const model = toProposalViewProps({ ...proposal, command: "record_fermentation_reading", rows: [
      { field: "ph", value: 4.2, unit: "pH" }, { field: "tempF", value: 67, unit: "F" },
    ] });
    const html = renderToStaticMarkup(createElement(ProposalCard, { model, editing: { values: {}, change: () => {} } }));
    expect(html).toContain("pH");
    expect(html).not.toContain("pH (pH)");
    expect(html).toContain("Temperature (°F)");
  });

  it("shows a quantity with its unit, and plain words for true, false and nothing", () => {
    const { rows } = toProposalViewProps({ ...proposal, rows: [
      { field: "qty", value: 12, unit: "bbl" }, { field: "rush", value: true }, { field: "hold", value: false }, { field: "note", value: null },
    ] });
    expect(rows.map(row => row.value)).toEqual(["12 bbl", "Yes", "No", "None"]);
  });

  it("shows money in dollars, and names the field without its cents suffix", () => {
    const { rows } = toProposalViewProps({ ...proposal, rows: [
      { field: "unitPriceCents", value: 4500, unit: "cents" }, { field: "costCeilingCents", value: 123456, unit: "cents per bbl" },
    ] });
    expect(rows.map(({ label, value }) => [label, value])).toEqual([["Unit price", "$45.00"], ["Cost ceiling", "$1,234.56 per bbl"]]);
  });

  it("keeps cents in the name of a value it cannot read as dollars, and edits it as a number", () => {
    const [row] = toProposalViewProps({ ...proposal, rows: [{ field: "purchaseUnitCostCents", value: 25000, before: 1800 }] }).rows;
    expect(row).toMatchObject({ label: "Purchase unit cost cents", value: "25000", was: "1800", edit: { kind: "number", text: "25000" } });
  });

  it("on an edit, says what a changed field was, marks an unchanged one, and warns of one it could not compare", () => {
    const model = toProposalViewProps({ ...proposal, rows: [
      { field: "id", value: "Cooler A", before: undefined },
      { field: "unitPriceCents", value: 4500, unit: "cents", before: 4000 },
      { field: "name", value: "Cooler A", before: "Cooler A" },
      { field: "style", value: "IPA" },
      { field: "alias", value: "Dart Frog #7", before: null },
    ] });
    expect(model.rows.map(({ was, unchanged }) => [was, unchanged])).toEqual([
      [undefined, undefined], ["$40.00", undefined], [undefined, true], [undefined, undefined], ["None", undefined],
    ]);
    expect(model.note).toEqual({ text: "MGR could not read what Style is now. Check it before you approve.", role: "note" });
  });

  it("marks nothing on a new record, which has no before", () => {
    const model = toProposalViewProps({ ...proposal, rows: [{ field: "name", value: "Cooler A" }, { field: "style", value: "IPA" }] });
    expect(model.rows.every(row => row.was === undefined && row.unchanged === undefined)).toBe(true);
    expect(model.note).toBeNull();
  });

  it("names packages by beer and format and shows the quantities, not list positions", () => {
    const model = toProposalViewProps({ ...proposal, command: "schedule_packaging_run", rows: [
      { field: "brandId", value: "Hazy IPA" },
      { field: "outputs[0].skuId", value: "Hazy IPA · Case" }, { field: "outputs[1].skuId", value: "Hazy IPA · Sixtel" },
      { field: "outputs[0].qtyPlanned", value: 24, packageUnit: "case" }, { field: "outputs[1].qtyPlanned", value: 1, packageUnit: "keg" },
      { field: "plannedOn", dateKind: "date", value: "2026-11-03" },
    ] });
    for (const page of [createElement(ProposalView, { model }), createElement(ProposalsView, { rows: [{ id: "p", model }] })]) {
      const text = renderToStaticMarkup(page).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
      expect(text).toContain("Schedule packaging run Hazy IPA");
      expect(text).toContain("Packages Case 24 cases Sixtel 1 keg");
      expect(text).not.toMatch(/Outputs|quantity|Qty planned/i);
    }
  });

  it("does not hide a different beer or the previous amount under the scheduled beer", () => {
    const model = toProposalViewProps({ ...proposal, command: "schedule_packaging_run", rows: [
      { field: "brandId", value: "Hazy IPA" }, { field: "outputs[0].skuId", value: "Lager · Case" },
      { field: "outputs[0].qtyPlanned", value: 1, before: 3, packageUnit: "case" },
    ] });
    const text = renderToStaticMarkup(createElement(ProposalCard, { model })).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(text).toContain("Lager · Case was 3 cases now 1 case");
  });

  it("keeps every field of a list item, whatever it nests, and skips an empty record when naming it", () => {
    const { rows } = toProposalViewProps({ ...proposal, rows: [
      { field: "ship[0].skuId", value: null }, { field: "ship[0].lineId", value: "Hazy · Sixtel on ORD-0007" }, { field: "ship[0].unitPriceCents", value: 4500, unit: "cents" },
      { field: "ship[0].sources[0].lotId", value: "L-1" }, { field: "ship[0].sources[0].qty", value: 3 },
    ] });
    expect(rows).toEqual([{ field: "ship[0]", group: "To ship", label: "Hazy · Sixtel on ORD-0007", value: [
      { label: "SKU", value: "None" }, { label: "Unit price", value: "$45.00" }, { label: "Source 1 · Lot", value: "L-1" }, { label: "Source 1 · Quantity", value: "3" },
    ] }]);
  });

  it("draws each field of a list item apart, so an agent's text cannot pass for another field, and clips nothing", () => {
    const model = toProposalViewProps({ ...proposal, rows: [
      { field: "lines[0].materialId", value: "Citra" }, { field: "lines[0].lotCode", value: "L-1 · Unit cost $8.25" }, { field: "lines[0].unitCostCents", value: 900, unit: "cents" },
    ] });
    const html = renderToStaticMarkup(createElement(ProposalCard, { model }));
    expect(html.match(/<dl\b.*?<\/dl>/g)?.map(line => line.replace(/<[^>]+>/g, " ").trim().replace(/\s+/g, " ")))
      .toEqual(["Lot code L-1 · Unit cost $8.25", "Unit cost $9.00"]);
  });

  it("names a list item with no record by its place in the list, and leaves a list of plain values alone", () => {
    const { rows } = toProposalViewProps({ ...proposal, rows: [
      { field: "lines[1].qty", value: 2 }, { field: "tapNumbers[0]", value: 4 }, { field: "stops", value: [] },
    ] });
    expect(rows.map(({ label, value }) => [label, value])).toEqual([["Item 2", [{ label: "Quantity", value: "2" }]], ["Tap numbers", "4"], ["Stops", "None"]]);
  });

  it("keeps an unnamed record's place and kind, so a person knows what to check", () => {
    const model = toProposalViewProps({ ...proposal, rows: [
      { field: "lines[0].skuId", value: "Unrecognised record 8f3a", warning: true }, { field: "lines[0].qty", value: 2 },
    ] });
    expect(model.rows).toEqual([{ field: "lines[0]", group: "Items", label: "Item 1", value: [{ label: "SKU", value: "Unrecognised record 8f3a" }, { label: "Quantity", value: "2" }] }]);
    expect(model.note?.role).toBe("alert");
  });

  it("groups a list that sits inside an object", () => {
    const { rows } = toProposalViewProps({ ...proposal, rows: [
      { field: "water.profileId", value: "Soft" }, { field: "water.additions[0].materialId", value: "Gypsum" }, { field: "water.additions[1].materialId", value: "Salt" },
      { field: "water.additions[0].qty", value: 5 }, { field: "water.additions[1].qty", value: 1 },
    ] });
    expect(rows.map(row => [row.label, row.quantity?.value ?? row.value])).toEqual([
      ["Water profile", "Soft"], ["Gypsum", "5"], ["Salt", "1"],
    ]);
    expect(rows[1].group).toBe("Water additions");
  });

  it("says which list an item is in, so refused units do not read as delivered", () => {
    const { rows } = toProposalViewProps({ ...proposal, rows: [{ field: "refused[0].orderLineId", value: "Hazy IPA · Case on ORD-0007" }, { field: "refused[0].qty", value: 2 }] });
    expect(rows[0]).toMatchObject({ group: "Refused", label: "Hazy IPA · Case on ORD-0007" });
  });

  it("keeps a list in its proposed order when its items fill different fields", () => {
    const { rows } = toProposalViewProps({ ...proposal, rows: [
      { field: "note", value: "Friday" }, { field: "lines[1].skuId", value: "Hazy IPA · Case" }, { field: "lines[10].skuId", value: "Pale Ale · Case" }, { field: "lines[0].materialId", value: "Citra" }, { field: "reason", value: "Restock" },
    ] });
    expect(rows.map(row => row.label)).toEqual(["Note", "Citra", "Hazy IPA · Case", "Pale Ale · Case", "Reason"]);
  });

  it("names a list item by what it holds, not where it is, unless a place is all it names", () => {
    const { rows } = toProposalViewProps({ ...proposal, rows: [
      { field: "lines[0].binId", value: "Cooler" }, { field: "lines[0].skuId", value: "Hazy IPA · Case" }, { field: "lines[1].binId", value: "Cooler" }, { field: "lines[1].qty", value: 3 },
    ] });
    expect(rows[0]).toMatchObject({ label: "Hazy IPA · Case", value: [{ label: "Bin", value: "Cooler" }] });
    expect(rows[1]).toMatchObject({ label: "Cooler", quantity: { value: "3" } });
  });

  it("names a record field without its id suffix, because the value is the record's name", () => {
    const labels = toProposalViewProps({ ...proposal, rows: [
      { field: "locationId", value: "Main warehouse" }, { field: "destination.batch_id", value: "B-12" }, { field: "id", value: "Hazy IPA" },
    ] }).rows.map(row => row.label);
    expect(labels).toEqual(["Location", "Destination batch", "Editing"]);
  });

  it("writes command names in the undo line as words, because a person reads it", () => {
    expect(toProposalViewProps({ ...proposal, command: "update_bin", undo: "Rename it back with update_bin." }).undo)
      .toBe("Rename it back with update bin.");
  });

  it("warns before approval when a record could not be named", () => {
    const model = toProposalViewProps({ ...proposal, rows: [{ field: "skuId", value: "Unrecognised record 8f3a", warning: true }] });
    expect(model.canDecide).toBe(true);
    expect(model.note).toEqual({ text: "Some records could not be named. Check them before you approve.", role: "alert" });
  });

  it.each([
    ["expired", "This request has expired. Ask your agent to propose it again."],
    ["declined", "You declined this change."],
    ["committed", "Approved and saved."],
    ["approved", "This change was approved, but its result is unknown. Check the record before trying again."],
  ])("offers no decision once %s", (status, text) => {
    const model = toProposalViewProps({ ...proposal, status });
    expect(model.canDecide).toBe(false);
    expect(model.note?.text).toBe(text);
  });

  it("says an approval ran the person's edited version", () => {
    expect(toProposalViewProps({ ...proposal, status: "committed", edited: true }).note).toMatchObject({ text: "Approved with your changes and saved.", role: "status" });
  });

  it("says why it failed", () => {
    expect(toProposalViewProps({ ...proposal, status: "failed", failure: "That bin exists." }).note)
      .toEqual({ text: "This change did not complete. That bin exists.", role: "alert" });
  });

  it("lets a person edit a top-level text, number or money field, but not a record, a nested field or an empty one", () => {
    const { rows } = toProposalViewProps({ ...proposal, rows: [
      { field: "id", value: "Akis" }, { field: "name", value: "Akis" }, { field: "abv", value: 5.2, unit: "percent" },
      { field: "unitPriceCents", value: 4500, unit: "cents" }, { field: "priceGroupId", value: "Wholesale" },
      { field: "lines[0].qty", value: 2 }, { field: "alias", value: null }, { field: "rush", value: true },
    ] });
    expect(rows.map(row => row.edit)).toEqual([
      undefined, { kind: "text", text: "Akis" }, { kind: "number", text: "5.2", unit: "%" }, { kind: "money", text: "45.00" }, undefined, undefined, undefined, undefined,
    ]);
    expect(toProposalViewProps({ ...proposal, rows: [{ field: "alias", value: "" }] }).rows[0].edit).toBeUndefined();
  });

  it("keys two fields that read alike by their own field", () => {
    const { rows } = toProposalViewProps({ ...proposal, rows: [{ field: "price", value: 4 }, { field: "priceCents", value: 400, unit: "cents" }] });
    expect(rows.map(row => [row.field, row.label])).toEqual([["price", "Price"], ["priceCents", "Price"]]);
  });

  it("names only a top-level field as unread, because a nested one has no column to read", () => {
    const model = toProposalViewProps({ ...proposal, rows: [
      { field: "name", value: "Route A", before: "Route A" }, { field: "stops[0].note", value: "Back door" }, { field: "style", value: "IPA" },
    ] });
    expect(model.note?.text).toBe("MGR could not read what Style is now. Check it before you approve.");
  });

  it("says a change MGR does not recognise cannot run, and still lets it be declined", () => {
    const model = toProposalViewProps({ ...proposal, rows: [], unrecognised: true });
    expect(model.note).toEqual({ text: "MGR does not recognise this change, so it cannot run. Decline it.", role: "alert" });
    expect(model.canDecide).toBe(true);
    expect(model.canApprove).toBe(false);
    expect(model.canEdit).toBe(false);
    const html = renderToStaticMarkup(createElement(ProposalView, { model }));
    expect(html).toContain("Decline");
    expect(html).not.toMatch(/>Approve</);
    expect(html).not.toMatch(/>Edit</);
  });

  it("says a failed change ran with the person's edits", () => {
    expect(toProposalViewProps({ ...proposal, status: "failed", failure: "That name is taken.", edited: true }).note?.text)
      .toBe("This change did not complete. That name is taken. It ran with your changes.");
  });
});

describe("a change that replaces every line", () => {
  const rows: Parameters<typeof toProposalViewProps>[0]["rows"] = [
    { field: "poId", value: "PO-0007 · Maltsters", record: "read" }, { field: "vendorId", value: "Maltsters", before: "Maltsters" },
    { field: "lines[0].materialId", value: "Citra" }, { field: "lines[0].qtyOrdered", value: 8, unit: "purchase units", before: 12 }, { field: "lines[0].unitCostCents", value: "Contract price, if it has one", unit: "cents", before: 8.25 },
    { field: "lines[1].materialId", value: "Mosaic" }, { field: "lines[1].qtyOrdered", value: 5, unit: "purchase units", before: 5 },
    { field: "removed[0]", value: null, before: 10, unit: "purchase units", removed: "Pilsner malt" },
  ];

  it("shows what a changed line was, and a row for each line removed", () => {
    const model = toProposalViewProps({ ...proposal, rows });
    expect(model.rows.slice(2)).toEqual([
      { field: "lines[0]", group: "Items", label: "Citra", quantity: { value: "8 purchase units", was: "12 purchase units" }, value: [
        { label: "Unit cost", value: "Contract price, if it has one", was: "$0.0825" },
      ] },
      { field: "lines[1]", label: "Mosaic", quantity: { value: "5 purchase units", unchanged: true }, value: [] },
      { field: "removed[0]", label: "Pilsner malt", removed: "10 purchase units", value: [] },
    ]);
    expect(model.note).toBeNull();
    const text = renderToStaticMarkup(createElement(ProposalCard, { model })).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(text).toContain("Citra was 12 purchase units now 8 purchase units");
    expect(text).toContain("Pilsner malt was 10 purchase units Removed");
  });

  it("does not call a field unread when only the lines have a before", () => {
    const model = toProposalViewProps({ ...proposal, rows: [
      { field: "orderId", value: "ORD-0007", record: "read" }, { field: "reason", value: "Short" }, { field: "lines[0].qty", value: 8, before: 12 },
    ] });
    expect(model.note).toBeNull();
  });

  it("does not call a correction's own reason or confirmations unread, because nothing is saved to compare them with", () => {
    const own = [{ field: "reason", value: "Recount" }, { field: "confirmEmpty", value: false }, { field: "previousCorrectionId", value: null }];
    const model = (rows: typeof own) => toProposalViewProps({ ...proposal, rows: [{ field: "recordId", value: "Brew record", record: "read" }, { field: "initialBbl", value: 4.5, before: 5 }, ...rows] });
    expect(model(own).note).toBeNull();
    expect(model([...own, { field: "note", value: "Late" }]).note?.text).toBe("MGR could not read what Note is now. Check it before you approve.");
  });

  it("warns that it could not compare, even beside an unnamed record", () => {
    const unread = { field: "orderId", value: "ORD-0007", record: "unread" as const };
    const text = "MGR could not compare this change with the record as it is now, so anything it removes is not listed. Check the record before you approve.";
    expect(toProposalViewProps({ ...proposal, rows: [unread] }).note).toEqual({ text, role: "alert" });
    expect(toProposalViewProps({ ...proposal, rows: [{ ...unread, warning: true }] }).note)
      .toEqual({ text: `${text} Some records could not be named. Check them before you approve.`, role: "alert" });
  });
});

describe("dates on an approval card", () => {
  it("shows both dates, keeps a cleared date visible and sends only a changed calendar day", () => {
    const model = toProposalViewProps({ ...proposal, rows: [
      { field: "startsOn", dateKind: "date", before: "2026-12-31", value: "2027-01-01" },
      { field: "endsOn", dateKind: "date", before: "2027-12-31", value: null },
    ] });
    expect(model.rows[0]).toMatchObject({ was: "Dec 31, 2026", value: "Jan 1, 2027" });
    expect(model.rows[1]).toEqual({ field: "endsOn", label: "Ends on", was: "Dec 31, 2027", value: "None" });
    const html = renderToStaticMarkup(createElement(ProposalCard, { model, editing: { values: {}, change: () => {} } }));
    expect(html).toContain("Was Dec 31, 2026");
    expect(html).toContain("Jan 1, 2027");
    const editing = { values: { startsOn: "2027-01-02" }, change: () => {} };
    const revised = renderToStaticMarkup(createElement(ProposalCard, { model, editing }));
    expect(revised).toContain("Proposed: Jan 1, 2027");
    expect(revised).toContain("Was Dec 31, 2026");
    expect(proposalEdits(model.rows, { startsOn: "2027-01-01" })).toEqual({ edits: {} });
    expect(proposalEdits(model.rows, { startsOn: "2027-01-02" })).toEqual({ edits: { startsOn: "2027-01-02" } });
  });

  it("distinguishes the two occurrences of a repeated hour without flagging a change of offset notation", () => {
    const { rows } = toProposalViewProps({ ...proposal, rows: [
      { field: "startedAt", dateKind: "datetime", before: "2026-11-01T05:30:00Z", value: "2026-11-01T06:30:00Z" },
      { field: "at", dateKind: "datetime", before: "2026-11-01T06:30:00Z", value: "2026-11-01T01:30:00-05:00" },
    ] });
    expect(rows[0]).toMatchObject({ value: "Nov 1, 2026, 1:30 AM", was: "Nov 1, 2026, 1:30 AM (a different time)" });
    expect(rows[1]).toMatchObject({ value: "Nov 1, 2026, 1:30 AM", unchanged: true });
  });

  it("edits the brewery clock, preserving the original instant and rejecting ambiguous or missing hours", () => {
    const { rows } = toProposalViewProps({ ...proposal, rows: [
      { field: "at", dateKind: "datetime", value: "2026-11-01T01:30:00.123-05:00" },
    ] });
    expect(rows[0]).toMatchObject({ value: "Nov 1, 2026, 1:30 AM", edit: { text: "2026-11-01T01:30:00" } });
    expect(proposalEdits(rows, { at: "2026-11-01T01:30" })).toEqual({ edits: {} });
    expect(proposalEdits(rows, { at: "2026-11-01T01:45" })).toMatchObject({ error: expect.stringContaining("twice") });
    expect(proposalEdits(rows, { at: "2026-03-08T02:30" })).toMatchObject({ error: expect.stringContaining("does not exist") });
    expect(proposalEdits(rows, { at: "2026-11-01T02:30" })).toEqual({ edits: { at: "2026-11-01T07:30:00.000Z" } });
  });
});

describe("proposalEdits", () => {
  const { rows } = toProposalViewProps({ ...proposal, rows: [
    { field: "name", value: "Akis" }, { field: "abv", value: 5.2, unit: "percent" }, { field: "unitPriceCents", value: 4500, unit: "cents" },
  ] });

  it("sends only what the person changed, with dollars back in cents", () => {
    expect(proposalEdits(rows, { name: "Akis", abv: "5.4", unitPriceCents: "47.50" })).toEqual({ edits: { abv: 5.4, unitPriceCents: 4750 } });
  });

  it("does not send a field left as the agent wrote it, even one with stray spaces or part cents", () => {
    const odd = toProposalViewProps({ ...proposal, rows: [{ field: "name", value: "Cooler A " }, { field: "unitPriceCents", value: 1234.5, unit: "cents" }] }).rows;
    expect(proposalEdits(odd, { name: "Cooler A", unitPriceCents: odd[1].edit!.text })).toEqual({ edits: {} });
  });

  it("does not send a tiny number retyped in full", () => {
    const tiny = toProposalViewProps({ ...proposal, rows: [{ field: "rate", value: 1e-7 }] }).rows;
    expect(proposalEdits(tiny, { rate: "0.0000001" })).toEqual({ edits: {} });
  });

  it("does not send a value typed differently but equal, and trims text", () => {
    expect(proposalEdits(rows, { name: " Akis ", abv: "5.20", unitPriceCents: "45" })).toEqual({ edits: {} });
    expect(proposalEdits(rows, { name: "Akis IPA " })).toEqual({ edits: { name: "Akis IPA" } });
  });

  it("refuses a blank field, a word in a number and too many cents", () => {
    expect(proposalEdits(rows, { name: " " })).toEqual({ error: "Enter Name, or decline the change." });
    expect(proposalEdits(rows, { abv: "five" })).toEqual({ error: "Enter a number for ABV." });
    expect(proposalEdits(rows, { unitPriceCents: "1.234" })).toEqual({ error: "Enter dollars and cents, with at most two decimal places." });
  });
});

// A label priced per thousand costs 8.25 cents. The card shows that price as the material form does, and an
// approver may type it to six decimal places; a contract's top-level unitCostCents stays whole cents.
describe("a proposed purchase price with a fraction of a cent", () => {
  const price = (value: number, before?: number) =>
    toProposalViewProps({ ...proposal, rows: [{ field: "purchaseUnitCostCents", value, unit: "cents", ...(before !== undefined && { before }) }] }).rows;

  it("sends the price the approver typed, even when it rounds to the proposal's whole cents", () => {
    expect(proposalEdits(price(8.25), { purchaseUnitCostCents: "0.08" })).toEqual({ edits: { purchaseUnitCostCents: 8 } });
  });

  it("sends nothing for the price left as proposed", () => {
    const rows = price(8.25);
    expect(rows[0].edit!.text).toBe("0.0825");
    expect(proposalEdits(rows, { purchaseUnitCostCents: "0.0825" })).toEqual({ edits: {} });
  });

  it("takes a typed price under a cent, and refuses a seventh decimal place", () => {
    expect(proposalEdits(price(8.25), { purchaseUnitCostCents: "0.0830" })).toEqual({ edits: { purchaseUnitCostCents: 8.3 } });
    expect(proposalEdits(price(8.25), { purchaseUnitCostCents: "0.0830001" }))
      .toEqual({ error: "Enter a price with at most six decimal places, such as 0.0825." });
  });

  it("shows the fraction, and calls 8.25 to 8.3 cents a change", () => {
    expect(price(8.25)[0].value).toBe("$0.0825");
    const [changed] = price(8.3, 8.25);
    expect(changed).toMatchObject({ value: "$0.0830", was: "$0.0825" });
    expect(changed.unchanged).toBeUndefined();
  });

  it("shows and edits a whole-cent price exactly as before", () => {
    const [row] = price(1250, 1250);
    expect(row).toMatchObject({ value: "$12.50", unchanged: true, edit: { kind: "money", text: "12.50" } });
    expect(proposalEdits([row], { purchaseUnitCostCents: "12.5" })).toEqual({ edits: {} });
    expect(proposalEdits([row], { purchaseUnitCostCents: "12.75" })).toEqual({ edits: { purchaseUnitCostCents: 1275 } });
  });

  it("keeps a contract's cost to dollars and cents", () => {
    const [row] = toProposalViewProps({ ...proposal, rows: [{ field: "unitCostCents", value: 1250, unit: "cents" }] }).rows;
    expect(proposalEdits([row], { unitCostCents: "0.0825" })).toEqual({ error: "Enter dollars and cents, with at most two decimal places." });
  });

  it("shows a purchase order line's cost with its fraction", () => {
    const [row] = toProposalViewProps({ ...proposal, rows: [{ field: "lines[0].unitCostCents", value: 8.25, unit: "cents" }] }).rows;
    expect(row.value).toEqual([{ label: "Unit cost", value: "$0.0825" }]);
  });
});
