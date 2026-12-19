// tests/agent-names.test.ts — reading a person's agent grants when the Auth
// OAuth server is off: the pages render "not available" instead of crashing.
import { AuthApiError } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const listGrants = vi.hoisted(() => vi.fn());
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/supabase/server", () => ({ createServerClient: async () => ({ auth: { oauth: { listGrants } } }) }));

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { agentGrants, agentNames } from "@/lib/agent/agent-names";
import { ConnectedAgentsView } from "@/components/mgr/views/connected-agents";
import { ProposalView } from "@/components/mgr/views/proposal";
import { ProposalsView } from "@/components/mgr/views/proposals";
import { toProposalViewProps } from "@/lib/mgr/proposal-view";

describe("agent grants", () => {
  beforeEach(() => listGrants.mockReset());

  it("reads null when the OAuth server is disabled", async () => {
    listGrants.mockResolvedValue({ data: null, error: new AuthApiError("OAuth server is disabled", 404, "feature_disabled") });
    expect(await agentGrants()).toBeNull();
    expect(agentNames(null)("client-1")).toBe("Your agent");
  });

  it("throws any other Auth error", async () => {
    const error = new AuthApiError("boom", 500, "unexpected_failure");
    listGrants.mockResolvedValue({ data: null, error });
    await expect(agentGrants()).rejects.toBe(error);
  });

  it("names each agent by its client, and an unknown client as Your agent", async () => {
    listGrants.mockResolvedValue({ data: [{ client: { id: "client-1", name: "Claude" } }], error: null });
    const nameOf = agentNames(await agentGrants());
    expect(nameOf("client-1")).toBe("Claude");
    expect(nameOf("revoked")).toBe("Your agent");
  });

  it("says agent access is not available on Agents and Changes to approve", () => {
    const agents = renderToStaticMarkup(createElement(ConnectedAgentsView, { agents: null }));
    expect(agents).toContain("Agent access isn&#x27;t available");
    expect(agents).not.toContain("No agents connected.");
    const proposals = renderToStaticMarkup(createElement(ProposalsView, { rows: [{ id: "p", model: toProposalViewProps({ agentName: "Your agent", description: "Add a bin", undo: "", status: "pending", failure: null, rows: [] }) }], agentAccessOff: true }));
    expect(proposals).toContain("Agent access isn&#x27;t available");
    expect(proposals).toContain("Add a bin");
    expect(renderToStaticMarkup(createElement(ProposalsView, { rows: [] }))).not.toContain("Agent access");
  });

  it("shows a decided change's card when its page offers no decision", () => {
    const model = toProposalViewProps({ agentName: "Your agent", description: "Add a bin", undo: "", status: "failed", failure: "That bin exists.", rows: [] });
    expect(renderToStaticMarkup(createElement(ProposalView, { model, decide: model.canDecide && "live card" }))).toContain("That bin exists.");
  });
});
