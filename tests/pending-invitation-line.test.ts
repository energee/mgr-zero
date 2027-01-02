// tests/pending-invitation-line.test.ts — someone already signed in is told about a waiting
// invitation on every staff and portal page and on No brewery yet (#2767), and an operator using Switch user is not.
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Registry from "@/lib/commands/registry";

const state = vi.hoisted(() => ({
  masquerade: undefined as { operatorId: string; expiresAt: string } | undefined,
  listInvitations: vi.fn(async (): Promise<unknown[]> => []),
}));
vi.mock("@/lib/commands/registry", async original => ({ ...await original<typeof Registry>(), runCommand: state.listInvitations }));
vi.mock("@/lib/auth/request-context", () => ({
  getRequestIdentity: async () => ({ userId: "person", email: "person@example.test", masquerade: state.masquerade }),
  getRequestAuthContext: () => ({ getSupabaseClient: async () => ({}) }),
  getStaffMemberships: async () => [],
  getCustomerMemberships: async () => [],
}));
vi.mock("@/lib/brewery", () => ({ getActiveBrewery: async () => ({ id: "brewery", name: "Brewery", roles: ["admin"], timeZone: "America/New_York", gravityUnit: "plato", myGravityUnit: null }) }));
vi.mock("@/lib/portal", () => ({ getActiveCustomer: async () => ({ breweryId: "brewery", breweryName: "Brewery", customerId: "customer", customerName: "Willow Room" }) }));
vi.mock("@/lib/mgr/sidebar-state", () => ({ sidebarOpenFromCookie: async () => true }));
vi.mock("@/app/(auth)/actions", () => ({ switchBrewery: async () => undefined, switchCustomer: async () => undefined, logout: async () => undefined }));
vi.mock("@/app/(auth)/masquerade/actions", () => ({ endMasquerade: async () => undefined }));

import AppLayout from "@/app/(app)/layout";
import PortalLayout from "@/app/(portal)/layout";
import NoMembershipPage from "@/app/(auth)/no-membership/page";
import { PendingInvitations } from "@/components/mgr/pending-invitations";

/** The line inside a shell's element tree, wherever the shell puts it. */
function findLine(node: unknown): ReactElement | undefined {
  if (Array.isArray(node)) return node.map(findLine).find(Boolean);
  if (!isValidElement<{ children?: ReactNode }>(node)) return undefined;
  return node.type === PendingInvitations ? node : findLine(node.props.children);
}

beforeEach(() => { vi.clearAllMocks(); state.masquerade = undefined; });

describe.each([["the staff shell", AppLayout], ["the portal shell", PortalLayout], ["No brewery yet", NoMembershipPage]] as const)("%s", (_name, Layout) => {
  const line = async () => {
    const found = findLine(await Layout({ children: null }));
    expect(found).toBeDefined();
    return renderToStaticMarkup(found);
  };

  it("links to the waiting invitation, or says how many wait", async () => {
    state.listInvitations.mockResolvedValueOnce([{}]);
    const one = await line();
    expect(one).toContain('href="/invitations"');
    expect(one).toContain("You have an invitation");
    state.listInvitations.mockResolvedValueOnce([{}, {}]);
    expect(await line()).toContain("You have 2 invitations");
  });

  it("draws nothing when none waits", async () => {
    expect(await line()).toBe("");
  });

  it("does not read or show the person's invitations to an operator using Switch user", async () => {
    state.masquerade = { operatorId: "operator", expiresAt: "2026-12-30T00:00:00Z" };
    expect(await line()).toBe("");
    expect(state.listInvitations).not.toHaveBeenCalled();
  });

  it("still opens the page, and logs, when the invitations cannot be read", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    state.listInvitations.mockRejectedValueOnce(new Error("database is down"));
    expect(await line()).toBe("");
    expect(log).toHaveBeenCalledWith("pending_invitations_read_failed", expect.objectContaining({ stage: "pending_invitations" }));
    log.mockRestore();
  });
});
