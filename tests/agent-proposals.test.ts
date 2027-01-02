// tests/agent-proposals.test.ts — an agent proposes, and only its person commits.
// Drives real agent tokens through /api/mcp, then approves on the person's session.
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { POST } from "@/app/api/mcp/route";
import { proposalModel, type StoredProposal } from "@/app/(app)/proposals/proposal-model";
import { recordIdsIn } from "@/lib/commands/agent-proposals";
import { CommandError, defineCommand, runCommand, UncertainCommandError, type Ctx } from "@/lib/commands/registry";
import { asUser, ins, makeBrewery, makeStaff, seedCustomer, seedLocation, sql } from "./helpers";
import { client, connectAgent } from "./agent-oauth";

async function tool(token: string, name: string, args: Record<string, unknown>) {
  const response = await POST(new Request("http://localhost/api/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }));
  const text = await response.text();
  const { result } = JSON.parse(text.startsWith("{") ? text : text.split("\n").find(line => line.startsWith("data: "))!.slice(6));
  return { isError: Boolean(result.isError), body: JSON.parse(result.content[0].text) };
}

describe("agent proposals", () => {
  let breweryId: string;
  let person: { email: string; id: string };
  let agent: Awaited<ReturnType<typeof connectAgent>>;
  let ctx: Ctx;
  const handler = vi.fn(async (_ctx: Ctx, input: { note: string }) => {
    if (input.note === "refuse") throw new CommandError("That is not allowed right now.", 400, "bad_request");
    if (input.note === "lost") throw new CommandError("database error", 500, "db_error");
    if (input.note === "uncertain") throw new UncertainCommandError("Check the Bill.", 409, "conflict");
    if (input.note === "stale sync") return { superseded: true };
    if (input.note === "rejected" || input.note === "superseded" || input.note === "succeeded") {
      return { publication: { status: input.note, attemptId: randomUUID(), errorCode: null } };
    }
    return { saved: input.note };
  });
  // A new note each time: the same change, proposed again while it waits, is the same proposal.
  const propose = async (note: string = randomUUID()) => (await tool(agent.token, "propose_command", { name: "proposal_probe", input: { note } })).body;
  const approve = (proposalId: string, as = ctx, edits?: Record<string, unknown>) =>
    runCommand("approve_agent_proposal", { proposalId, edits }, as, { requestId: randomUUID(), correlationId: randomUUID() });

  beforeAll(async () => {
    vi.stubEnv("APP_URL", "https://mgr.test");
    breweryId = (await makeBrewery()).id;
    person = await makeStaff(breweryId, "admin");
    agent = await connectAgent(person.email);
    sql(`update public.breweries set agents_enabled = true where id = '${breweryId}'`);
    ctx = { db: await asUser(person.email), userId: person.id, breweryId, roles: ["admin"] };
    defineCommand({ name: "proposal_probe", description: "A command with no code for proposals", input: z.object({ note: z.string() }), roles: ["admin"], handler });
    defineCommand({ name: "proposal_record_probe", description: "A command that edits a record", input: z.object({ id: z.uuid(), skuId: z.uuid(), tags: z.array(z.string()), note: z.string() }), roles: ["admin"], handler: async () => ({}) });
    defineCommand({ name: "proposal_hidden_probe", description: "A command agents may not propose", input: z.object({}), roles: ["admin"], agentHidden: true, handler: async () => ({}) });
  });

  it("stores any registered command, runs nothing, and says where to approve", async () => {
    handler.mockClear();
    const body = await propose();
    expect(body.status).toBe("awaiting_approval");
    expect(body.approveUrl).toContain(`/proposals/${body.proposalId}`);
    expect(handler).not.toHaveBeenCalled();
  });

  it("commits on the person's approval, once, with the proposal's request id", async () => {
    handler.mockClear();
    const { proposalId } = await propose("commit me");
    const result = await approve(proposalId) as { status: string };
    expect(result.status).toBe("committed");
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler.mock.calls[0][1]).toEqual({ note: "commit me" });
    await expect(approve(proposalId)).rejects.toMatchObject({ code: "conflict" });
    expect(handler).toHaveBeenCalledTimes(1);
    expect((await tool(agent.token, "run_query", { name: "get_proposal_status", input: { proposalId } })).body.data.status).toBe("committed");
  });

  it("returns the waiting proposal when the agent repeats a change, and a new one once it is decided", async () => {
    const first = await propose("sent twice");
    expect(first).not.toHaveProperty("alreadyWaiting");
    expect(await propose("sent twice")).toEqual({ ...first, alreadyWaiting: true });
    expect((await propose("something else")).proposalId).not.toBe(first.proposalId);
    const second = await connectAgent(person.email);
    expect((await tool(second.token, "propose_command", { name: "proposal_probe", input: { note: "sent twice" } })).body.proposalId).not.toBe(first.proposalId);
    await approve(first.proposalId);
    const again = await propose("sent twice");
    expect(again.proposalId).not.toBe(first.proposalId);
    sql(`update public.agent_proposals set expires_at = now() + interval '1 minute' where id = '${again.proposalId}'`);
    expect((await propose("sent twice")).proposalId).not.toBe(again.proposalId);
  });

  it("makes one proposal when the same change arrives twice at once", async () => {
    const all = await Promise.all(Array.from({ length: 8 }, () => propose("at once")));
    expect(new Set(all.map(body => body.proposalId)).size).toBe(1);
  });

  it("tells the agent the record ids a committed change returned, and nothing else from the result", async () => {
    const { proposalId } = (await tool(agent.token, "propose_command", { name: "create_location", input: { name: "Made by an agent", uses: ["warehouse"] } })).body;
    const status = async () => (await tool(agent.token, "run_query", { name: "get_proposal_status", input: { proposalId } })).body.data;
    expect((await status()).recordIds).toBeNull();
    await approve(proposalId);
    const [id] = sql(`select id from public.locations where brewery_id = '${breweryId}' and name = 'Made by an agent'`, true);
    expect((await status()).recordIds).toEqual({ id, brewery_id: breweryId });
  });

  it.each([
    ["a bare id", "3f2b8c1e-5d4a-4f6b-9c7d-1a2b3c4d5e6f", { id: "3f2b8c1e-5d4a-4f6b-9c7d-1a2b3c4d5e6f" }],
    ["a row, without its other fields", { id: "3f2b8c1e-5d4a-4f6b-9c7d-1a2b3c4d5e6f", sku_id: null, external_id: "sq-1", name: "Dock", secret: "x" }, { id: "3f2b8c1e-5d4a-4f6b-9c7d-1a2b3c4d5e6f" }],
    ["nested rows and lists", { batch: { id: "3f2b8c1e-5d4a-4f6b-9c7d-1a2b3c4d5e6f", name: "IPA" }, purchaseOrderIds: ["3f2b8c1e-5d4a-4f6b-9c7d-1a2b3c4d5e6f"], releases: [{ sku_id: "3f2b8c1e-5d4a-4f6b-9c7d-1a2b3c4d5e6f", price: 5 }], note: "3f2b8c1e-5d4a-4f6b-9c7d-1a2b3c4d5e6f" },
      { batch: { id: "3f2b8c1e-5d4a-4f6b-9c7d-1a2b3c4d5e6f" }, purchaseOrderIds: ["3f2b8c1e-5d4a-4f6b-9c7d-1a2b3c4d5e6f"], releases: [{ sku_id: "3f2b8c1e-5d4a-4f6b-9c7d-1a2b3c4d5e6f" }] }],
    ["nothing to name", { ok: true }, undefined],
    ["no result", null, undefined],
  ])("keeps only record ids from %s", (_case, result, ids) => expect(recordIdsIn(result)).toEqual(ids));

  it("commits once when two approvals race", async () => {
    handler.mockClear();
    const { proposalId } = await propose("race");
    const results = await Promise.allSettled([approve(proposalId), approve(proposalId)]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("refuses bad input when proposing", async () => {
    const { isError, body } = await tool(agent.token, "propose_command", { name: "proposal_probe", input: { note: 5 } });
    expect(isError).toBe(true);
    expect(body.code).toBe("invalid_input");
  });

  it("refuses a mismatched recipe total before requesting approval", async () => {
    const { isError, body } = await tool(agent.token, "propose_command", { name: "create_recipe_version", input: {
      recipeId: randomUUID(), ingredients: [{ materialId: randomUUID(), stage: "mash", perBblQty: 3.6667, basis: { qty: 550, bbl: 150 } }],
    } });
    expect(isError).toBe(true);
    expect(body.code).toBe("invalid_input");
  });

  it("checks pricing authority when proposing and again after a role change", async () => {
    const member = await makeStaff(breweryId, ["sales", "warehouse"]);
    const bot = await connectAgent(member.email);
    const db = await asUser(member.email);
    const change = { name: "upsert_price_group", input: { name: "MCP pricing", position: 77 } };
    expect((await tool(bot.token, "propose_command", change)).body.code).toBe("permission_denied");
    await runCommand("update_staff_role", { userId: member.id, roles: ["pricing_manager"] }, ctx);
    const manager: Ctx = { db, userId: member.id, breweryId, roles: ["pricing_manager"] };
    const proposed = (await tool(bot.token, "propose_command", change)).body;
    expect(proposed.status).toBe("awaiting_approval");
    expect(await approve(proposed.proposalId, manager)).toMatchObject({ status: "committed" });
    const next = await tool(bot.token, "propose_command", { ...change, input: { name: "Not approved", position: 78 } });
    expect(next.body.status).toBe("awaiting_approval");
    await runCommand("update_staff_role", { userId: member.id, roles: ["sales", "warehouse"] }, ctx);
    expect(await approve(next.body.proposalId, { ...manager, roles: ["sales", "warehouse"] })).toMatchObject({ status: "failed" });
    expect(await runCommand("list_price_groups", {}, ctx)).toEqual([expect.objectContaining({ name: "MCP pricing" })]);
  });

  it("refuses a command the person's roles do not allow", async () => {
    const warehouse = await connectAgent((await makeStaff(breweryId, "warehouse")).email);
    expect((await tool(warehouse.token, "propose_command", { name: "proposal_probe", input: { note: "x" } })).body.code).toBe("permission_denied");
  });

  // #2879: cancel_order lists Warehouse, but the database lets it cancel only a taproom transfer.
  it("lets a Warehouse person's agent propose cancelling a taproom transfer, and refuses a customer's order at once", async () => {
    const warehouse = await makeStaff(breweryId, "warehouse");
    const { token } = await connectAgent(warehouse.email);
    const customer = await seedCustomer(breweryId);
    const from = await seedLocation(breweryId, { name: "Dock" }), taproom = await seedLocation(breweryId, { name: "Taproom", uses: ["taproom"] });
    const order = { brewery_id: breweryId, status: "submitted", from_location_id: from.id, sale_channel_id: customer.saleChannelId, created_by: person.id };
    const customerOrder = await ins("orders", { ...order, kind: "wholesale", customer_id: customer.customerId, ship_to_id: customer.shipToId });
    const transfer = await ins("orders", { ...order, kind: "taproom_transfer", to_location_id: taproom.id });
    const cancel = (orderId: string) => tool(token, "propose_command", { name: "cancel_order", input: { orderId, reason: "Typed twice" } });

    expect(await cancel(customerOrder.id)).toMatchObject({ isError: true, body: { code: "permission_denied" } });
    expect(sql(`select id from public.agent_proposals where actor_id='${warehouse.id}'`)).toEqual([]);

    const { proposalId } = (await cancel(transfer.id)).body;
    expect(await approve(proposalId, { db: await asUser(warehouse.email), userId: warehouse.id, breweryId, roles: ["warehouse"] })).toEqual({ status: "committed" });
    expect(sql(`select status from public.orders where id='${transfer.id}'`)).toEqual(["cancelled"]);
  });

  it.each(["proposal_hidden_probe", "set_brewery_agents_enabled", "approve_agent_proposal", "update_staff_role", "connect_qbo", "set_qbo_beer_sales_mapping"])("refuses to propose %s", async (name) => {
    expect((await tool(agent.token, "propose_command", { name, input: {} })).body.code).toBe("agent_not_allowed");
  });

  it("cannot be approved by an agent, through any route", async () => {
    const { proposalId } = await propose();
    expect((await tool(agent.token, "run_query", { name: "approve_agent_proposal", input: { proposalId } })).body.code).toBe("agent_not_allowed");
    const { error } = await client(agent.token).rpc("begin_agent_proposal", { p_brewery: breweryId, p_proposal: proposalId });
    expect(error?.code).toBe("42501");
  });

  it("cannot be approved by another staff member", async () => {
    const { proposalId } = await propose();
    const other = await makeStaff(breweryId, "admin");
    const otherCtx = { db: await asUser(other.email), userId: other.id, breweryId, roles: ["admin" as const] };
    await expect(approve(proposalId, otherCtx)).rejects.toMatchObject({ code: "conflict" });
  });

  it("will not run a hidden command stored by calling the RPC directly", async () => {
    const hidden = vi.fn(async () => ({}));
    defineCommand({ name: "proposal_direct_probe", description: "Stored around propose_command", input: z.object({}), roles: ["admin"], agentHidden: true, handler: hidden });
    const { data } = await client(agent.token).rpc("create_agent_proposal", { p_brewery: breweryId, p_command: "proposal_direct_probe", p_input: {} });
    const result = await approve((data as { id: string }).id) as { status: string };
    expect(result.status).toBe("failed");
    expect(hidden).not.toHaveBeenCalled();
  });

  it("fails an old SKU mapping proposal instead of redirecting all beer revenue", async () => {
    const { data, error } = await client(agent.token).rpc("create_agent_proposal", {
      p_brewery: breweryId, p_command: "set_qbo_item_mapping",
      p_input: { skuId: randomUUID(), qboItemId: "19" },
    });
    expect(error).toBeNull();
    const proposal = z.object({ id: z.uuid() }).parse(data);
    expect(await approve(proposal.id)).toMatchObject({ status: "failed" });
  });

  it("will not run in a different brewery from the one it was proposed for", async () => {
    const other = await makeBrewery();
    sql(`insert into public.brewery_users (brewery_id, user_id, roles) values ('${other.id}', '${person.id}', array['admin']::public.staff_role[])`);
    handler.mockClear();
    const { proposalId } = await tool(agent.token, "propose_command", { name: "proposal_probe", breweryId, input: { note: "wrong brewery" } }).then(r => r.body);
    await expect(approve(proposalId, { ...ctx, breweryId: other.id })).rejects.toMatchObject({ code: "conflict" });
    expect(handler).not.toHaveBeenCalled();
  });

  it("only an agent can create a proposal", async () => {
    const { error } = await ctx.db.rpc("create_agent_proposal", { p_brewery: breweryId, p_command: "proposal_probe", p_input: {} });
    expect(error?.code).toBe("42501");
  });

  it("reads as expired once its time passes, and cannot be approved", async () => {
    const { proposalId } = await propose();
    sql(`update public.agent_proposals set expires_at = now() - interval '1 minute' where id = '${proposalId}'`);
    expect((await tool(agent.token, "run_query", { name: "get_proposal_status", input: { proposalId } })).body.data.status).toBe("expired");
    await expect(approve(proposalId)).rejects.toMatchObject({ code: "conflict" });
  });

  it("can be declined, and then not approved", async () => {
    const { proposalId } = await propose();
    await runCommand("decline_agent_proposal", { proposalId }, ctx, { requestId: randomUUID(), correlationId: randomUUID() });
    expect((await tool(agent.token, "run_query", { name: "get_proposal_status", input: { proposalId } })).body.data.status).toBe("declined");
    await expect(approve(proposalId)).rejects.toMatchObject({ code: "conflict" });
  });

  it.each(["lost", "uncertain"])("keeps a %s result approved without executing a second time", async note => {
    const { proposalId } = await propose(note);
    handler.mockClear();
    await expect(approve(proposalId)).rejects.toBeInstanceOf(CommandError);
    const { body } = await tool(agent.token, "run_query", { name: "get_proposal_status", input: { proposalId } });
    expect(body.data).toMatchObject({ status: "approved", failure: null });
    expect(body.workflow.attention).toContain("proposal_outcome_unknown");
    await expect(approve(proposalId)).rejects.toMatchObject({ code: "conflict" });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it.each(["rejected", "superseded", "stale sync", "succeeded"])("records provider outcome rather than transport success: %s", async note => {
    const { proposalId } = await propose(note);
    const status = note === "succeeded" ? "committed" : "failed";
    expect(await approve(proposalId)).toMatchObject({ status });
    const result = await runCommand("get_proposal_status", { proposalId }, ctx);
    expect(result).toMatchObject({ status, failure: status === "failed" ? expect.stringMatching(/Square|sync/i) : null });
  });

  it("keeps decline available for hidden, read-only and no-longer-permitted changes", async () => {
    const card = (command: string, roles: Ctx["roles"]) => proposalModel({ ...ctx, roles }, {
      command, input: { note: "review" }, clientId: "client", status: "pending", failure: null, createdAt: new Date().toISOString(),
    }, () => "Agent", "UTC");
    for (const command of ["proposal_hidden_probe", "get_today", "proposal_probe"]) {
      expect(await card(command, ["warehouse"])).toMatchObject({
        canDecide: true, canApprove: false, canEdit: false, note: { role: "alert", text: expect.stringMatching(/decline/i) },
      });
    }
    expect(await card("proposal_probe", ["warehouse", "admin"])).toMatchObject({ canApprove: true, canEdit: true });
  });

  it("records why a command was refused at commit", async () => {
    const { proposalId } = await propose("refuse");
    const result = await approve(proposalId) as { status: string; failure: string };
    expect(result).toEqual({ status: "failed", failure: "That is not allowed right now." });
    const status = await tool(agent.token, "run_query", { name: "get_proposal_status", input: { proposalId } });
    expect(status.body.data).toMatchObject({ status: "failed", failure: "That is not allowed right now." });
  });

  it("ends a change that names a missing record as failed, and says why (#2692)", async () => {
    const { body } = await tool(agent.token, "propose_command", { name: "create_keg_pool", input: { name: "Rental sixtels", kind: "leased", vendorId: randomUUID() } });
    expect(await approve(body.proposalId)).toEqual({ status: "failed", failure: "Something this uses no longer exists. Reload the page and choose again." });
  });

  it("lists what is waiting for the person", async () => {
    const { proposalId } = await propose("inbox");
    const waiting = await runCommand("list_agent_proposals", {}, ctx) as { id: string; created_at: string }[];
    expect(waiting.map(p => p.id)).toContain(proposalId);
    // Both cards show when the change was proposed (#1966), so its own page reads the same instant.
    const status = await runCommand("get_proposal_status", { proposalId }, ctx) as { createdAt: string };
    expect(status.createdAt).toEqual(expect.any(String));
    expect(status.createdAt).toBe(waiting.find(p => p.id === proposalId)!.created_at);
  });

  it("lists a change nobody decided as expired for 7 days, and never a decided one", async () => {
    const listed = async () => new Map((await runCommand("list_agent_proposals", {}, ctx) as { id: string; status: string }[]).map(p => [p.id, p.status]));
    const expiredAgo = async (time: string, status = "pending") => {
      const { proposalId } = await propose();
      sql(`update public.agent_proposals set status = '${status}', expires_at = now() - interval '${time}' where id = '${proposalId}'`);
      return proposalId as string;
    };
    const waiting = (await propose()).proposalId;
    const recent = [await expiredAgo("1 minute"), await expiredAgo("6 days 23 hours")];
    const gone = [await expiredAgo("7 days 1 minute"), await expiredAgo("1 day", "declined"), await expiredAgo("1 day", "committed")];
    const list = await listed();
    expect(list.get(waiting)).toBe("pending");
    expect(recent.map(id => list.get(id))).toEqual(["expired", "expired"]);
    expect(gone.map(id => list.has(id))).toEqual([false, false, false]);
  });

  it.each(["C0123456789", "G0123456789"])("reads a Slack proposal's trusted thread metadata without changing who can approve it (%s)", async slackChannel => {
    const proposalId = sql(`insert into public.agent_proposals (brewery_id, actor_id, client_id, command, input, slack_channel, slack_thread_ts, slack_requester_name, slack_agent_name)
      values ('${breweryId}', '${person.id}', '${agent.clientId}', 'proposal_probe', '{"note":"from Slack"}', '${slackChannel}', '1700000000.123456', 'Sam (sam@mgr.test)', 'MGR connector')
      returning id`, true)[0];
    handler.mockClear();
    const status = await runCommand("get_proposal_status", { proposalId }, ctx) as StoredProposal;
    expect(status).toMatchObject({ status: "pending", slackChannel, slackThreadTs: "1700000000.123456", slackRequesterName: "Sam (sam@mgr.test)", slackAgentName: "MGR connector" });
    const waiting = await runCommand("list_agent_proposals", {}, ctx) as Record<string, unknown>[];
    expect(waiting.find(row => row.id === proposalId)).toMatchObject({
      slack_channel: slackChannel, slack_thread_ts: "1700000000.123456", slack_requester_name: "Sam (sam@mgr.test)", slack_agent_name: "MGR connector",
    });
    const model = await proposalModel(ctx, status, () => "Your agent", "UTC");
    expect(model.agentName).toBe("MGR connector");
    expect(model.requesterName).toBe("Sam");
    expect(model.slackThreadHref).toBe(`https://slack.com/archives/${slackChannel}/p1700000000123456`);
    expect(handler).not.toHaveBeenCalled();

    const other = await makeStaff(breweryId, "admin");
    const otherCtx: Ctx = { db: await asUser(other.email), userId: other.id, breweryId, roles: ["admin"] };
    await expect(runCommand("get_proposal_status", { proposalId }, otherCtx)).rejects.toMatchObject({ code: "not_found" });
    await expect(approve(proposalId, otherCtx)).rejects.toMatchObject({ code: "conflict" });
    expect(handler).not.toHaveBeenCalled();
    expect(await approve(proposalId)).toEqual({ status: "committed" });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler.mock.calls[0][1]).toEqual({ note: "from Slack" });
  });

  it("reads an existing proposal with no Slack source", async () => {
    const proposalId = sql(`insert into public.agent_proposals (brewery_id, actor_id, client_id, command, input)
      values ('${breweryId}', '${person.id}', '${agent.clientId}', 'proposal_probe', '{"note":"without Slack"}') returning id`, true)[0];
    const status = await runCommand("get_proposal_status", { proposalId }, ctx) as StoredProposal;
    expect(status).toMatchObject({ status: "pending", slackChannel: null, slackThreadTs: null, slackRequesterName: null, slackAgentName: null });
    const model = await proposalModel(ctx, status, () => "Existing agent", "UTC");
    expect(model.agentName).toBe("Existing agent");
    expect(model.requesterName).toBeUndefined();
    expect(model.slackThreadHref).toBeUndefined();
  });

  it("runs the person's edits, and keeps the agent's input beside them", async () => {
    handler.mockClear();
    const { proposalId } = await propose("agent wrote this");
    expect(await approve(proposalId, ctx, { note: "person fixed it" })).toEqual({ status: "committed" });
    expect(handler.mock.calls[0][1]).toEqual({ note: "person fixed it" });
    const status = (await tool(agent.token, "run_query", { name: "get_proposal_status", input: { proposalId } })).body.data;
    expect(status).toMatchObject({ status: "committed", input: { note: "agent wrote this" }, edits: { note: "person fixed it" } });
  });

  it("refuses an edit the command would not accept, and leaves the change waiting", async () => {
    handler.mockClear();
    const { proposalId } = await propose();
    await expect(approve(proposalId, ctx, { note: 5 })).rejects.toMatchObject({ code: "invalid_input" });
    expect(handler).not.toHaveBeenCalled();
    expect((await tool(agent.token, "run_query", { name: "get_proposal_status", input: { proposalId } })).body.data.status).toBe("pending");
  });

  it.each([
    ["a field the agent did not send", { other: "x" }], ["the record it edits", { id: randomUUID() }],
    ["a record it points to", { skuId: randomUUID() }], ["a list", { tags: ["b"] }],
    ["nothing, which would clear it", { note: null }], ["a name every object has", { constructor: "x" }],
  ])("refuses an edit to %s", async (_, edits) => {
    const input = { id: randomUUID(), skuId: randomUUID(), tags: ["a"], note: "x" };
    const { proposalId } = (await tool(agent.token, "propose_command", { name: "proposal_record_probe", input })).body;
    await expect(approve(proposalId, ctx, edits)).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("treats empty edits as none", async () => {
    const { proposalId } = await propose();
    await approve(proposalId, ctx, {});
    expect((await tool(agent.token, "run_query", { name: "get_proposal_status", input: { proposalId } })).body.data.edits).toBeNull();
  });

  const decidedAt = (id: string) => sql(`select coalesce(decided_at::text, 'none') from public.agent_proposals where id = '${id}'`, true)[0];

  it("records when the person decided, and keeps the approval time once the command finishes", async () => {
    const waiting = (await propose()).proposalId;
    expect(decidedAt(waiting)).toBe("none");
    const approved = (await propose()).proposalId;
    await approve(approved);
    expect(decidedAt(approved)).not.toBe("none");
    const finishing = (await propose()).proposalId;
    sql(`update public.agent_proposals set status = 'approved', decided_at = '2000-01-01' where id = '${finishing}'`);
    expect((await ctx.db.rpc("finish_agent_proposal", { p_proposal: finishing, p_status: "committed" })).error).toBeNull();
    expect(decidedAt(finishing)).toMatch(/^2000-01-01/);
    const declined = (await propose()).proposalId;
    await runCommand("decline_agent_proposal", { proposalId: declined }, ctx, { requestId: randomUUID(), correlationId: randomUUID() });
    expect(decidedAt(declined)).not.toBe("none");
  });

  it("does not let the person or the agent set the decision time", async () => {
    const { proposalId } = await propose();
    expect((await ctx.db.from("agent_proposals").update({ decided_at: "2000-01-01T00:00:00Z" }).eq("id", proposalId)).error?.code).toBe("42501");
    expect((await client(agent.token).from("agent_proposals").update({ decided_at: "2000-01-01T00:00:00Z" }).eq("id", proposalId)).error?.code).toBe("42501");
    expect(decidedAt(proposalId)).toBe("none");
  });

  it("cannot be declined from another brewery, or once expired", async () => {
    const other = await makeBrewery();
    sql(`insert into public.brewery_users (brewery_id, user_id, roles) values ('${other.id}', '${person.id}', array['admin']::public.staff_role[])`);
    const decline = (proposalId: string, as: Ctx) => runCommand("decline_agent_proposal", { proposalId }, as, { requestId: randomUUID(), correlationId: randomUUID() });
    const elsewhere = (await propose()).proposalId;
    await expect(decline(elsewhere, { ...ctx, breweryId: other.id })).rejects.toMatchObject({ code: "conflict" });
    const expired = (await propose()).proposalId;
    sql(`update public.agent_proposals set expires_at = now() - interval '1 minute' where id = '${expired}'`);
    await expect(decline(expired, ctx)).rejects.toMatchObject({ code: "conflict" });
    expect(sql(`select status from public.agent_proposals where id in ('${elsewhere}', '${expired}')`, true)).toEqual(["pending", "pending"]);
  });

  it("is readable only by the agent that proposed it, and by its person", async () => {
    const { proposalId } = await propose("for one agent");
    const second = await connectAgent(person.email);
    expect((await client(second.token).from("agent_proposals").select("id").eq("id", proposalId)).data).toEqual([]);
    expect((await tool(second.token, "run_query", { name: "get_proposal_status", input: { proposalId } })).body.code).toBe("not_found");
    expect((await client(agent.token).from("agent_proposals").select("id").eq("id", proposalId)).data).toEqual([{ id: proposalId }]);
    expect((await ctx.db.from("agent_proposals").select("id").eq("id", proposalId)).data).toEqual([{ id: proposalId }]);
  });

  describe("after the person leaves the brewery", () => {
    let leaver: { email: string; id: string };
    let leaverAgent: Awaited<ReturnType<typeof connectAgent>>;
    let leaverBrewery: string;

    beforeAll(async () => {
      leaverBrewery = (await makeBrewery()).id;
      leaver = await makeStaff(leaverBrewery, "admin");
      leaverAgent = await connectAgent(leaver.email);
      sql(`update public.breweries set agents_enabled = true where id = '${leaverBrewery}'`);
    });

    it("cannot begin, finish or decline its proposals", async () => {
      const proposeHere = async () => (await tool(leaverAgent.token, "propose_command", { name: "proposal_probe", input: { note: randomUUID() } })).body.proposalId as string;
      const [waiting, approved] = [await proposeHere(), await proposeHere()];
      sql(`update public.agent_proposals set status = 'approved' where id = '${approved}'`);
      sql(`delete from public.brewery_users where brewery_id = '${leaverBrewery}' and user_id = '${leaver.id}'`);
      const db = await asUser(leaver.email);
      expect((await db.rpc("begin_agent_proposal", { p_brewery: leaverBrewery, p_proposal: waiting })).error?.code).toBe("42501");
      expect((await db.rpc("decline_agent_proposal", { p_brewery: leaverBrewery, p_proposal: waiting })).error?.code).toBe("42501");
      expect((await db.rpc("finish_agent_proposal", { p_proposal: approved, p_status: "committed" })).error?.code).toBe("42501");
      expect(sql(`select status from public.agent_proposals where id in ('${waiting}', '${approved}') order by status desc`, true)).toEqual(["pending", "approved"]);
    });
  });

  describe("limits", () => {
    let limited: Awaited<ReturnType<typeof connectAgent>>;
    let limitedBrewery: string;

    beforeAll(async () => {
      limitedBrewery = (await makeBrewery()).id;
      limited = await connectAgent((await makeStaff(limitedBrewery, "admin")).email);
      sql(`update public.breweries set agents_enabled = true where id = '${limitedBrewery}'`);
    });

    it("refuses a 51st waiting proposal from one agent", async () => {
      sql(`insert into public.agent_proposals (brewery_id, actor_id, client_id, command, input)
        select '${limitedBrewery}', '${limited.userId}', '${limited.clientId}', 'proposal_probe', '{"note":"waiting"}' from generate_series(1, 50)`);
      const { isError, body } = await tool(limited.token, "propose_command", { name: "proposal_probe", input: { note: "one more" } });
      expect(isError).toBe(true);
      expect(body.message).toMatch(/Too many changes are waiting/);
      // Repeating one that is already waiting adds nothing, so the limit does not refuse it.
      expect((await tool(limited.token, "propose_command", { name: "proposal_probe", input: { note: "waiting" } })).body).toMatchObject({ alreadyWaiting: true });
    });

    it("refuses an input over 64 kB", async () => {
      const { error } = await client(limited.token).rpc("create_agent_proposal", { p_brewery: limitedBrewery, p_command: "proposal_probe", p_input: { note: "x".repeat(70_000) } });
      expect(error?.message).toMatch(/too large/);
    });
  });
});
