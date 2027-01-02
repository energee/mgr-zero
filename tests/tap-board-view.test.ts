import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { E } from "../components/mgr/e";
import { createElement } from "react";
import type * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TapBoardView, TapKegView } from "../components/mgr/views/tap-board";
import { openTapBoardSheet, editTapBoardSheet, beginTapBoardAttempt, fillLabel, OPENING_FILLS, CLOSING_FILLS } from "../lib/mgr/tap-board-state";
import { TapBoard } from "../app/(app)/taproom/board/tap-board";
import type { CommandFailureDetail } from "../lib/commands/client";
import { tapBoard, tapBoardSkus, kickKeg, swapKeg } from "./fixtures/taproom";
import { helpTexts } from "./help-texts";

// Runs the live tap board's own submit without a DOM: while `active`, its state lives in `values`.
const live = vi.hoisted(() => ({ active: false, cursor: 0, values: [] as unknown[], effect: vi.fn(), run: vi.fn(), load: vi.fn(), warning: vi.fn() }));
vi.mock("sonner", () => ({ toast: { warning: live.warning } }));
vi.mock("react", async original => {
  const react = await original<typeof React>();
  function slot(initial: unknown) {
    const index = live.cursor++;
    if (!(index in live.values)) live.values[index] = initial;
    return [live.values[index], (next: unknown) => { live.values[index] = typeof next === "function" ? next(live.values[index]) : next; }];
  }
  return { ...react,
    useState: (initial: unknown) => live.active ? slot(initial) : react.useState(initial),
    useRef: (initial: unknown) => live.active ? slot({ current: initial })[0] : react.useRef(initial),
    useCallback: (callback: () => void, inputs: unknown[]) => live.active ? callback : react.useCallback(callback, inputs),
    useEffect: (effect: React.EffectCallback, inputs?: unknown[]) => { if (live.active) live.effect(effect); else react.useEffect(effect, inputs); },
  };
});
vi.mock("../lib/commands/use-command-form", async original => ({
  ...await original<object>(), useCommandAction: () => ({ busy: false, blocked: false, pending: null, run: live.run }),
}));
// The sheet draws through a portal, which static markup leaves out.
vi.mock("../components/mgr/command-form", async original => ({
  ...await original<object>(), CommandForm: ({ open, children }: { open?: boolean; children: React.ReactNode }) => open ? children : null,
}));
vi.mock("../lib/commands/client", async original => ({ ...await original<object>(), command: live.load }));
function drawBoard(initial = tapBoard.snapshot) {
  live.active = true;
  live.cursor = 0;
  try { return TapBoard({ breweryId: "brewery", locationId: "taproom", initial, skus: tapBoardSkus, timeZone: "America/New_York", navigation: { locations: [], location: "taproom" } }); }
  finally { live.active = false; }
}

it("shares guest requirements and coarse fill controls without inventing own SKU volume", () => {
  const state = openTapBoardSheet({ open: [], history: [] }, "tap", null, "actual-location");
  const sheet = { ...state.sheet!, fields: { ...state.sheet!.fields, identity: "guest" as const } };
  const html = renderToStaticMarkup(createElement(TapKegView, { sheet, skus: [], timeZone: "America/New_York" }));
  expect(html).toContain("Guest beer");
  expect(html).toContain("Keg size");
  expect(html).toContain("Opening fill");
  expect(html).toMatch(/maxlength="200"/i);
  expect(html).not.toContain("0.5 bbl");
});

it("retains both keg actions without nesting buttons or inventing yield bars", () => {
  const html = renderToStaticMarkup(createElement(TapBoardView, { state: tapBoard, skus: tapBoardSkus, timeZone: "America/New_York", navigation: { locations: [{ value: "taproom", label: "Taproom" }], location: "taproom" } }));
  expect(html.match(/>Swap</g)).toHaveLength(tapBoard.snapshot.open.length);
  expect(html.match(/>Kick</g)).toHaveLength(tapBoard.snapshot.open.length);
  expect(html).not.toMatch(/<button[^>]*>(?:(?!<\/button>)[\s\S])*<button/);
  expect(html).not.toContain('style="width:');
  expect(html).toContain("no guest yield");
  expect(html).not.toContain("Recent ·");
});

it("lists only closed kegs under Recent history, never the open kegs already on the board (#1512)", () => {
  const html = renderToStaticMarkup(createElement(TapBoardView, { state: tapBoard, skus: tapBoardSkus, timeZone: "America/New_York", navigation: { locations: [{ value: "taproom", label: "Taproom" }], location: "taproom" } }));
  const history = html.slice(html.indexOf("Recent history"));
  expect(history).not.toContain("Recently tapped kegs");
  expect(history).not.toMatch(/ tapped</);
  expect(history).toContain('aria-label="Closed kegs"');
});

it("shows own and guest kegs in server order with the same opening date (#1383)", () => {
  const own = tapBoard.snapshot.open[0];
  const guest = { ...tapBoard.snapshot.open.find(tap => !tap.sku_id)!, opened_at: own.opened_at };
  const state = { ...tapBoard, snapshot: { open: [guest, own], history: [] } };
  const html = renderToStaticMarkup(createElement(TapBoardView, { state, skus: tapBoardSkus, timeZone: "America/New_York", navigation: { locations: [{ value: "taproom", label: "Taproom" }], location: "taproom" } }));
  expect(html.indexOf("Guest cider · keg")).toBeLessThan(html.indexOf(own.sku_name!));
  const dates = [...html.matchAll(/<time[^>]*>([^<]+)<\/time>/g)].map(match => match[1]);
  expect(dates).toHaveLength(2);
  expect(dates[0]).toBe(dates[1]);
  expect(dates[0]).toMatch(/\w{3}, \w{3} \d+/);
  expect(html).toContain("no guest yield");
});

it("announces the post-save board refresh and marks the tap list busy (#1383)", () => {
  const render = (refreshing: boolean) => renderToStaticMarkup(createElement(TapBoardView, { state: { ...tapBoard, refreshing }, skus: tapBoardSkus, timeZone: "America/New_York", navigation: { locations: [{ value: "taproom", label: "Taproom" }], location: "taproom" } }));
  expect(render(true)).toMatch(/role="status"[^>]*>[\s\S]*?Updating the board…/);
  expect(render(true)).toContain('aria-busy="true"');
  expect(render(false)).toContain('role="status"');
  expect(render(false)).not.toContain("Updating the board…");
});

it("keeps the outgoing captured SKU selectable for an atomic same-SKU swap", () => {
  const pick = vi.spyOn(E, "pick");
  const html = renderToStaticMarkup(createElement(TapKegView, { sheet: swapKeg, skus: [{ id: swapKeg.interval!.sku_id!, name: swapKeg.interval!.sku_name!, nominalBbl: swapKeg.interval!.nominal_bbl, active: false, here: 3 }], timeZone: "America/New_York" }));
  expect(pick).toHaveBeenCalledWith("Beer", swapKeg.interval!.sku_id, expect.arrayContaining([expect.objectContaining({ value: swapKeg.interval!.sku_id })]), expect.anything());
  expect(pick).toHaveBeenCalledWith("Whose keg", "own", [{ value: "own", label: "Ours" }, { value: "guest", label: "Guest" }], expect.anything());
  expect(html).not.toContain("Same own SKU");
  pick.mockRestore();
  expect(html).toContain('data-variant="irreversible"');
});

it("puts zero-stock beer last, keeps it selectable, and labels every choice with this taproom's count", () => {
  const pick = vi.spyOn(E, "pick");
  const sheet = openTapBoardSheet({ open: [], history: [] }, "tap", null, "taproom").sheet!;
  renderToStaticMarkup(createElement(TapKegView, { sheet, skus: [
    { id: "zero", name: "A stout", nominalBbl: .5, here: 0, active: true },
    { id: "stocked", name: "Z porter", nominalBbl: .25, here: 5, active: true },
  ], timeZone: "America/New_York" }));
  const beer = pick.mock.calls.find(([label]) => label === "Beer")!;
  pick.mockRestore();
  expect(beer[2]).toEqual([
    { value: "stocked", label: "Z porter · 0.25 bbl · 5 here" },
    { value: "zero", label: "A stout · 0.5 bbl · 0 here" },
  ]);
});

it.each([kickKeg, swapKeg])("offers Tapped by mistake on both closing sheets", sheet => {
  const pick = vi.spyOn(E, "pick");
  renderToStaticMarkup(createElement(TapKegView, { sheet, skus: [], timeZone: "America/New_York" }));
  expect(pick.mock.calls.find(([label]) => label === "Reason")![2]).toContain("Tapped by mistake");
  pick.mockRestore();
});

it("excludes inactive beers from a new tap and from other beers' swaps", () => {
  const pick = vi.spyOn(E, "pick");
  const inactive = { id: "inactive", name: "Old stout", nominalBbl: .5, here: 2, active: false };
  const fresh = openTapBoardSheet({ open: [], history: [] }, "tap", null, "taproom").sheet!;
  for (const sheet of [fresh, swapKeg]) {
    renderToStaticMarkup(createElement(TapKegView, { sheet, skus: [inactive], timeZone: "America/New_York" }));
    expect(pick.mock.calls.find(([label]) => label === "Beer")![2]).toEqual([]);
    pick.mockClear();
  }
  pick.mockRestore();
});

it("reveals Size (bbl) only for a custom size and keeps standard sizes selectable", () => {
  const state = openTapBoardSheet({ open: [], history: [] }, "tap", null, "taproom");
  const render = (guestNominalBbl: string) => renderToStaticMarkup(createElement(TapKegView, {
    sheet: { ...state.sheet!, fields: { ...state.sheet!.fields, identity: "guest", guestNominalBbl } },
    skus: [], timeZone: "America/New_York",
  }));
  expect(render("0.4")).toContain("Size (bbl)");
  expect(render("0.25")).not.toContain("Size (bbl)");
});

it("another reason clears Remaining, so a pulled keg is not recorded as sold", () => {
  const pick = vi.spyOn(E, "pick"), onEdit = vi.fn();
  renderToStaticMarkup(createElement(TapKegView, { sheet: kickKeg, skus: [], timeZone: "America/New_York", onEdit }));
  const reason = pick.mock.calls.find(([label]) => label === "Reason")!;
  pick.mockRestore();
  reason[3]!.onChange!("Flavor change");
  expect(onEdit).toHaveBeenCalledExactlyOnceWith({ reason: "Flavor change", closeFill: null });
});

it("says which bin a tapped keg of ours moves to, and nothing for a guest keg or a location that names no bin", () => {
  const tap = openTapBoardSheet({ open: [], history: [] }, "tap", null, "taproom").sheet!;
  const render = (sheet: typeof tap, taproomBin?: string) => renderToStaticMarkup(createElement(TapKegView, { sheet, skus: tapBoardSkus, timeZone: "America/New_York", taproomBin }));
  for (const sheet of [tap, swapKeg]) {
    expect(render(sheet, "Cold")).toContain("If Cold has no spare, one moves there from a bin that does.");
    expect(render(sheet)).not.toContain("has no spare");
    expect(render({ ...sheet, fields: { ...sheet.fields, identity: "guest" } }, "Cold")).not.toContain("has no spare");
  }
  expect(render(kickKeg, "Cold")).not.toContain("has no spare");
});

it("a kick that found no keg says so until it is read, and Back does not bring back an old count page", async () => {
  live.values = [];
  live.run.mockImplementation(async (_name: string, _input: unknown, done: (saved: unknown) => void) => { done({ movement_id: null }); return true; });
  live.load.mockImplementation((_brewery: string, name: string) => Promise.resolve(name === "get_beer_overview" ? { taproomStock: [] } : []));
  drawBoard().props.onOpen!("kick", kickKeg.interval);
  await drawBoard().props.onSubmit!({ preventDefault() {} } as React.FormEvent<HTMLFormElement>);
  expect(live.warning).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("no free keg"), { duration: Infinity, closeButton: true });
  // router.refresh() after the save is what drops the pages Next keeps for Back.
  expect(live.run.mock.calls[0][3].refresh).not.toBe(false);
});

it("refreshes picker stock and an outgoing beer together with polled tiles", async () => {
  live.values = [];
  const incoming = { ...tapBoard.snapshot.open[0], id: "new-tap", sku_id: "new-beer", sku_name: "New beer" };
  live.load.mockImplementation((_brewery: string, name: string) => Promise.resolve(
    name === "list_open_taps" ? [incoming] :
    name === "get_beer_overview" ? { taproomStock: [{ skuId: "new-beer", qty: 3 }] } : [],
  ));
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("document", new EventTarget());
  try {
    drawBoard();
    const stopPolling = live.effect.mock.lastCall![0]();
    await vi.advanceTimersByTimeAsync(30_000);
    stopPolling();
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
  expect(drawBoard().props.state.snapshot.open).toEqual([incoming]);
  expect(drawBoard().props.skus).toEqual([{ id: "new-beer", name: "New beer", nominalBbl: incoming.nominal_bbl, active: false, here: 3 }]);
  drawBoard().props.onOpen!("swap", incoming);
  const pick = vi.spyOn(E, "pick");
  renderToStaticMarkup(drawBoard());
  expect(pick.mock.calls.find(([label]) => label === "Beer")![2]).toEqual([
    { value: "new-beer", label: `New beer · ${incoming.nominal_bbl} bbl · 3 here` },
  ]);
  pick.mockRestore();
});

it("freezes kick fields while retaining the unchanged retry", () => {
  const sheet = { ...kickKeg, attempt: { kind: "unknown" as const, requestId: "frozen", message: "database error. Reference: ref-1", payload: { openIntervalId: kickKeg.interval!.id, closeFill: 0 as const, reason: "Kicked empty" } } };
  const html = renderToStaticMarkup(createElement(TapKegView, { sheet, skus: [], timeZone: "America/New_York" }));
  expect(html).toContain("<fieldset disabled");
  expect(html).toContain("Retry unchanged");
  expect(html).toContain("Reference: ref-1");
  expect(html).not.toContain("Guest beer");
});

it("closes the keg the history entry names, as its own interval", () => {
  // Tap 7 is appended separately, so tap numbers run ahead of array indices
  // from index 6 on; indexing by tap number lands on the wrong keg, and the
  // board then shows that beer as both kicked and pouring.
  const [closed] = tapBoard.snapshot.history;
  expect(closed.id).toBe("previous-kolsch");
  expect(closed.sku_name).toContain("Kolsch");
  expect(closed.tap_number).toBe("10");
  // The same tap pours a fresh keg now; the closed one is a separate interval.
  const open = tapBoard.snapshot.open.filter(tap => tap.tap_number === closed.tap_number);
  expect(open).toHaveLength(1);
  expect(open[0].id).not.toBe(closed.id);
  expect(open[0].sku_id).toBe(closed.sku_id);
});

describe("Tap keg sheet feedback (#1114)", () => {
  const tap = openTapBoardSheet({ open: [], history: [] }, "tap", null, "actual-location").sheet!;
  const render = (props: Partial<Parameters<typeof TapKegView>[0]> = {}) => renderToStaticMarkup(createElement(TapKegView, { sheet: tap, skus: tapBoardSkus, timeZone: "America/New_York", ...props }));

  it("withholds Tap keg and names what is missing instead of a native bubble", () => {
    const html = render();
    expect(html).toContain("Still needed: a beer.");
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled=""[^>]*aria-describedby="[^"]+-reason"[^>]*>Tap keg<\/button>/);
    expect(render({ sheet: { ...tap, fields: { ...tap.fields, skuId: tapBoardSkus[0].id } } })).not.toContain("Still needed");
    expect(renderToStaticMarkup(createElement(TapKegView, { sheet: kickKeg, skus: tapBoardSkus, timeZone: "America/New_York" }))).not.toContain("Still needed");
  });

  it("offers no selectable placeholder and limits Catalog recovery links to an empty picker with permission", () => {
    const pick = vi.spyOn(E, "pick");
    render({ skus: [] });
    const call = pick.mock.calls.find(([label]) => label === "Beer")!;
    pick.mockRestore();
    expect(call[2]).toEqual([]);
    expect(call[3]).toMatchObject({ placeholder: "Choose a keg" });
    expect(render({ skus: [], skusHref: "/catalog" })).toContain('href="/catalog"');
    expect(render({ skus: [], skusHref: null })).not.toMatch(/<a\b/);
    // No supplied destination must not produce a recovery link.
    expect(render({ skus: [] })).not.toMatch(/<a\b/);
    expect(render({ skusHref: "/catalog" })).not.toContain('href="/catalog"');
  });

  it("withholds submission without marking untouched guest fields", () => {
    const html = render({ sheet: { ...tap, fields: { ...tap.fields, identity: "guest" } } });
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled=/);
    expect(html).not.toContain('aria-invalid="true"');
  });

  it("updates the footer and command through the Whose keg picker when no keg SKUs exist", () => {
    let state = openTapBoardSheet({ open: [], history: [] }, "tap", null, "actual-location");
    const onEdit = (patch: Parameters<typeof editTapBoardSheet>[1]) => { state = editTapBoardSheet(state, patch); };
    const pick = vi.spyOn(E, "pick");
    render({ sheet: state.sheet!, skus: [], onEdit });
    const identity = pick.mock.calls.find(([label]) => label === "Whose keg")!;
    pick.mockRestore();
    identity[3]!.onChange!("guest");
    const guestHtml = render({ sheet: state.sheet!, skus: [] });
    expect(guestHtml).not.toContain("Beer");
    expect(guestHtml).toMatch(/<button[^>]*type="submit"[^>]*disabled=/);

    const edit = vi.spyOn(E, "edit"), sizePick = vi.spyOn(E, "pick");
    render({ sheet: state.sheet!, skus: [], onEdit });
    const label = edit.mock.calls.find(([name]) => name === "Guest beer")!;
    const size = sizePick.mock.calls.find(([name]) => name === "Keg size")!;
    edit.mockRestore();
    sizePick.mockRestore();
    label[4]!.onChange!("Guest cider");
    size[3]!.onChange!("sixth_bbl");
    const readyHtml = render({ sheet: state.sheet!, skus: [] });
    expect(readyHtml).not.toMatch(/<button[^>]*type="submit"[^>]*disabled=/);
    const attempt = beginTapBoardAttempt(state, "guest-request").sheet!.attempt;
    expect(attempt).toMatchObject({ kind: "submitting", payload: { keg: { label: "Guest cider", nominalBbl: 1 / 6 } } });
    expect(attempt).not.toHaveProperty("payload.keg.skuId");
  });

  it("labels the fill chips on one percent scale and the tap number plainly", () => {
    const html = render();
    expect(html).toContain('aria-label="Opening fill"');
    for (const label of ["25%", "50%", "60%", "Full"]) expect(html).toContain(`>${label}</button>`);
    for (const fraction of ["¼", "½"]) expect(html).not.toContain(`>${fraction}</button>`);
    expect(html).toContain("Tap number · optional");
    expect(helpTexts(createElement(TapKegView, { sheet: tap, skus: tapBoardSkus, timeZone: "America/New_York" }))["Tap number · optional"]).toBe("Two kegs can share a number. A keg with no number sorts last.");
  });
});

describe("Fill words match the chips (#1192)", () => {
  const board = (state = tapBoard) => renderToStaticMarkup(createElement(TapBoardView, { state, skus: tapBoardSkus, timeZone: "America/New_York", navigation: { locations: [{ value: "taproom", label: "Taproom" }], location: "taproom" } }));

  it("names a stored fill with its chip label", () => {
    expect(fillLabel(OPENING_FILLS, 1)).toBe("Full");
    expect(fillLabel(OPENING_FILLS, .6)).toBe("60%");
    expect(fillLabel(CLOSING_FILLS, 0)).toBe("Empty");
    expect(fillLabel(CLOSING_FILLS, .5)).toBe("About 50% left");
  });

  it("labels the closing fill chips in percent, like the opening fill", () => {
    const html = renderToStaticMarkup(createElement(TapKegView, { sheet: swapKeg, skus: tapBoardSkus, timeZone: "America/New_York" }));
    for (const label of ["Empty", "About 25% left", "About 50% left", "About 75% left", "Full"]) expect(html).toContain(`>${label}</button>`);
    expect(html).not.toMatch(/[¼½] left/);
  });

  it("prints full for a full opening fill and the chip label for a closing fill", () => {
    const html = board();
    expect(html).toContain("opened full");
    expect(html).toContain("opened 60%");
    expect(html).not.toContain("opened 100%");
    expect(html).toContain("Kicked empty · closed");
    expect(html).not.toContain("Kicked empty · Empty");
    const [closed] = tapBoard.snapshot.history;
    expect(board({ ...tapBoard, snapshot: { ...tapBoard.snapshot, history: [{ ...closed, closing_fill: .5, close_reason: "Off flavor" }] } })).toContain("Off flavor · About 50% left · closed");
    expect(board({ ...tapBoard, snapshot: { ...tapBoard.snapshot, history: [{ ...closed, closing_fill: 1, close_reason: "Tapped by mistake" }] } })).toContain("Tapped by mistake · Full · closed");
  });
});

describe("Tap board polish (#1302)", () => {
  const render = (state = tapBoard) => renderToStaticMarkup(createElement(TapBoardView, { state, skus: tapBoardSkus, timeZone: "America/New_York", navigation: { locations: [{ value: "taproom", label: "Taproom" }], location: "taproom" } }));

  it("keeps legacy numbers visible and renders supplied actor names without inventing handles", () => {
    const state = { ...tapBoard, snapshot: { open: [{ ...tapBoard.snapshot.open[0], tap_number: "abc", opened_by_label: "Dana Brewer" }], history: [] } };
    const html = render(state);
    expect(html).toContain("abc");
    expect(html).toContain("Dana Brewer");
    expect(html).not.toContain("@Dana Brewer");
    expect(html).not.toMatch(/<[^>]*data-slot="empty"[^>]*>[\s\S]*No closed kegs yet/);
    expect(html).toContain("No closed kegs yet.");
  });

  it("uses a numeric keypad and withholds submit for an invalid tap number", () => {
    const state = editTapBoardSheet(openTapBoardSheet({ open: [], history: [] }, "tap", null, "taproom"), { skuId: tapBoardSkus[0].id });
    const sheet = { ...state.sheet!, fields: { ...state.sheet!.fields, tapNumber: "abc" } };
    const html = renderToStaticMarkup(createElement(TapKegView, { sheet, skus: tapBoardSkus, timeZone: "America/New_York" }));
    expect(html).toMatch(/inputMode="numeric"/i);
    expect(html).toMatch(/maxLength="80"/i);
    const submit = /<button\b[^>]*type="submit"[^>]*>/.exec(html)?.[0];
    expect(submit).toContain('disabled=""');
    const reasonId = /aria-describedby="([^"]+)"/.exec(submit!)?.[1];
    expect(reasonId).toBeDefined();
    expect(html).toContain(`<p id="${reasonId}"`);
    expect(html).not.toContain("9007199254740991");
    const swap = renderToStaticMarkup(createElement(TapKegView, { sheet: swapKeg, skus: tapBoardSkus, timeZone: "America/New_York" }));
    expect(swap).not.toContain("atomic swap");
    expect(swap).not.toContain("half-finished swap");
  });
});

describe("Unnumbered keg wording (#1481)", () => {
  const [closed] = tapBoard.snapshot.history;
  const board = (history = tapBoard.snapshot.history) => renderToStaticMarkup(createElement(TapBoardView, { state: { ...tapBoard, snapshot: { ...tapBoard.snapshot, history } }, skus: tapBoardSkus, timeZone: "America/New_York", navigation: { locations: [{ value: "taproom", label: "Taproom" }], location: "taproom" } }));

  it("heads a kick sheet Kick keg, never Kick tap unnumbered", () => {
    const unnumbered = { ...kickKeg, interval: { ...kickKeg.interval!, tap_number: null } };
    const html = renderToStaticMarkup(createElement(TapKegView, { sheet: unnumbered, skus: [], timeZone: "America/New_York" }));
    expect(html).toContain(">Kick keg<");
    expect(html).not.toContain("unnumbered");
    const numbered = renderToStaticMarkup(createElement(TapKegView, { sheet: { ...kickKeg, interval: { ...kickKeg.interval!, tap_number: "5" } }, skus: [], timeZone: "America/New_York" }));
    expect(numbered).toContain("Kick tap 5");
    const swap = renderToStaticMarkup(createElement(TapKegView, { sheet: { ...swapKeg, interval: { ...swapKeg.interval!, tap_number: null } }, skus: tapBoardSkus, timeZone: "America/New_York" }));
    expect(swap).not.toContain("unnumbered");
  });

  it("leaves the number out of an unnumbered history row and keeps a fill the reason does not say", () => {
    const html = board([{ ...closed, tap_number: null }]);
    expect(html).toContain(`>${closed.sku_name}</`);
    expect(html).not.toContain("Tap unnumbered");
    expect(board([{ ...closed, tap_number: "4" }])).toContain(`Tap 4 · ${closed.sku_name}`);
    expect(board([{ ...closed, close_reason: "Kicked empty", closing_fill: .25 }])).toContain("Kicked empty · About 25% left · closed");
  });
});

it("opens a new tap with no keg SKU chosen", () => {
  // One click must not tap the alphabetically first keg: the picker starts on its placeholder.
  for (const file of ["components/mgr/views/tap-board.tsx", "app/(app)/taproom/board/tap-board.tsx"]) {
    expect(readFileSync(file, "utf8")).not.toMatch(/openTapBoardSheet\([^)]*skus\[0\]/);
  }
});

describe("A swap refused because the board changed", () => {
  const { interval } = swapKeg;
  const refusal = "Keg already closed by Dana at 2026-09-08 14:00:00+00; refresh the tap board";
  const closed = { ...tapBoard.snapshot.history[0], ...interval!, closed_at: "2026-09-08T14:00:00Z", closed_by_label: "Dana" };

  /** Swaps the open keg, has the command refuse it, and returns the sheet as the taproom then reads it. */
  async function refusedSwap(history: () => Promise<unknown>, initial = tapBoard.snapshot) {
    live.values = [];
    live.run.mockImplementation(async (_name: string, _input: unknown, _done: unknown, options: { onFailure: (detail: CommandFailureDetail) => void }) => {
      options.onFailure({ kind: "definitive", status: 409, code: "conflict", message: refusal });
      return false;
    });
    live.load.mockImplementation((_brewery: string, name: string) => name === "list_tap_history" ? history() : Promise.resolve(name === "get_beer_overview" ? { taproomStock: [] } : []));
    drawBoard(initial).props.onOpen!("swap", interval);
    await drawBoard(initial).props.onSubmit!({ preventDefault() {} } as React.FormEvent<HTMLFormElement>);
    return renderToStaticMarkup(drawBoard(initial));
  }

  /** Whose keg it was and when it closed, once; the way back; and no verb that could be refused again (#2824). */
  function expectClosedSheet(html: string) {
    expect(html.match(/was already closed Sep 8, 2026, 10:00 AM by Dana\./g)).toHaveLength(1);
    expect(html).toContain(">Back to the tap board</button>");
    expect(html).not.toMatch(/type="submit"/);
    expect(html).toContain("<fieldset disabled");
    expect(html).not.toMatch(/swapped|Reload|leaves stock/);
  }

  it("says once who closed the keg and when, that the swap was not saved, and offers only the way back", async () => {
    const html = await refusedSwap(async () => [closed]);
    expectClosedSheet(html);
    expect(html).toContain("Your change was not saved.");
    expect(html).not.toContain(refusal);
  });

  it("goes back to the current board", async () => {
    await refusedSwap(async () => [closed]);
    const board = drawBoard();
    board.props.onClose!();
    expect(drawBoard().props.state).toMatchObject({ sheet: null, snapshot: { open: [], history: [closed] } });
  });

  it("keeps the refusal when the board could not be reloaded", async () => {
    expect(await refusedSwap(async () => { throw new Error("offline"); })).toContain(refusal);
  });

  it("says it once when an earlier refresh had the closed keg and the reload fails", async () => {
    const html = await refusedSwap(async () => { throw new Error("offline"); }, { ...tapBoard.snapshot, history: [closed] });
    expectClosedSheet(html);
    expect(html).toContain("Your change was not saved.");
    expect(html).not.toContain(refusal);
  });

  it("keeps the refusal when this keg is still open", async () => {
    expect(await refusedSwap(async () => [])).toContain(refusal);
  });

  const sheetOver = (sheet: typeof swapKeg) => renderToStaticMarkup(createElement(TapBoardView, { state: { sheet, snapshot: { open: [], history: [closed] } }, skus: tapBoardSkus, timeZone: "America/New_York", navigation: { locations: [], location: "taproom" } }));

  it("shows the same when a background refresh finds the keg closed before anything is sent", () => {
    for (const sheet of [swapKeg, { ...kickKeg, interval }]) {
      const html = sheetOver(sheet);
      expectClosedSheet(html);
      expect(html).not.toContain("Your change was not saved.");
    }
  });

  it("still says who closed the keg when the retry of an unanswered save is refused", async () => {
    await refusedSwap(async () => [closed]);
    const sent = { kind: "unknown", requestId: "frozen", payload: { openIntervalId: interval!.id, closeFill: 0, reason: "Kicked empty" } };
    live.values[0] = { snapshot: tapBoard.snapshot, sheet: { ...swapKeg, attempt: sent } };
    await drawBoard().props.onSubmit!({ preventDefault() {} } as React.FormEvent<HTMLFormElement>);
    const html = renderToStaticMarkup(drawBoard());
    expect(html).toContain("Your change was not saved.");
    expect(html.match(/was already closed Sep 8, 2026, 10:00 AM by Dana\./g)).toHaveLength(1);
    expect(html).toMatch(/type="submit"[^>]*>Retry unchanged</);
  });

  it("keeps Retry unchanged for an unanswered save, though history lists the keg as closed", () => {
    const payload = { openIntervalId: interval!.id, closeFill: 0 as const, reason: "Kicked empty" };
    const html = sheetOver({ ...swapKeg, attempt: { kind: "unknown", requestId: "frozen", payload } });
    expect(html).toMatch(/type="submit"[^>]*>Retry unchanged</);
    expect(html).not.toContain("Back to the tap board");
    expect(sheetOver({ ...swapKeg, attempt: { kind: "submitting", requestId: "frozen", payload } })).not.toContain("Back to the tap board");
  });
});
