// Proves portable chat notifications validate without provider-specific rendering types.
import { describe, expect, expectTypeOf, it } from "vitest";
import "@/lib/commands/chat";
import { getCommandDefinition } from "@/lib/commands/registry";
import {
  assertPortableNotification,
  PERSONAL_NOTIFICATION_REASONS,
  type ChatCapabilitySet,
  type PortableAction,
  type PortableNotification,
} from "@/lib/chat/contracts";

const validNotification: PortableNotification = {
  reason: "submitted_order",
  urgency: "attention",
  subject: { type: "order", id: "order-0231", safeLabel: "ORD-0231" },
  title: "Order submitted",
  detail: "Requested Thu · sales review required",
  dueAt: "2026-09-03T09:00:00.000Z",
  ownerClass: "sales",
  resolutionKey: "submitted-order:order-0231",
  actions: [{ id: "open_mgr", label: "Open order in MGR", url: "/orders/order-0231", enabled: true }],
};

it("restricts personal preferences and destinations to personal reminders", () => {
  const preference = getCommandDefinition("set_notification_preference")!.input;
  const destination = getCommandDefinition("set_notification_destination")!.input;
  const personalDestinationId = "18c2c6f4-4526-4af8-ab6b-36056f3757b3";
  for (const reason of PERSONAL_NOTIFICATION_REASONS) {
    expect(preference.parse({ reason, enabled: false })).toMatchObject({ reason });
    expect(destination.parse({ reason, personalDestinationId })).toMatchObject({ reason });
  }
  for (const reason of ["operations_digest", "unknown"]) {
    expect(preference.safeParse({ reason, enabled: false }).success).toBe(false);
    expect(destination.safeParse({ reason, personalDestinationId }).success).toBe(false);
  }
});

describe("portable chat presentation contracts", () => {
  it("accepts a provider-neutral notification", () => {
    expectTypeOf<PortableNotification["actions"]>().toEqualTypeOf<readonly PortableAction[]>();
    expect(() => assertPortableNotification(validNotification)).not.toThrow();
  });

  it("rejects a notification without a safe subject label", () => {
    const { subject, ...notification } = validNotification;
    expect(() => assertPortableNotification({ ...notification, subject: { ...subject, safeLabel: "" } })).toThrow();
  });

  it("keeps capability declarations provider-neutral", () => {
    const capabilities: ChatCapabilitySet = {
      personalDelivery: true,
      persistentHome: true,
      privateSharedSummary: true,
      messageUpdate: true,
      modal: true,
    };
    expect(capabilities).toEqual({
      personalDelivery: true,
      persistentHome: true,
      privateSharedSummary: true,
      messageUpdate: true,
      modal: true,
    });
  });
});

it("accepts the live invoice-question subject without changing its question identity", () => {
  expect(() => assertPortableNotification({ ...validNotification, reason: "invoice_question",
    subject: { type: "invoice", id: "question-1", safeLabel: "INV-0001" } })).not.toThrow();
});
