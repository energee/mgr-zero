// tests/void-reading.test.ts — void_fermentation_reading: a mistyped or misplaced
// reading leaves fermentation_readings, so every figure and guard stops using it,
// and stays in the log with its reason. A replacement keeps the original time and
// tank, which is the only way to fix a completed batch: it takes no new readings.
import { beforeAll, describe, expect, it } from "vitest";
import { admin, ins, makeBrewery, makeStaffCtx, sql } from "./helpers";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import "@/lib/commands/all";

type Row = { id: string; at: string; temp_f: number | null; gravity_plato: number | null; ph: number | null; note: string | null; vessel_name: string | null; void_reason?: string };
let breweryId: string;
let owner: Ctx;
let brewer: Ctx;

beforeAll(async () => {
  breweryId = (await makeBrewery()).id;
  owner = await makeStaffCtx(breweryId, "admin");
  brewer = await makeStaffCtx(breweryId, "brewer");
});

const vessel = async (kind = "fermenter") =>
  (await runCommand("upsert_vessel", { name: `Tank ${crypto.randomUUID()}`, kind, capacityBbl: 30 }, owner) as { id: string }).id;
async function brew() {
  const batch = await runCommand("schedule_batch", { plannedOn: "2026-10-01", plannedBbl: 10 }, brewer) as { id: string };
  const vesselId = await vessel();
  const day = await runCommand("record_brew_day", { actuals: [], confirmEmpty: true, batchId: batch.id, vesselId, initialBbl: 10, brewedOn: "2026-10-01" }, brewer) as { occupancy: { id: string } };
  return { batchId: batch.id, occupancyId: day.occupancy.id, vesselId };
}
const read = async (occupancyId: string, at: string, values: { tempF?: number; gravityPlato?: number; ph?: number; note?: string }) =>
  (await runCommand("record_fermentation_reading", { occupancyId, at, ...values }, brewer) as { id: string }).id;
const correct = (input: Record<string, unknown>, ctx = brewer, requestId: string = crypto.randomUUID()) =>
  runCommand("void_fermentation_reading", { reason: "Typed wrong", ...input }, ctx, { requestId, correlationId: requestId }) as Promise<{ readingId: string; replacementId: string | null }>;
const log = (input: Record<string, unknown>) => runCommand("list_fermentation_readings", input, brewer) as Promise<Row[]>;
const complete = async (batchId: string) => {
  const reviewed = await runCommand("get_batch_completion_preview", { batchId }, brewer) as { inTankBbl: number; inTankRequiresConfirmation: boolean };
  await runCommand("complete_batch", { batchId, ...(reviewed.inTankRequiresConfirmation && { confirmInTankBbl: Number(reviewed.inTankBbl) }) }, brewer);
};
const finished = async (batchId: string) =>
  (await runCommand("list_batch_history", { status: "completed" }, brewer) as { rows: { id: string; og_reading: { gravity_plato: number } | null; fg_reading: { gravity_plato: number } | null }[] }).rows.find(row => row.id === batchId)!;

describe("void_fermentation_reading", () => {
  it("takes a voided reading out of the log's live rows and keeps it, with its reason, when voided rows are asked for", async () => {
    const { batchId, occupancyId } = await brew();
    await read(occupancyId, "2026-10-02T12:00:00Z", { tempF: 66, gravityPlato: 14 });
    const bad = await read(occupancyId, "2026-10-03T12:00:00Z", { tempF: 67, gravityPlato: 25, note: "from the wrong tank" });
    expect(await correct({ readingId: bad, reason: "  Read on the wrong tank  " })).toEqual({ readingId: bad, replacementId: null });

    expect((await log({ occupancyId })).map(row => row.gravity_plato)).toEqual([14]);
    for (const scope of [{ occupancyId }, { batchId }]) {
      expect(await log({ ...scope, voided: true })).toMatchObject([
        { id: bad, gravity_plato: 25, note: "from the wrong tank", void_reason: "Read on the wrong tank", vessel_name: expect.stringContaining("Tank ") },
        { gravity_plato: 14, vessel_name: expect.stringContaining("Tank ") },
      ]);
    }
  });

  it("corrects the final gravity of a completed batch, which takes no new reading", async () => {
    const { batchId, occupancyId } = await brew();
    await read(occupancyId, "2026-10-02T12:00:00Z", { gravityPlato: 14 });
    const typo = await read(occupancyId, "2026-10-12T12:00:00Z", { tempF: 68, gravityPlato: 24, note: "final" });
    await complete(batchId);
    expect((await finished(batchId)).fg_reading).toMatchObject({ gravity_plato: 24 });
    await expect(runCommand("record_fermentation_reading", { batchId, at: "2026-10-12T12:00:00Z", gravityPlato: 2.4 }, brewer)).rejects.toThrow(/batch is closed/);

    const { replacementId } = await correct({ readingId: typo, replacement: { tempF: 68, gravityPlato: 2.4, note: "final" } });
    expect(await finished(batchId)).toMatchObject({ og_reading: { gravity_plato: 14 }, fg_reading: { id: replacementId, gravity_plato: 2.4 } });
    const [right, wrong] = await log({ batchId, voided: true });
    expect(right).toMatchObject({ id: replacementId, at: wrong.at, temp_f: 68, gravity_plato: 2.4, ph: null, note: "final" });
    expect(wrong).toMatchObject({ id: typo, gravity_plato: 24, void_reason: "Typed wrong" });
    expect(right).not.toHaveProperty("void_reason");
  });

  it("stops the current gravity, the overdue rule and the release weight from using it", async () => {
    const { batchId, occupancyId } = await brew();
    await read(occupancyId, "2026-10-02T12:00:00Z", { gravityPlato: 14 });
    const bad = await read(occupancyId, "2026-10-04T12:00:00Z", { gravityPlato: 30 });
    const weight = () => Number(sql(`select private.batch_lb_per_bbl('${batchId}')`, true)[0]);
    const heavy = weight();
    const due = async () => (await runCommand("get_today", { occupancyId, now: "2026-12-01T00:00:00Z" }, brewer) as { dueAt: string }[])[0].dueAt;
    const before = await due();
    await correct({ readingId: bad });

    const open = (await runCommand("list_batches", { readings: true, open: true }, brewer) as { id: string; active_occupancies: { current_gravity: { gravity_plato: number }; latest_reading: { gravity_plato: number } }[] }[]).find(row => row.id === batchId)!;
    expect(open.active_occupancies[0]).toMatchObject({ current_gravity: { gravity_plato: 14 }, latest_reading: { gravity_plato: 14 } });
    expect(Date.parse(before) - Date.parse(await due())).toBe(2 * 24 * 60 * 60 * 1000);
    expect(weight()).toBeLessThan(heavy);
  });

  it("sends the Slack reminder again when the void makes the tank overdue again", async () => {
    const id = breweryId.slice(0, 8);
    const inst = await ins("chat_installations", { brewery_id: breweryId, provider: "slack", external_installation_id: `T-${id}`, display_label: "Demo", state: "active", installer_user_id: owner.userId, token_store_key: `slack:installation:T-${id}` });
    await ins("chat_user_links", { brewery_id: breweryId, installation_id: inst.id, provider: "slack", external_user_id: `U-${id}`, user_id: brewer.userId, state: "active", linked_at: new Date().toISOString() });
    await ins("notification_destinations", { brewery_id: breweryId, installation_id: inst.id, kind: "personal", external_destination_id: `D-${id}`, user_id: brewer.userId, privacy_class: "direct" });
    const { occupancyId } = await brew();
    await read(occupancyId, "2026-10-02T12:00:00Z", { gravityPlato: 14 });
    // One scan, then each reminder this tank has had: its state and how many Slack messages it queued.
    const scan = async () => {
      expect((await admin.rpc("scan_chat_notification_occurrences", { p_brewery: breweryId, p_now: "2026-10-05T12:00:00Z" })).error).toBeNull();
      const { data } = await admin.from("notification_occurrences").select("state, notification_deliveries(id)")
        .eq("brewery_id", breweryId).eq("subject_id", occupancyId).order("created_at").throwOnError();
      return data.map(reminder => [reminder.state, reminder.notification_deliveries.length]);
    };
    expect(await scan()).toEqual([["active", 1]]);
    const wrongTank = await read(occupancyId, "2026-10-05T11:00:00Z", { gravityPlato: 9 });
    expect(await scan()).toEqual([["resolved", 1]]);
    await correct({ readingId: wrongTank });
    expect(await scan()).toEqual([["resolved", 1], ["active", 1]]);
    expect(await scan()).toEqual([["resolved", 1], ["active", 1]]);
  });

  it("stops it from blocking a backdated transfer", async () => {
    const { occupancyId } = await brew();
    const late = await read(occupancyId, "2026-10-10T12:00:00Z", { tempF: 60 });
    const move = async () => runCommand("record_cellar_transfer", { fromOccupancyId: occupancyId, toVesselId: await vessel("brite"), volumeBbl: 10, transferredOn: "2026-10-05" }, brewer);
    await expect(move()).rejects.toThrow(/has entries after/);
    await correct({ readingId: late });
    await expect(move()).resolves.toBeTruthy();
  });

  it("replays one request, refuses a second void, and needs a reason and a measurement", async () => {
    const { occupancyId } = await brew();
    const bad = await read(occupancyId, "2026-10-02T12:00:00Z", { gravityPlato: 14 });
    const requestId = crypto.randomUUID();
    await expect(correct({ readingId: bad, reason: "  " })).rejects.toThrow();
    await expect(correct({ readingId: bad, replacement: { note: "nothing measured" } })).rejects.toThrow(/needs a temperature, gravity or pH/);
    const first = await correct({ readingId: bad, replacement: { gravityPlato: 13 } }, brewer, requestId);
    expect(await correct({ readingId: bad, replacement: { gravityPlato: 13 } }, brewer, requestId)).toEqual(first);
    await expect(correct({ readingId: bad })).rejects.toThrow(/already voided/);
    expect(await log({ occupancyId, voided: true })).toHaveLength(2);
  });

  it("is refused to Sales and to another brewery", async () => {
    const { occupancyId } = await brew();
    const readingId = await read(occupancyId, "2026-10-02T12:00:00Z", { gravityPlato: 14 });
    await expect(correct({ readingId }, await makeStaffCtx(breweryId, "sales"))).rejects.toThrow(/permission denied/);
    await expect(correct({ readingId }, await makeStaffCtx((await makeBrewery()).id, "admin"))).rejects.toThrow(/reading not found/);
    expect(await log({ occupancyId })).toHaveLength(1);
  });
});
