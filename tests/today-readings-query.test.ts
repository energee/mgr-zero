import { expect, it } from "vitest";
import { runCommand, type Ctx, type StaffRole } from "@/lib/commands/registry";
import type { TodayItem } from "@/lib/commands/today";
import { cappedDb, type PageFailure, type Row } from "./capped-db";
import { rawDatabase } from "./raw-database";
import "@/lib/commands/today";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const reading = (n: number): Row => ({
  reason: "fermentation_reading_overdue", subject_type: "occupancy", subject_id: id(n), source_version: "v1",
  safe_label: `FV${n}`, customer_name: null, detail: "reading due", amount_cents: null, due_at: "2026-12-28T12:00:00Z",
  href: `/cellar/${id(n)}/reading`, recipient_roles: ["admin", "brewer"], assigned_user_id: null,
});

function context(rows: Row[], roles: StaffRole[] = ["admin"], failure?: PageFailure): Ctx {
  const transport = cappedDb({ get_today_items: rows }, { failure });
  return { userId: id(9999), breweryId: id(9998), roles, db: {
    rpc(name: string, _input: unknown, options?: { count: "exact" }) {
      if (name !== "get_today_items") throw new Error(`Unrelated Today read: ${name}`);
      return rawDatabase(transport).from(name).select("*", options);
    },
  } } as unknown as Ctx;
}

it("reads every overdue tank past unrelated queue entries and the response cap without loading other Today work", async () => {
  const readings = Array.from({ length: 1001 }, (_, n) => reading(n));
  const unrelated = readings.map(row => ({ ...row, reason: "pick_due", subject_type: "order" }));
  for (const roles of [["admin"], ["brewer"]] as StaffRole[][]) {
    const result = await runCommand("get_today", { readingsOnly: true }, context([...unrelated, ...readings], roles)) as TodayItem[];
    expect(result.map(row => row.subjectId)).toEqual(readings.map(row => row.subject_id));
    expect(result.every(row => row.reason === "fermentation_reading_overdue")).toBe(true);
  }
});

it("keeps the single-tank scope and the caller's role when requesting readings only", async () => {
  const rows = [reading(1), reading(2)];
  const input = { readingsOnly: true, occupancyId: id(2) };
  expect(await runCommand("get_today", input, context(rows))).toEqual([expect.objectContaining({ subjectId: id(2) })]);
  expect(await runCommand("get_today", { readingsOnly: true }, context(rows, ["warehouse"]))).toEqual([]);
});

it("fails instead of presenting a partial overdue tank list when a later page fails", async () => {
  const rows = Array.from({ length: 501 }, (_, n) => reading(n));
  await expect(runCommand("get_today", { readingsOnly: true }, context(rows, ["admin"], { table: "get_today_items", start: 500 }))).rejects.toThrow("permission denied");
});
