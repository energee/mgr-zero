// tests/today-view.test.ts — Today rows keep a real dueAt and print it in the brewery's zone (#717).
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TodayView } from "../components/mgr/views/today";
import { QueueTable } from "../components/mgr/views/queue-table";
import { todayActions, todayWorkflow, toTodayViewProps } from "../lib/mgr/today-view";
import type { TodayItem } from "../lib/commands/today";
import { todaySales, todayTaproom, todayWarehouse } from "./fixtures/today";

const item = (subjectId: string, dueAt: string | null, reason: TodayItem["reason"] = "fermentation_reading_overdue"): TodayItem => ({
  reason,
  subjectType: "occupancy",
  subjectId,
  sourceVersion: "1",
  safeLabel: `FV-${subjectId}`,
  customerName: null,
  detail: "Reading due",
  amountCents: null,
  dueAt,
  href: `/cellar/${subjectId}`,
  recipientRoles: ["brewer"],
  assignedUserId: null,
});

const now = new Date("2026-10-08T18:00:00Z"); // 2:00 PM in New York
const timeZone = "America/New_York";

describe("Today row titles", () => {
  it("keeps the queue from shrinking away on a page taller than the screen", () => {
    const html = renderToStaticMarkup(createElement(TodayView, { model: todaySales }));
    expect(html).toMatch(/<div class="min-w-0 shrink-0"><div data-slot="table-container"/);
  });

  it("names the customer beside an order number, in its own column, so the row can be acted on (#1512)", () => {
    const order: TodayItem = { ...item("o1", null, "pick_due"), subjectType: "order", safeLabel: "ORD-0193", customerName: "Hillside Tavern" };
    const model = toTodayViewProps({ items: [order, item("2", null)], timeZone, now });
    expect(model.rows.map((r) => [r.title, r.customer])).toEqual([["ORD-0193", "Hillside Tavern"], ["FV-2", undefined]]);
  });
});

describe("Today states", () => {
  it("still says nothing is due when the only notice is an expired change", () => {
    const today = (noticeWaiting: boolean) => renderToStaticMarkup(createElement(TodayView, { model: toTodayViewProps({ items: [] }), notice: "AGENT CHANGES", noticeWaiting }));
    expect(today(false)).toContain("AGENT CHANGES");
    expect(today(false)).toContain("No tasks due in your queue");
    expect(today(true)).toContain("AGENT CHANGES");
    expect(today(true)).not.toContain("No tasks due in your queue");
  });
  it("keeps ingredient reconciliation separate for each turn and opens the batch, not a reading", () => {
    const pending: TodayItem = {
      ...item("record-1", null, "ingredients_pending"),
      subjectType: "brew_record", safeLabel: "B-0416",
      detail: "Turn 1 · brewed Oct 7, 2026", href: "/batches/batch",
      recipientRoles: ["admin", "brewer"],
    };
    const second = { ...pending, subjectId: "record-2", detail: "Turn 2 · brewed Oct 8, 2026" };
    const { rows } = toTodayViewProps({ items: [pending, second] });
    expect(rows.map(row => [row.key, row.detail])).toEqual([
      ["ingredients_pending:record-1", pending.detail],
      ["ingredients_pending:record-2", second.detail],
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({
        title: "B-0416", state: "Ingredients pending", verb: "Reconcile ingredients",
        href: "/batches/batch", tone: "attention", warning: true, icon: "beer",
      });
      expect(row).not.toHaveProperty("dueAt");
      expect(row).not.toHaveProperty("overdue");
      expect(row).not.toHaveProperty("orderId");
    }
    expect(todayWorkflow([pending, second])).toEqual({
      state: "work_due", attention: ["ingredients_pending"],
      actions: [{ command: "get_brew_record", label: "Review brew record" }],
    });
    const html = renderToStaticMarkup(createElement(TodayView, { model: { rows }, linkRows: true }));
    expect(html).toContain('href="/batches/batch"');
    expect(html).toContain("Ingredients pending");
    expect(html).toContain("Reconcile ingredients");
    expect(html).not.toContain("/reading");
  });
  it("routes an emptied tank to packaging reconciliation without inventing an overdue time", () => {
    const pending = {
      ...item("released", null, "packaging_pending"),
      detail: "B-0416 · emptied Oct 7, 2026 · 10.125 bbl awaiting reconciliation",
      href: "/packaging#pending-reconciliation",
    };
    const { rows } = toTodayViewProps({ items: [pending] });
    expect(rows[0]).toMatchObject({
      state: "Packaging pending", verb: "Reconcile packaging", tone: "attention",
      warning: true, icon: "package", href: pending.href, detail: pending.detail,
    });
    expect(rows[0].overdue).toBeUndefined();
    expect(todayWorkflow([pending, { ...pending, subjectId: "another" }])).toMatchObject({
      actions: [{ command: "list_late_packaging_sources", label: "Review pending packaging" }],
    });
    const markup = renderToStaticMarkup(createElement(TodayView, { model: { rows }, linkRows: true }));
    expect(markup).toContain('href="/packaging#pending-reconciliation"');
    expect(markup).toContain("Packaging pending");
  });
  it("names the step that opens for a picked transfer without relabeling wholesale shipments", () => {
    const picked = { ...item("o1", null, "ship_due"), subjectType: "order" as const, detail: "ship due · no ship date" };
    const { rows } = toTodayViewProps({ items: [
      { ...picked, href: "/orders/o1/complete" },
      { ...picked, subjectId: "o2", href: "/orders/o2/ship" },
    ] });
    expect(rows.map(row => row.verb)).toEqual(["Complete transfer", "Ship"]);
  });
  it("links to planned brews and runs and marks them Overdue only the following brewery day", () => {
    const run: TodayItem = {
      ...item("run-1", "2026-10-07T04:00:00Z", "packaging_overdue"),
      subjectType: "packaging_run", safeLabel: "RUN-0007 · Hazy IPA",
      detail: "planned Oct 7, 2026 · not started", href: "/packaging/run-1", recipientRoles: ["admin", "brewer"],
    };
    expect(toTodayViewProps({ items: [run], timeZone, now }).rows[0]).toMatchObject({
      title: "RUN-0007 · Hazy IPA", state: "Packaging due", overdue: true, detail: run.detail,
      verb: "View run", href: "/packaging/run-1", icon: "package",
    });
    expect(todayWorkflow([run]).actions).toEqual([{ command: "get_packaging_run", label: "Review packaging run" }]);
    const brew: TodayItem = { ...run, reason: "brew_due", subjectType: "batch", subjectId: "b1", safeLabel: "B-0001", href: "/batches/b1", detail: "planned Oct 7, 2026" };
    const rows = (at: string) => toTodayViewProps({ items: [brew, run], timeZone, now: new Date(at) }).rows;
    expect(rows("2026-10-08T03:59:59Z").map(row => row.overdue)).toEqual([undefined, undefined]);
    expect(rows("2026-10-08T04:00:00Z")).toMatchObject([{ state: "Brew due", overdue: true, verb: "View batch" }, { state: "Packaging due", overdue: true }]);
    expect(todayWorkflow([brew]).actions).toEqual([{ command: "get_brew_day", label: "Review batch" }]);
  });
  it("names uninvoiced shipped beer, and offers Add to route only where the row links there", () => {
    const shipped: TodayItem = {
      ...item("o1", null, "shipped_not_invoiced"), subjectType: "order",
      detail: "shipped, not invoiced · shipped Oct 7, 2026 · no route yet", href: "/routes/new?add=s1",
    };
    const { rows } = toTodayViewProps({ items: [shipped, { ...shipped, href: "/orders/o1" }] });
    expect(rows[0]).toMatchObject({ orderId: "o1", state: "Shipped, not invoiced", detail: "shipped Oct 7, 2026 · no route yet", warning: true });
    expect(rows.map(row => row.verb)).toEqual(["Add to route", "View order"]);
  });
  it("names each reason's state for the State column", () => {
    const model = toTodayViewProps({ items: [item("1", null, "pick_due"), item("2", null, "invoice_question")], timeZone, now });
    expect(model.rows.map((r) => r.state)).toEqual(["Pick due", "Question"]);
  });
});

describe("Today due times", () => {
  it("keeps dueAt and names overdue and upcoming times in the brewery zone", () => {
    const model = toTodayViewProps({
      items: [item("1", "2026-10-07T13:00:00Z"), item("2", "2026-10-08T16:30:00Z"), item("3", "2026-10-08T22:00:00Z")],
      timeZone,
      now,
    });
    // Overdue is the State column's badge and "Reading due" is the State, so the detail keeps only the time.
    expect(model.rows.map((r) => [r.dueAt, r.detail, r.overdue])).toEqual([
      ["2026-10-07T13:00:00Z", "since Oct 7, 2026, 9:00 AM", true],
      ["2026-10-08T16:30:00Z", "since 12:30 PM", true],
      ["2026-10-08T22:00:00Z", "due 6:00 PM", undefined],
    ]);
    // get_today words it in lower case; it still is the State.
    expect(toTodayViewProps({ items: [{ ...item("4", "2026-10-08T16:30:00Z"), detail: "reading due · FV4" }], timeZone, now }).rows[0].detail).toBe("FV4 · since 12:30 PM");
  });

  it("never invents a deadline for a task without dueAt", () => {
    const model = toTodayViewProps({ items: [item("1", null)], timeZone, now });
    expect(model.rows[0]).toMatchObject({ state: "Reading due", detail: "" });
    expect(model.rows[0]).not.toHaveProperty("dueAt");
  });

  it("adds no clock time to a date-only deadline such as a ship date", () => {
    const model = toTodayViewProps({ items: [{ ...item("1", "2026-10-08T04:00:00Z", "pick_due"), subjectType: "order", detail: "pick due · ships Oct 8, 2026" }], timeZone, now });
    expect(model.rows[0]).toMatchObject({ ships: "Oct 8, 2026", detail: "", dueAt: "2026-10-08T04:00:00Z" });
  });

  it("marks a ship or route date before the brewery's today as overdue (#993)", () => {
    // Ship dates arrive as midnight of their brewery day; Oct 7 is yesterday in New York.
    const model = toTodayViewProps({ items: [
      { ...item("1", "2026-10-07T04:00:00Z", "pick_due"), subjectType: "order", detail: "pick due · ships Oct 7, 2026" },
      { ...item("2", "2026-10-08T04:00:00Z", "submitted_order"), subjectType: "order", detail: "submitted · ships Oct 8, 2026" },
      { ...item("3", "2026-10-07T04:00:00Z", "submitted_order"), subjectType: "order", detail: "submitted · ships Oct 7, 2026" },
    ], timeZone, now });
    expect(model.rows.map((r) => [r.ships, r.overdue, r.warning])).toEqual([
      ["Oct 7, 2026", true, true],
      ["Oct 8, 2026", undefined, false],
      ["Oct 7, 2026", true, true],
    ]);
  });

  it("Warehouse Today draws an overdue pick row with the attention dot (#1037)", () => {
    // The test input builds this row through toTodayViewProps from a get_today item.
    const row = todayWarehouse.rows.find((r) => r.title === "ORD-0228");
    expect(row).toMatchObject({ customer: "Hillside Tavern", state: "Pick due", overdue: true, ships: "Sep 2, 2026", amount: "$1,240.00", detail: "", verb: "Pick", warning: true, icon: "package" });
    expect(row?.href).toBeUndefined();
  });

  it("needs the brewery zone to judge a date-only deadline", () => {
    expect(() => toTodayViewProps({ items: [item("1", "2026-10-07T04:00:00Z", "pick_due")], now })).toThrow(/time zone/);
  });
});

describe("Today order rows", () => {
  const order = (reason: TodayItem["reason"], dueAt: string | null, detail: string, amountCents: number | null): TodayItem =>
    ({ ...item("o1", dueAt, reason), subjectType: "order", detail, amountCents });

  it("draws the ship date and the order amount as their own cells, and keeps only what the detail adds", () => {
    const model = toTodayViewProps({ items: [
      order("pick_due", "2026-10-08T04:00:00Z", "pick due · ships Oct 8, 2026 · changed after pick", 24050),
      order("submitted_order", "2026-10-08T04:00:00Z", "submitted · ships Oct 8, 2026", 0),
      order("pick_due", null, "pick due · no ship date", null),
      order("restock_due", null, "restock staged beer", 1200),
    ], timeZone, now });
    expect(model.rows.map((r) => [r.ships, r.amount, r.detail])).toEqual([
      ["Oct 8, 2026", "$240.50", "changed after pick"],
      ["Oct 8, 2026", "$0.00", ""],
      [undefined, undefined, "no ship date"],
      [undefined, "$12.00", "restock staged beer"],
    ]);
  });

  it("leaves a non-order row's detail alone", () => {
    const model = toTodayViewProps({ items: [{ ...item("1", null, "invoice_question"), detail: "buyer asked: is this kegged?" }], timeZone, now });
    expect(model.rows[0]).toMatchObject({ detail: "buyer asked: is this kegged?" });
    expect(model.rows[0]).not.toHaveProperty("ships");
    expect(model.rows[0]).not.toHaveProperty("amount");
  });
});

describe("Sales queue context", () => {
  it.each([{ roles: ["sales"] }, { roles: ["admin"] }, { roles: ["sales", "taproom"] }])("opens sales lists without inventing due tasks for $roles", ({ roles }) => {
    const model = toTodayViewProps({ items: [], roles, actions: todayActions(roles) });
    expect(model.rows).toEqual([]);
    const html = renderToStaticMarkup(createElement(TodayView, { model, linkRows: true }));
    expect(html).toContain("No tasks due in your queue");
    expect(html).toContain("Drafts and open balances are in their own lists.");
    for (const href of ["/orders", "/customers", "/invoices", "/orders/new"]) expect(html).toContain(`href="${href}"`);
    expect(html).not.toContain("Overdue");
  });

  it.each([{ roles: ["taproom"] }, { roles: ["warehouse"] }, { roles: ["brewer"] }])("does not expose sales lists to $roles", ({ roles }) => {
    expect(toTodayViewProps({ items: [], roles }).salesLinks).toBeUndefined();
  });
});

describe("Today table", () => {
  it("shares the counterparty column with suppliers and omits empty detail", () => {
    const customer = "Three Rivers Beverage Distributing Company of Western Pennsylvania";
    const html = renderToStaticMarkup(createElement(QueueTable, { rows: [
      { key: "order", title: "ORD-1", customer, detail: "", verb: "Confirm" },
      { key: "po", title: "PO-1", supplier: "Malt supplier", detail: "", verb: "Receive" },
    ] }));
    const headings = html.slice(0, html.indexOf("</thead>"));
    expect(headings).toContain("Customer or supplier");
    expect(headings).not.toContain(">Supplier<");
    expect(headings).not.toContain(">Detail<");
    expect(html).toContain(`title="${customer}"`);
    expect(html).toContain("Malt supplier");
  });

  it.each(["brewer", "admin"])("opens New batch directly for %s", role => {
    expect(todayActions([role]).find(action => action.label === "New batch")?.href).toBe("/batches?new=1");
  });

  it("keeps one row per entry, with wrapping phone content and dense desktop cells", () => {
    const markup = renderToStaticMarkup(createElement(TodayView, { model: todaySales }));
    const body = markup.slice(markup.indexOf("<tbody"), markup.indexOf("</tbody>"));
    expect(body.match(/<tr\b/g)).toHaveLength(todaySales.rows.length);
    expect(body).toContain("whitespace-normal");
    expect(body).toContain("md:truncate");
    expect(body).toContain("flex flex-col gap-1");
  });

  it("heads its columns on the desk, and leaves out Customer when no row has one", () => {
    const heads = (model: typeof todaySales) => [...renderToStaticMarkup(createElement(TodayView, { model })).matchAll(/<th [^>]*>(.*?)<\/th>/g)].map((m) => m[1].replace(/<span class="sr-only">.*?<\/span>/g, ""));
    expect(heads(todaySales)).toEqual(["", "Item", "Customer", "State", "Ships", "Amount", "Detail", ""]);
    expect(heads(todayTaproom)).toEqual(["", "Item", "Detail", ""]);
  });
});
