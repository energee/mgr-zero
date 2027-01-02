// tests/kept-entries.test.ts — entries kept in the tab wait for a fresh copy of their page (#2730, #2757, #2769): Back
// draws the page from Next.js's cache, which misses what someone else saved meanwhile.
import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
import type * as ReactModule from "react";
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({ slots: [] as unknown[], next: 0, effects: [] as (() => void)[], refresh: vi.fn(), scrolled: vi.fn() }));
vi.mock("react", async importOriginal => ({
  ...await importOriginal<typeof ReactModule>(),
  useState: (initial: unknown) => {
    const slot = h.next++;
    if (!(slot in h.slots)) h.slots[slot] = initial;
    return [h.slots[slot], (value: unknown) => { h.slots[slot] = value; }];
  },
  useLayoutEffect: (effect: () => void) => { h.effects.push(effect); },
  useEffect: (effect: () => void) => { h.effects.push(effect); },
  useRef: () => ({ current: { scrollIntoView: h.scrolled } }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: h.refresh }) }));
vi.mock("@/lib/brewery-provider", () => ({ useCommandContext: () => ({ actorId: "actor", breweryId: "brewery" }) }));

import { DraftNotice } from "@/components/mgr/draft-notice";
import { KeptEntries, UncheckedNotice } from "@/components/mgr/kept-entries";

const key = "mgr:receive:actor:brewery:po";
type Shown = ReactElement<{ value: boolean; children: [ReactNode, ReactElement<{ inert: boolean; children: ReactNode }>] }>;
/** One copy of the page as the server draws it: a new object each time it is read. */
const copy = (text: string) => ({ text }) as unknown as ReactNode;
function draw(page: ReactNode) {
  h.next = 0;
  const { value, children: [notice, form] } = (KeptEntries({ form: "receive", recordId: "po", children: page }) as Shown).props;
  return { checked: value, held: form.props.inert, drawnAs: form.key, notice, said: notice ? renderToStaticMarkup(notice) : "" };
}
/** Opens the page on this copy, as Back or a reload does, and lets the first check run. */
async function open(page: ReactNode) {
  h.slots = []; h.effects = [];
  draw(page);
  h.effects.forEach(effect => effect());
  await answered();
  return draw(page);
}
const answered = () => new Promise(resolve => setTimeout(resolve));

let tab: Map<string, string>;
let reach: ReturnType<typeof vi.fn>;
beforeEach(() => {
  tab = new Map();
  reach = vi.fn(async () => new Response());
  h.refresh.mockReset(); h.scrolled.mockReset();
  vi.stubGlobal("fetch", reach);
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => tab.get(k) ?? null });
  return () => { vi.unstubAllGlobals(); };
});

it("reads nothing again when no entries are kept, so the form is ready at once", async () => {
  const view = await open(copy("page"));
  expect(view).toMatchObject({ held: false, checked: true, said: "" });
  expect(reach).not.toHaveBeenCalled();
  expect(h.refresh).not.toHaveBeenCalled();
});

it("holds the form until a new copy of the page is here, then draws it afresh and lets it restore", async () => {
  tab.set(key, "kept");
  const cached = copy("cached");
  const waiting = await open(cached);
  expect(waiting).toMatchObject({ held: true, checked: false });
  expect(waiting.said).toContain("Checking what you had entered");
  expect(h.refresh).toHaveBeenCalledTimes(1);
  // Drawing the same copy again is not an answer, and asks for nothing more.
  expect(draw(cached).held).toBe(true);
  const fresh = draw(copy("fresh"));
  expect(fresh).toMatchObject({ held: false, checked: true, said: "" });
  // Another key: the form starts again from the new copy, and keeps running through later refreshes.
  expect(fresh.drawnAs).not.toBe(waiting.drawnAs);
  expect(draw(copy("later")).drawnAs).toBe(fresh.drawnAs);
  expect(h.refresh).toHaveBeenCalledTimes(1);
  expect(tab.get(key)).toBe("kept");
});

it("keeps the entries and says that they could not be checked when MGR does not answer, until Check again works", async () => {
  tab.set(key, "kept");
  reach.mockRejectedValue(new TypeError("Failed to fetch"));
  const cached = copy("cached");
  const view = await open(cached);
  expect(view).toMatchObject({ held: true, checked: false });
  expect(view.said).toMatch(/role="alert"[\s\S]*could not be checked/);
  // Next.js leaves the page when a refresh fails, so none is asked for.
  expect(h.refresh).not.toHaveBeenCalled();
  expect(tab.get(key)).toBe("kept");
  reach.mockResolvedValue(new Response());
  (view.notice as ReactElement<{ onCheckAgain: () => void }>).props.onCheckAgain();
  await answered();
  expect(draw(cached)).toMatchObject({ held: true });
  expect(h.refresh).toHaveBeenCalledTimes(1);
  expect(draw(copy("fresh"))).toMatchObject({ held: false, checked: true });
});

it("lets the form say that kept entries cannot be read when storage is blocked", async () => {
  vi.stubGlobal("sessionStorage", { getItem: () => { throw new Error("blocked"); } });
  await open(copy("cached"));
  expect(draw(copy("fresh"))).toMatchObject({ held: false, checked: true });
});

it.each([
  ["edit-draft", "orders/[id]/edit/page.tsx", "EditDraftForm"],
  ["ship", "orders/[id]/ship/page.tsx", "ShipForm"],
  ["ship", "orders/[id]/complete/page.tsx", "ShipForm"],
  ["receive", "purchase-orders/[id]/page.tsx", "ReceiveForm"],
  ["brew-day", "batches/[id]/page.tsx", "PlannedBatchForms"],
  ["brew-turn", "batches/[id]/page.tsx", "RecordBrewDayForm"],
  ["order-lines", "orders/[id]/order-detail.tsx", "OrderLinesForm"],
  ["recipe", "recipes/[id]/page.tsx", "RecipeEditor"],
])("wraps the %s form on %s", (form, page, component) => {
  expect(readFileSync(`app/(app)/${page}`, "utf8")).toMatch(new RegExp(`<KeptEntries form="${form}" recordId=\\{[\\w.]+\\}>\\s*<${component}\\b`));
});

it("brings each message about the check into view, because the form takes nothing until it is done", () => {
  const messages = [false, true].map(unanswered => UncheckedNotice({ unanswered, onCheckAgain() {} }));
  for (const message of messages) {
    h.effects = []; h.scrolled.mockReset();
    renderToStaticMarkup(message);
    h.effects.forEach(effect => effect());
    // "nearest" leaves the page alone when the message is on screen already, so one after the other is one move.
    expect(h.scrolled).toHaveBeenCalledExactlyOnceWith({ block: "nearest" });
  }
  // Drawn as two messages: someone who scrolled away while waiting is brought back to the second.
  expect(messages[0].key).not.toBe(messages[1].key);
});

it("brings a notice about kept entries into view, but not one that appears while someone types", () => {
  h.effects = [];
  renderToStaticMarkup(DraftNotice({ children: "Restored" }));
  h.effects.forEach(effect => effect());
  expect(h.scrolled).toHaveBeenCalledExactlyOnceWith({ block: "nearest" });
  h.effects = [];
  renderToStaticMarkup(DraftNotice({ children: "Could not be kept", whileTyping: true }));
  h.effects.forEach(effect => effect());
  expect(h.scrolled).toHaveBeenCalledTimes(1);
});
