// tests/agent-hidden.test.ts — agents may read what a person's roles allow, but a role
// says nothing about credentials or outside calls. A query that reaches beyond the
// database must set agentHidden, so one added later fails here until someone decides.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import "@/lib/commands/all";
import { isProposable } from "@/lib/commands/agent-proposals";
import { getCommandDefinition, listTools } from "@/lib/commands/registry";

// Credential and provider code is always imported dynamically, so the registry stays
// provider-free (lib/commands/portal.ts). TTB's registry is the one static exception.
const REACHES_OUTSIDE = /await import\(|searchColasByPermit|getColaDetails|getColaImage/;

function queriesReachingOutside() {
  const dir = new URL("../lib/commands/", import.meta.url);
  return readdirSync(dir).filter(name => name.endsWith(".ts")).flatMap(file =>
    readFileSync(new URL(file, dir), "utf8")
      .split(/(?=\bdefine(?:PreTenant)?(?:Query|Command)(?:<[^(]*>)?\()/)
      .filter(block => /^define(PreTenant)?Query/.test(block) && REACHES_OUTSIDE.test(block))
      .map(block => /name: "([a-z_0-9]+)"/.exec(block)![1]));
}

describe("what agents cannot reach", () => {
  const hidden = new Set(listTools().filter(tool => tool.agentHidden).map(tool => tool.name));

  // Its rows hold what agents wrote, which Ask MGR would otherwise read as instructions.
  it("keeps the proposal list from models, while an agent can still follow its own by id", () => {
    expect(hidden).toContain("list_agent_proposals");
    expect(hidden).not.toContain("get_proposal_status");
  });

  // The approval card cannot show a CSV row, so a person would approve an import they cannot read.
  it("keeps CSV import a person's upload, which no agent can propose", () => {
    expect(hidden).toContain("import_csv");
    expect(isProposable("import_csv")).toBe(false);
  });

  it("finds the queries that reach beyond the database", () => {
    expect(queriesReachingOutside()).toEqual(expect.arrayContaining(["list_qbo_customers", "list_chat_channels", "search_colas"]));
  });

  it("hides every query that reaches beyond the database", () => {
    expect(queriesReachingOutside().filter(name => !hidden.has(name))).toEqual([]);
  });

  it("reserves company-wide Beer Sales setup for a person's Admin session and retires SKU mapping", () => {
    expect(hidden).toContain("set_qbo_beer_sales_mapping");
    expect(getCommandDefinition("set_qbo_beer_sales_mapping")?.roles).toEqual(["admin"]);
    expect(isProposable("set_qbo_beer_sales_mapping")).toBe(false);
    expect(getCommandDefinition("set_qbo_item_mapping")).toBeUndefined();
  });

  it("reserves MGR bot settings for admins and hides them from agent tools and proposals", () => {
    for (const name of ["get_slack_bot_settings", "set_slack_bot_settings"]) {
      expect(hidden).toContain(name);
      expect(getCommandDefinition(name)?.roles).toEqual(["admin"]);
      expect(isProposable(name)).toBe(false);
    }
  });

  it("requires a real Slack channel ID and explicit disconnection with both switches off", () => {
    const schema = getCommandDefinition("set_slack_bot_settings")!.input;
    expect(schema.parse({ connected: true, channel: "C0123456789" })).toEqual({
      connected: true, channel: "C0123456789", repliesEnabled: false, agentEnabled: false,
    });
    expect(schema.safeParse({ connected: true, channel: "G1234567", agentEnabled: true, repliesEnabled: false }).success).toBe(true);
    for (const channel of ["", "#general", "D0123456789", "C123456", "C123456789012345678901", "Cabcdefg", "C1234567\n"]) {
      expect(schema.safeParse({ connected: true, channel }).success, channel).toBe(false);
    }
    expect(schema.safeParse({ connected: false, channel: "" }).success).toBe(true);
    expect(schema.safeParse({ connected: false, channel: "C0123456789" }).success).toBe(false);
    expect(schema.safeParse({ connected: false, channel: "", repliesEnabled: true }).success).toBe(false);
    expect(schema.safeParse({ connected: false, channel: "", agentEnabled: true }).success).toBe(false);
  });

  it("hides a person's Ask MGR history and Slack link details", () => {
    for (const name of ["list_chat_conversations", "get_chat_history", "get_chat_link_intent", "list_chat_user_links", "get_chat_integration_health"]) {
      expect.soft(hidden, name).toContain(name);
    }
  });
});
