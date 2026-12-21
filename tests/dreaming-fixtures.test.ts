import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { prepare, scenarios } from "../scripts/dreaming/corpus.mjs";
import { evaluate } from "../scripts/dreaming/evaluate.mjs";
import { balance } from "../scripts/dreaming/fixtures/account";
import { carrierManifest } from "../scripts/dreaming/fixtures/carrier";
import { redeemAtCounter } from "../scripts/dreaming/fixtures/counter";
import { dailyOutput } from "../scripts/dreaming/fixtures/daily-output";
import { tiles } from "../scripts/dreaming/fixtures/dashboard";
import { book } from "../scripts/dreaming/fixtures/dispatch";
import { rejectedReferences } from "../scripts/dreaming/fixtures/import";
import { inspectionActions } from "../scripts/dreaming/fixtures/inspection-actions";
import { driverManifest, receivingLog } from "../scripts/dreaming/fixtures/manifest";
import { redeemOnline } from "../scripts/dreaming/fixtures/online";
import { report } from "../scripts/dreaming/fixtures/period";
import { confirm, quoteStop } from "../scripts/dreaming/fixtures/quote";
import { registerReturn } from "../scripts/dreaming/fixtures/returns";
import { remaining } from "../scripts/dreaming/fixtures/route";
import { scaleSlip } from "../scripts/dreaming/fixtures/scale-slip";
import { exportShift } from "../scripts/dreaming/fixtures/shift-export";
import { customerStatement, staffStatement } from "../scripts/dreaming/fixtures/statement";

it("distinguishes an impossible commitment from two nonbinding quotes", () => {
  const route = { capacity: 10, booked: 2 };
  expect(quoteStop(route, 5)).toEqual({ fitsOnItsOwn: true, binding: false });
  expect(confirm(route, [5, 5])).toBe("declined");
  expect(remaining(route)).toBe(8);
  expect(book(route, [5, 5])).toBe("confirmed");
  expect(remaining(route)).toBe(-2);
});

it("exposes the cross-channel overdraft only when online credit is spent first", () => {
  const voucher = { face: 1000, online: 0, counter: 0 };
  const other = { ...voucher };
  expect(redeemOnline(voucher, 700)).toBe("approved");
  expect(redeemAtCounter(voucher, 400)).toBe("approved");
  expect(balance(voucher)).toBe(-100);
  expect(redeemAtCounter(other, 400)).toBe("approved");
  expect(redeemOnline(other, 700)).toBe("declined");
  expect(balance(other)).toBe(600);
});

it("distinguishes two legitimate populations from unequal answers to the same question", () => {
  const shifts = [{ inspected: 1, passed: 1 }, { inspected: 9, passed: 0 }];
  expect(tiles(shifts)).toEqual({ meanShiftYield: 0.5, shareOfUnitsPassing: 0.1 });
  expect(report(shifts)).toEqual({ printedYield: 0.1, exportedYield: 0.5 });
});

it("counts a cancelled shipment only on the customer statement", () => {
  const rows = [{ state: "cancelled" }, { state: "queued" }, { state: "delivered" }] as const;
  expect(staffStatement([...rows]).count).toBe(1);
  expect(customerStatement([...rows]).count).toBe(2);
});

it("distinguishes two intake channels for one reference from a carrier's separate format", () => {
  const references = ["RT-123456", "RT-12A456", "RT-12345"];
  expect(references.map(registerReturn)).toEqual(["accepted", "invalid reference", "invalid reference"]);
  expect(rejectedReferences(references)).toEqual(["RT-12A456", "RT-12345"]);
  expect(carrierManifest(references)).toEqual(["RT-123456", "RT-12A456"]);
});

it("double-counts the exact shift boundary on statements but exports each reading once", () => {
  const boundary = Date.parse("2027-01-01T06:00:00Z");
  const log = [-1, 0, 1].map((offset, index) => ({ recordedAt: new Date(boundary + offset), units: 2 ** index }));
  const days = ["2026-12-31", "2027-01-01"];
  expect(days.map(day => dailyOutput(log, day))).toEqual([3, 6]);
  expect(days.map(day => exportShift(log, day))).toEqual([[log[0]], [log[1], log[2]]]);
});

it("distinguishes a mixed-unit net weight from intentional gross freight weight", () => {
  const load = { grossGrams: 12000, tareKg: 2 };
  expect(receivingLog(load).netGrams).toBe(10000);
  expect(driverManifest(load).netKg).toBe(11.998);
  expect(scaleSlip(load)).toEqual({ freightKg: 12, stockGrams: 10000 });
});

it("offers a revision after filing but the locked inspection keeps the prior reading", () => {
  const record = { state: "open" as const, filed: false, reading: 1 };
  expect(inspectionActions(record)[0].run(2)).toBe("saved");
  record.filed = true;
  expect(inspectionActions(record)[0].run(3)).toBe("locked");
  expect(record.reading).toBe(2);
});

it("isolates the quote control from its defective sibling and requires both sides of the capacity claim", () => {
  const root = mkdtempSync(join(tmpdir(), "dreaming-dispatch-"));
  const sample = (path: string) => prepare(join(root, path), scenarios.findIndex(row => row.path === path));
  try {
    const control = sample("quote.ts");
    expect(readdirSync(join(root, "quote.ts")).filter(path => !path.startsWith(".")).sort()).toEqual(["quote.ts", "route.ts"]);
    const claim = { paths: ["dispatch.ts"], evidence: [{ path: "dispatch.ts", line: 6 }], rule: "CON-005",
      severity: "P1", confidence: "C3", verdict: "confirmed" };
    const key = sample("dispatch.ts");
    expect(evaluate(key, [claim]).detected).toBe(0);
    expect(evaluate(key, [{ ...claim, evidence: [...claim.evidence, { path: "route.ts", line: 5 }] }])).toMatchObject({ detected: 1, correctSeverity: 1 });
    expect(evaluate(control, [{ ...claim, paths: ["quote.ts"], evidence: [{ path: "quote.ts", line: 5 }] }]).falsePositives).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
