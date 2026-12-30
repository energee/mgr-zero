// tests/reading-date.test.ts — which observation times record_fermentation_reading
// takes (#2735): none in the future, and in a tank none before the day it took the
// beer. A misdated reading would stay the tank's newest, or become its original gravity.
import { beforeAll, describe, expect, it } from "vitest";
import { admin, makeBrewery, makeStaffCtx } from "./helpers";
import { breweryToday, runCommand, type Ctx } from "@/lib/commands/registry";
import "@/lib/commands/all";
import { shiftDays } from "@/lib/mgr/release-view";

let owner: Ctx;
let brewer: Ctx;
let today: string;

beforeAll(async () => {
  const brewery = await makeBrewery();
  owner = await makeStaffCtx(brewery.id, "admin");
  brewer = await makeStaffCtx(brewery.id, "brewer");
  today = await breweryToday(brewer);
});

const vessel = async () =>
  (await runCommand("upsert_vessel", { name: `Tank ${crypto.randomUUID()}`, kind: "fermenter", capacityBbl: 30 }, owner) as { id: string }).id;
async function brew(brewedOn: string) {
  const batch = await runCommand("schedule_batch", { plannedOn: brewedOn, plannedBbl: 10 }, brewer) as { id: string };
  const day = await runCommand("record_brew_day", { actuals: [], confirmEmpty: true, batchId: batch.id, vesselId: await vessel(), initialBbl: 10, brewedOn }, brewer) as { occupancy: { id: string } };
  return { batchId: batch.id, occupancyId: day.occupancy.id };
}
const read = (target: { occupancyId: string } | { batchId: string }, at: string, requestId = crypto.randomUUID()) =>
  runCommand("record_fermentation_reading", { ...target, at, tempF: 66 }, brewer, { requestId, correlationId: requestId }) as Promise<{ id: string; at: string }>;
const minutesFromNow = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const noon = (date: string) => `${date}T12:00:00Z`;

describe("the time of a tank reading", () => {
  it("cannot be in the future, beyond ten minutes for a fast device clock", async () => {
    const { occupancyId, batchId } = await brew(shiftDays(today, -7));
    const refused = "a reading cannot be dated in the future";
    await expect(read({ occupancyId }, minutesFromNow(24 * 60))).rejects.toThrow(refused);
    await expect(read({ batchId }, minutesFromNow(24 * 60))).rejects.toThrow(refused);
    const requestId = crypto.randomUUID(), at = minutesFromNow(5);
    const saved = await read({ occupancyId }, at, requestId);
    expect(await read({ occupancyId }, at, requestId)).toEqual(saved);
  });

  it("cannot be before the day the tank took the beer; a batch reading that names no tank can", async () => {
    const brewedOn = shiftDays(today, -7);
    const { occupancyId, batchId } = await brew(brewedOn);
    await expect(read({ occupancyId }, noon(shiftDays(brewedOn, -1)))).rejects.toThrow("a reading cannot be dated before the tank held this beer");
    await expect(read({ occupancyId }, noon(brewedOn))).resolves.toBeTruthy();
    await expect(read({ batchId }, noon(shiftDays(brewedOn, -1)))).resolves.toBeTruthy();
  });

  it("can be now in a tank whose start is dated ahead", async () => {
    const { occupancyId } = await brew(today);
    await admin.from("vessel_occupancies").update({ started_at: minutesFromNow(48 * 60) }).eq("id", occupancyId).throwOnError();
    await expect(read({ occupancyId }, minutesFromNow(0))).resolves.toBeTruthy();
  });

  it("can be earlier on the day a transfer filled the tank", async () => {
    const { occupancyId } = await brew(shiftDays(today, -7));
    const moved = await runCommand("record_cellar_transfer", { fromOccupancyId: occupancyId, toVesselId: await vessel(), volumeBbl: 10, lossBbl: 0 }, brewer) as { to_occupancy: { id: string } };
    // The brewery's zone decides the day; a minute before the transfer is the same day except just after midnight.
    await expect(read({ occupancyId: moved.to_occupancy.id }, minutesFromNow(-1))).resolves.toBeTruthy();
  });
});
