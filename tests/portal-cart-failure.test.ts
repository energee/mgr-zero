import { expect, it } from "vitest";
import { canRetirePortalFailure, type PortalAttempt } from "@/lib/portal-cart";

it.each([
  [409, "conflict", "quote expired; review the order again"],
  [409, "conflict", "order details changed; review the current quote again"],
  [400, "bad_request", "Only 2 of IPA left in this release"],
  [400, "bad_request", "release is no longer open"],
] as const)("unlocks an uncertain reviewed order refused after replay (%s, %s, %s)", (status, code, message) => {
  expect(canRetirePortalFailure("portal_submit_quote", status, true, code, message)).toBe(true);
});

it.each([
  [401, "unauthorized", "Sign in again"],
  [403, "forbidden", "Permission denied"],
  [408, "timeout", "Request timed out"],
  [429, "rate_limited", "Rate limited"],
  [500, "internal", "quote expired; review the order again"],
  [503, "admission_unavailable", "Admission unavailable"],
  [400, "context_changed", "Account changed"],
  [409, "context_changed", "quote expired; review the order again"],
  [409, "conflict", "request id was already used with a different payload"],
  [409, "conflict", "quote was already submitted"],
  [409, "conflict", "Unknown conflict"],
  [409, undefined, "quote expired; review the order again"],
  [400, "invalid_input", "Invalid quote"],
] as const)("keeps an uncertain request locked without proof of rollback (%s, %s, %s)", (status, code, message) => {
  expect(canRetirePortalFailure("portal_submit_quote", status, true, code, message)).toBe(false);
});

it.each([undefined, "portal_create_order", "portal_update_draft_order", "portal_submit_order"] satisfies (PortalAttempt["command"] | undefined)[])("does not extend replay-first retirement to %s", command => {
  expect(canRetirePortalFailure(command, 400, true, "bad_request", "release is no longer open")).toBe(false);
  expect(canRetirePortalFailure(command, 409, true, "conflict", "quote expired; review the order again")).toBe(false);
});

it.each(["portal_update_draft_order", "portal_submit_quote"] as const)("retires replay-first baseline refusals for %s, even on a retry", command => {
  for (const message of [
    "This draft was changed after you opened it. Reload the page, then make your change again.",
    "Reload this draft before you change it. A draft save or checkout must send expectedLines, the lines as last read.",
  ]) {
    expect(canRetirePortalFailure(command, 409, true, "conflict", message)).toBe(true);
    expect(canRetirePortalFailure(command, 409, true, "context_changed", message)).toBe(false);
    expect(canRetirePortalFailure(command, 500, true, "internal", message)).toBe(false);
  }
});

it("keeps the existing first-refusal rules without allowing a changed actor", () => {
  expect(canRetirePortalFailure("portal_create_order", 400, false, "invalid_input", "Invalid quantity")).toBe(true);
  expect(canRetirePortalFailure("portal_submit_quote", 429, false, "rate_limited", "Rate limited")).toBe(true);
  expect(canRetirePortalFailure("portal_submit_quote", 400, false, "context_changed", "Account changed")).toBe(false);
});
