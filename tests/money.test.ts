// tests/money.test.ts — dollars field text to integer cents, the inverse of dollarsInput (#764).
import { describe, expect, it } from "vitest";
import { dollarsInput, priceText, toCents } from "@/lib/mgr/money";

describe("toCents", () => {
  it("rounds a dollars string to whole cents", () => {
    expect(toCents("12.5")).toBe(1250);
    expect(toCents("0.07")).toBe(7);
    expect(toCents("3")).toBe(300);
  });
  it("rounds decimal unit costs at the half-cent boundary", () => {
    expect(toCents("1.005")).toBe(101);
    expect(toCents("10.075")).toBe(1008);
    expect(toCents("10.0749")).toBe(1007);
  });
  it("reads an empty field as no value", () => expect(toCents("")).toBeUndefined());
  it("reads a purchase price as money, with the fraction of a cent when it has one", () => {
    expect([145000, 8.25, 123456.5].map(priceText)).toEqual(["$1,450.00", "$0.0825", "$1,234.5650"]);
  });
  it("round-trips dollarsInput", () => expect(toCents(dollarsInput(1999))).toBe(1999));
});
