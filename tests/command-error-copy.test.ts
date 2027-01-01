// tests/command-error-copy.test.ts — a command rejection that is not an Error
// (a thrown string, a bare object) must still show customer copy, never the
// internal command verb such as "delete_price_group failed" (#762).
import { afterEach, expect, it, vi } from "vitest";
import { classifyCommandFailure, command } from "@/lib/commands/client";

afterEach(() => vi.unstubAllGlobals());

const NO_ANSWER = "MGR did not answer. Check your connection, then try again.";

it("says a lost connection plainly and still calls the outcome unknown (#2795)", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
  for (const signal of [undefined, new AbortController().signal]) {
    const failure = classifyCommandFailure(await command("brewery", "ship_order", {}, "request", undefined, undefined, signal).catch((error: unknown) => error));
    expect(failure).toEqual({ message: NO_ANSWER, kind: "unknown" });
  }
});

it("says a page in place of an answer plainly, with its status for support (#2795)", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ status: 502, json: async () => { throw new SyntaxError("Unexpected token <"); } }));
  const failure = classifyCommandFailure(await command("brewery", "ship_order", {}).catch((error: unknown) => error));
  expect(failure).toEqual({ message: `${NO_ANSWER} (502)`, kind: "unknown" });
});

it("leaves a cancelled read's own error alone (#2795)", async () => {
  const cancelled = new DOMException("aborted", "AbortError");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(cancelled));
  await expect(command("brewery", "list_orders", {}, undefined, undefined, undefined, AbortSignal.abort())).rejects.toBe(cancelled);
});

it("gives a non-Error rejection customer copy", () => {
  for (const rejection of ["socket closed", { status: 500 }, null, undefined]) {
    const { message } = classifyCommandFailure(rejection);
    expect(message).toBe("The request did not finish. Try again.");
  }
});

it("does not turn a previously uncertain write into a definitive failure after a retry", () => {
  const refusal = Object.assign(new Error("Permission changed"), { status: 403 });
  expect(classifyCommandFailure(refusal).kind).toBe("definitive");
  expect(classifyCommandFailure(refusal, true).kind).toBe("unknown");
});
it("distinguishes known first refusals from genuinely ambiguous server outcomes", () => {
  for (const [status, code] of [[400, "validation_error"], [422, "invite_email_invalid"], [429, "rate_limited"], [429, "invite_rate_limited"], [503, "admission_unavailable"]] as const) {
    expect(classifyCommandFailure(Object.assign(new Error("Refused"), { status, code })).kind).toBe("definitive");
  }
  for (const [status, code] of [[401, "unauthorized"], [409, "context_changed"], [408, "timeout"], [429, undefined], [500, "db_error"], [500, "internal_error"], [502, "invite_failed"], [503, undefined]] as const) {
    expect(classifyCommandFailure(Object.assign(new Error("Uncertain"), { status, code })).kind).toBe("unknown");
  }
});
