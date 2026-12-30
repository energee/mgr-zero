import { describe, expect, it } from "vitest";
import { deliveryOutcomeState, refusalCorrectionNote, refusalCorrectionState } from "@/lib/mgr/confirm-delivery-view";

const lines = [{ key: "kegs", title: "Fictional IPA", qty: "2" }];
const draft = { refused: {}, signedBy: "Pat", reason: "customer_refused", note: "", transferRefused: false };

describe("delivery refusal draft (#1386)", () => {
  it.each(["-1", "3", "0.001", "1e0", "2E0", "", "+1", "NaN", "Infinity", "9007199254740992"])("rejects %s without an impossible Accepted count", (value) => {
    const state = deliveryOutcomeState(lines, { ...draft, refused: { kegs: value } });
    expect(state.rows[0]).toMatchObject({ value, accepted: null, error: expect.stringContaining("0 to 2") });
    expect(state.reason).not.toBeNull();
    expect(state.refused).toEqual([]);
    expect(state.fullRefusal).toBe(false);
  });

  it.each([undefined, "0"])("preserves no-refusal semantics for %s", value => {
    const state = deliveryOutcomeState(lines, { ...draft, refused: value === undefined ? {} : { kegs: value }, reason: "" });
    expect(state.rows[0]).toMatchObject({ value: "0", accepted: 2, error: undefined });
    expect(state).toMatchObject({ refused: [], hasRefusal: false, fullRefusal: false, reason: null });
  });

  it("requires Received by for accepted beer, including partial refusals", () => {
    expect(deliveryOutcomeState(lines, { ...draft, signedBy: " " }).reason).toContain("Received by");
    const state = deliveryOutcomeState(lines, { ...draft, signedBy: "", refused: { kegs: "1" } });
    expect(state).toMatchObject({ refused: [{ orderLineId: "kegs", qty: 1 }], hasRefusal: true, fullRefusal: false });
    expect(state.reason).toContain("Received by");
    expect(state.rows[0].accepted).toBe(1);
  });

  it("permits full refusal without a receiver, but still requires its reason and other note", () => {
    const full = { ...draft, signedBy: "", refused: { kegs: "2" } };
    expect(deliveryOutcomeState(lines, full)).toMatchObject({ fullRefusal: true, reason: null, refused: [{ orderLineId: "kegs", qty: 2 }] });
    expect(deliveryOutcomeState(lines, { ...full, reason: "" }).reason).toContain("refusal reason");
    expect(deliveryOutcomeState(lines, { ...full, reason: "other" }).reason).toContain("refusal note");
    expect(deliveryOutcomeState(lines, { ...full, reason: "other", note: "Wrong address" }).reason).toBeNull();
  });

  it("requires every line to be valid and fully refused before omitting Received by", () => {
    const two = [...lines, { key: "cases", title: "Fictional cases", qty: "3" }];
    expect(deliveryOutcomeState(two, { ...draft, signedBy: "", refused: { kegs: "2", cases: "4" } })).toMatchObject({ fullRefusal: false, reason: expect.any(String) });
    expect(deliveryOutcomeState(two, { ...draft, signedBy: "", refused: { kegs: "2", cases: "3" } })).toMatchObject({ fullRefusal: true, reason: null });
  });

  it("allows a fractional shipped case to be fully refused without a receiver", () => {
    const state = deliveryOutcomeState([{ key: "cases", title: "Half case", qty: "0.5" }], {
      ...draft, signedBy: "", refused: { cases: "0.5" },
    });
    expect(state).toMatchObject({ fullRefusal: true, reason: null, refused: [{ orderLineId: "cases", qty: 0.5 }] });
    expect(state.rows[0]).toMatchObject({ accepted: 0, error: undefined });
  });

  it("shows a partial fractional acceptance without floating-point tails", () => {
    const state = deliveryOutcomeState([{ key: "cases", title: "Cases", qty: "0.3" }], {
      ...draft, refused: { cases: "0.2" },
    });
    expect(state.rows[0].accepted).toBe(0.1);
    expect(state.fullRefusal).toBe(false);
    expect(state.reason).toBeNull();
  });

  it("preserves transfer refusal and receipt requirements", () => {
    expect(deliveryOutcomeState(lines, { ...draft, signedBy: "" }, true).reason).toContain("Received by");
    expect(deliveryOutcomeState(lines, { ...draft, signedBy: "", transferRefused: true }, true)).toMatchObject({ fullRefusal: true, hasRefusal: true, reason: null, refused: [] });
  });
});

describe("a correction to a mistaken refusal", () => {
  const refused = [{ key: "kegs", title: "Fictional IPA", qty: "2" }, { key: "cases", title: "Fictional cases", qty: "0.5" }];

  it("sends only the lines that were really delivered, with the reason given", () => {
    expect(refusalCorrectionState(refused, {}, "Wrong line")).toMatchObject({ corrected: [], reason: expect.stringContaining("a delivered quantity above zero") });
    expect(refusalCorrectionState(refused, { cases: "0.5" }, "  ")).toMatchObject({ corrected: [{ orderLineId: "cases", qty: 0.5 }], reason: expect.stringContaining("a reason") });
    expect(refusalCorrectionState(refused, { cases: "0.5" }, "Wrong line").reason).toBeNull();
  });

  it("holds back a quantity above what is still refused", () => {
    const state = refusalCorrectionState(refused, { kegs: "3", cases: "0.5" }, "Wrong line");
    expect(state.rows[0]).toMatchObject({ value: "3", error: expect.stringContaining("delivered quantity from 0 to 2") });
    expect(state.reason).toContain("valid delivered quantities");
  });

  it("says who pays before it is recorded, and does not call a closed invoice a charge", () => {
    expect(refusalCorrectionNote(false, false)).toContain("The customer is billed for this beer on the stop's invoice.");
    expect(refusalCorrectionNote(true, true)).toContain("The invoice already charges for this beer");
    const closed = refusalCorrectionNote(true, false);
    expect(closed).toContain("written off, voided or deleted, so the customer is not billed for this beer");
    expect(closed).toContain("check it in and ship it on a new order instead");
    expect(closed).not.toContain("already charges");
  });
});
