import { rawDatabase } from "./raw-database";
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { getCommandDefinition, runCommand, type Ctx } from "@/lib/commands/registry";
import "@/lib/commands/all";
import { MAX_HISTORY_MESSAGES } from "@/lib/chat/model-messages";
import { loadComposerSetup } from "@/lib/composer/setup";
import { admin, channelId, makeBrewery, makeStaffCtx, seedCatalog, seedCustomer, seedLocation, sql } from "./helpers";

describe("scoped composer history and provenance", () => {
  let breweryId: string;
  let otherBreweryId: string;
  let owner: Ctx;
  let foreignAuthor: Ctx;
  let foreignTenant: Ctx;
  let catalog: Awaited<ReturnType<typeof seedCatalog>>;
  let location: Awaited<ReturnType<typeof seedLocation>>;

  beforeAll(async () => {
    breweryId = (await makeBrewery()).id;
    otherBreweryId = (await makeBrewery()).id;
    owner = await makeStaffCtx(breweryId, "admin");
    foreignAuthor = await makeStaffCtx(breweryId, "admin");
    foreignTenant = await makeStaffCtx(otherBreweryId, "admin");
    catalog = await seedCatalog(breweryId);
    location = await seedLocation(breweryId);
  });

  it("keeps conversations private to their author and tenant and deduplicates message retries", async () => {
    const conversation = await runCommand("create_chat_conversation", { title: "Inventory" }, owner, {
      requestId: randomUUID(), correlationId: randomUUID(), origin: "ui",
    }) as { id: string };
    const requestId = randomUUID();
    const execution = { requestId, correlationId: randomUUID(), origin: "ui" as const };
    const input = { conversationId: conversation.id, role: "user", content: "Remove one case" };
    const first = await runCommand("append_chat_message", input, owner, execution);
    await expect(runCommand("append_chat_message", input, owner, execution)).resolves.toEqual(first);
    await expect(runCommand("get_chat_history", { conversationId: conversation.id }, owner)).resolves.toMatchObject({
      conversation: { id: conversation.id, title: "Inventory" },
      messages: [{ role: "user", content: "Remove one case" }],
    });
    await runCommand("create_chat_conversation", { title: "Another author" }, foreignAuthor);
    await admin.from("brewery_users").insert({ brewery_id: otherBreweryId, user_id: owner.userId, roles: ["admin"] }).throwOnError();
    await runCommand("create_chat_conversation", { title: "Another brewery" }, { ...owner, breweryId: otherBreweryId });
    const setup = await loadComposerSetup((name, input) => runCommand(name, input, owner), { current: undefined }, new AbortController().signal);
    expect(setup.conversations).toMatchObject([{ id: conversation.id, title: "Inventory" }]);
    await expect(runCommand("get_chat_history", { conversationId: conversation.id }, foreignAuthor)).rejects.toMatchObject({ code: "permission_denied" });
    await expect(runCommand("get_chat_history", { conversationId: conversation.id }, foreignTenant)).rejects.toMatchObject({ code: "permission_denied" });
    await expect(runCommand("append_chat_message", {
      conversationId: conversation.id, role: "user", content: "Wrong author",
    }, foreignAuthor)).rejects.toMatchObject({ code: "permission_denied" });
    await expect(runCommand("append_chat_message", {
      conversationId: conversation.id, role: "user", content: "Wrong brewery",
    }, foreignTenant)).rejects.toMatchObject({ code: "permission_denied" });
    expect(sql(`select count(*) from private.chat_messages where conversation_id='${conversation.id}'`)).toEqual(["1"]);
  });

  it("conversation setup restores only the newest text turns of a long conversation, oldest first (#1169)", async () => {
    const author = await makeStaffCtx(breweryId, "admin");
    const conversation = await runCommand("create_chat_conversation", { title: "Long" }, author) as { id: string };
    // One text turn per second; every fifth second also stores a result row.
    const turns = MAX_HISTORY_MESSAGES + 5;
    sql(`insert into private.chat_messages(conversation_id,brewery_id,actor_id,role,content,created_at)
      select '${conversation.id}','${breweryId}','${author.userId}',
        case when i%2=0 then 'user' else 'assistant' end,'turn '||i,now()-interval '1 hour'+i*interval '1 second'
      from generate_series(1,${turns}) i;
      insert into private.chat_messages(conversation_id,brewery_id,actor_id,role,result,created_at)
      select '${conversation.id}','${breweryId}','${author.userId}','result','{"id":"x"}',now()-interval '1 hour'+i*interval '1 second'
      from generate_series(5,${turns},5) i`);
    const run = (name: string, input: unknown) => runCommand(name, input, author);
    const setup = await loadComposerSetup(run, { current: undefined }, new AbortController().signal);
    expect(setup.conversationId).toBe(conversation.id);
    expect(setup.messages.map((message) => (message.parts[0] as { text: string }).text)).toEqual(
      Array.from({ length: MAX_HISTORY_MESSAGES }, (_, index) => `turn ${turns - MAX_HISTORY_MESSAGES + 1 + index}`),
    );
    const page = await runCommand("get_chat_history", { conversationId: conversation.id, recentTurns: 3 }, author) as {
      messages: { role: string }[];
    };
    expect(page.messages.map((message) => message.role)).toEqual(["assistant", "user", "assistant"]);
  });

  it("rejects direct composer RPCs after the current actor changes from staff to customer, then preserves staff compatibility", async () => {
    const conversation = await owner.db.rpc("create_chat_conversation", {
      p_brewery: breweryId, p_title: "Before role change", p_request_id: randomUUID(),
    });
    expect(conversation.error).toBeNull();
    const conversationId = (conversation.data as { id: string }).id;
    const customer = await seedCustomer(breweryId, { name: "Former staff account" });
    expect((await admin.from("customer_users").insert({ customer_id: customer.customerId, user_id: owner.userId })).error).toBeNull();
    expect((await admin.from("brewery_users").delete().eq("brewery_id", breweryId).eq("user_id", owner.userId)).error).toBeNull();
    try {
      const attempts = await Promise.all([
        owner.db.rpc("create_chat_conversation", { p_brewery: breweryId, p_title: null, p_request_id: randomUUID() }),
        owner.db.rpc("list_chat_conversations", { p_brewery: breweryId }),
        owner.db.rpc("get_chat_history", { p_brewery: breweryId, p_conversation: conversationId }),
        owner.db.rpc("append_chat_message", { p_brewery: breweryId, p_conversation: conversationId, p_role: "user", p_content: "customer retry", p_request_id: randomUUID() }),
        owner.db.rpc("preview_inventory_movement", {
          p_brewery: breweryId, p_sku: catalog.skuId, p_location: location.id, p_bin: location.binId,
          p_qty: 1, p_type: "adjustment", p_sale_channel: null, p_dest_state: null, p_note: null,
          p_lot: null, p_conversation: conversationId,
        }),
      ]);
      expect(attempts.map((result) => result.error?.code ?? null)).toEqual(["42501", "42501", "42501", "42501", "42501"]);
    } finally {
      await admin.from("customer_users").delete().eq("customer_id", customer.customerId).eq("user_id", owner.userId);
      await admin.from("brewery_users").insert({ brewery_id: breweryId, user_id: owner.userId, roles: ["admin"] });
    }
    const restored = await owner.db.rpc("get_chat_history", { p_brewery: breweryId, p_conversation: conversationId });
    expect(restored.error).toBeNull();
    expect(restored.data).toMatchObject({ conversation: { id: conversationId, title: "Before role change" } });
  });

  it.each(["admin", "sales", "warehouse", "brewer", "taproom", "pricing_manager"] as const)("keeps direct conversation RPCs available to current %s staff", async (role) => {
    const staff = role === "admin" ? owner : await makeStaffCtx(breweryId, role);
    const created = await staff.db.rpc("create_chat_conversation", {
      p_brewery: breweryId, p_title: `${role} conversation`, p_request_id: randomUUID(),
    });
    expect(created.error).toBeNull();
    const listed = await staff.db.rpc("list_chat_conversations", { p_brewery: breweryId });
    expect(listed.error).toBeNull();
    expect(listed.data).toEqual(expect.arrayContaining([expect.objectContaining({ id: (created.data as { id: string }).id })]));
  });

  it("denies application roles direct access to preview and history tables", async () => {
    for (const table of ["command_previews", "chat_conversations", "chat_messages"]) {
      const result = await rawDatabase(owner.db).schema("private").from(table).select("*");
      expect(result.error, table).not.toBeNull();
    }
  });

  it("enforces policy-free RLS on every private composer table even if direct grants are introduced", async () => {
    const conversation = await runCommand("create_chat_conversation", {}, owner) as { id: string };
    await runCommand("append_chat_message", {
      conversationId: conversation.id, role: "user", content: "RLS fixture",
    }, owner);
    await runCommand("preview_command", {
      name: "record_movement",
      input: { skuId: catalog.skuId, locationId: location.id, binId: location.binId, qty: 1, type: "adjustment" },
      conversationId: conversation.id,
    }, owner);

    expect(sql(`select c.relname||':'||c.relrowsecurity||':'||count(p.oid)
      from pg_class c join pg_namespace n on n.oid=c.relnamespace
      left join pg_policy p on p.polrelid=c.oid
      where n.nspname='private' and c.relname in ('chat_conversations','chat_messages','command_previews')
      group by c.relname,c.relrowsecurity order by c.relname`)).toEqual([
      "chat_conversations:true:0", "chat_messages:true:0", "command_previews:true:0",
    ]);
    expect(sql(`begin;
      grant usage on schema private to authenticated;
      grant select on private.chat_conversations,private.chat_messages,private.command_previews to authenticated;
      set local role authenticated;
      select 'chat_conversations:'||count(*) from private.chat_conversations
      union all select 'chat_messages:'||count(*) from private.chat_messages
      union all select 'command_previews:'||count(*) from private.command_previews order by 1;
      rollback;`, true)).toEqual([
      "chat_conversations:0", "chat_messages:0", "command_previews:0",
    ]);
  });

  it("stores a durable preview version derived from the selected authoritative state", async () => {
    const conversation = await runCommand("create_chat_conversation", {}, owner) as { id: string };
    const input = { skuId: catalog.skuId, locationId: location.id, binId: location.binId, qty: 1, type: "adjustment" as const };
    const before = await runCommand("preview_command", {
      name: "record_movement", input, conversationId: conversation.id,
    }, owner) as { preview: { previewToken: string; version: Record<string, unknown> } };
    expect(before.preview.version).toMatchObject({
      sku: { id: catalog.skuId }, location: { id: location.id }, bin: { id: location.binId },
      stock: { movementCount: expect.any(Number), qty: expect.any(Number), bbl: expect.any(Number) },
    });
    expect(JSON.parse(sql(`select version::text from private.command_previews where token='${before.preview.previewToken}'`)[0]))
      .toEqual(before.preview.version);

    await runCommand("record_movement", { ...input, qty: 2 }, owner);
    const after = await runCommand("preview_command", {
      name: "record_movement", input, conversationId: conversation.id,
    }, owner) as { preview: { version: Record<string, unknown> } };
    expect(after.preview.version).not.toEqual(before.preview.version);
  });

  it("advertises only staff-entered movement types to composer preview", () => {
    const input = { skuId: catalog.skuId, locationId: location.id, binId: location.binId, qty: -1 };
    const commandSchema = getCommandDefinition("record_movement")!.input;
    const previewSchema = getCommandDefinition("preview_command")!.input;
    for (const type of ["opening_balance", "production_in", "adjustment", "depletion", "destruction", "loss", "sample", "festival_removal", "return_in"]) {
      expect(commandSchema.safeParse({ ...input, type }).success, type).toBe(true);
    }
    for (const type of ["sale_removal", "taproom_transfer", "location_transfer", "repack"]) {
      expect(commandSchema.safeParse({ ...input, type }).success, type).toBe(false);
      expect(previewSchema.safeParse({
        name: "record_movement", input: { ...input, type }, conversationId: randomUUID(),
      }).success, `preview ${type}`).toBe(false);
    }
  });

  it("refuses order-owned movement types at the SQL preview owner", async () => {
    const conversation = await runCommand("create_chat_conversation", {}, owner) as { id: string };
    const channel = await channelId(breweryId, "Wholesale");
    const errors = [];
    for (const type of ["sale_removal", "taproom_transfer"] as const) {
      const result = await owner.db.rpc("preview_inventory_movement", {
        p_brewery: breweryId, p_sku: catalog.skuId, p_location: location.id, p_bin: location.binId,
        p_qty: -1, p_type: type, p_sale_channel: type === "sale_removal" ? channel : null,
        p_dest_state: type === "sale_removal" ? "PA" : null, p_note: null, p_lot: null,
        p_conversation: conversation.id,
      });
      errors.push(result.error?.message ?? null);
    }
    expect(errors).toEqual([
      expect.stringMatching(/not supported in chat/i),
      expect.stringMatching(/not supported in chat/i),
    ]);
  });

  it("refuses order-owned chat commits at SQL while preserving ordinary-origin compatibility", async () => {
    await runCommand("record_movement", {
      skuId: catalog.skuId, locationId: location.id, binId: location.binId, qty: 10, type: "opening_balance",
    }, owner);
    const conversation = await runCommand("create_chat_conversation", {}, owner) as { id: string };
    const channel = await channelId(breweryId, "Wholesale");
    const results: { uiError: string | null; chatError: string | null }[] = [];
    for (const type of ["sale_removal", "taproom_transfer"] as const) {
      const saleChannel = type === "sale_removal" ? `'${channel}'::uuid` : "null::uuid";
      const destState = type === "sale_removal" ? "'PA'::text" : "null::text";
      const token = randomUUID();
      sql(`insert into private.command_previews(token,actor_id,brewery_id,command_name,rpc_name,canonical_input,effects,warnings,version,conversation_id)
        values('${token}','${owner.userId}','${breweryId}','record_movement','record_inventory_movement',
          jsonb_build_object('brewery','${breweryId}'::uuid,'sku','${catalog.skuId}'::uuid,'location','${location.id}'::uuid,
            'bin','${location.binId}'::uuid,'qty',-1,'type','${type}','sale_channel',${saleChannel},
            'dest_state',${destState},'note',null,'lot',null),'[]','[]','{}','${conversation.id}')`);
      const params = {
        p_brewery: breweryId, p_sku: catalog.skuId, p_location: location.id, p_bin: location.binId,
        p_qty: -1, p_type: type, p_sale_channel: type === "sale_removal" ? channel : null,
        p_dest_state: type === "sale_removal" ? "PA" : null, p_note: null, p_lot: null,
      };
      const ui = await owner.db.rpc("record_inventory_movement", {
        ...params, p_request_id: randomUUID(), p_origin: "ui", p_conversation: null, p_preview_token: null,
      });
      const chat = await owner.db.rpc("record_inventory_movement", {
        ...params, p_request_id: randomUUID(), p_origin: "chat", p_conversation: conversation.id, p_preview_token: token,
      });
      results.push({ uiError: ui.error?.message ?? null, chatError: chat.error?.message ?? null });
    }
    expect(results.map(({ uiError }) => uiError)).toEqual([null, null]);
    expect(results.map(({ chatError }) => chatError)).toEqual([
      expect.stringMatching(/not supported in chat/i),
      expect.stringMatching(/not supported in chat/i),
    ]);
  });

  it("refuses chat-origin movement without a bound preview while ordinary form movement still works", async () => {
    const movementCount = Number(sql(`select count(*) from public.inventory_movements where brewery_id='${breweryId}'`)[0]);
    const ordinary = await runCommand("record_movement", {
      skuId: catalog.skuId, locationId: location.id, binId: location.binId, qty: 2, type: "opening_balance",
    }, owner) as { id: string };
    expect(ordinary.id).toMatch(/^[0-9a-f-]{36}$/);

    const conversation = await runCommand("create_chat_conversation", {}, owner) as { id: string };
    const attempted = await owner.db.rpc("record_inventory_movement", {
      p_brewery: breweryId, p_sku: catalog.skuId, p_location: location.id, p_bin: location.binId,
      p_qty: 1, p_type: "adjustment", p_sale_channel: null, p_dest_state: null, p_note: null,
      p_request_id: randomUUID(), p_lot: null, p_origin: "chat", p_conversation: conversation.id,
      p_preview_token: null,
    });
    expect(attempted.error?.message).toMatch(/preview token required/i);
    expect(sql(`select count(*) from public.inventory_movements where brewery_id='${breweryId}'`)).toEqual([String(movementCount + 1)]);
  });

  it("binds confirmation to its author, conversation, and canonical input and records one replay-safe result", async () => {
    const conversation = await runCommand("create_chat_conversation", {}, owner) as { id: string };
    const otherConversation = await runCommand("create_chat_conversation", {}, owner) as { id: string };
    const input = {
      skuId: catalog.skuId, locationId: location.id, binId: location.binId, qty: 3, type: "adjustment" as const,
    };
    const proposal = await runCommand("preview_command", {
      name: "record_movement", input, conversationId: conversation.id,
    }, owner) as { preview: { previewToken: string } };

    const wrongConversation = {
      requestId: randomUUID(), correlationId: randomUUID(), origin: "chat" as const,
      conversationId: otherConversation.id, previewToken: proposal.preview.previewToken,
    };
    await expect(runCommand("record_movement", input, owner, wrongConversation)).rejects.toMatchObject({
      message: expect.stringMatching(/invalid preview token/i),
    });

    const requestId = randomUUID();
    const execution = {
      requestId, correlationId: randomUUID(), origin: "chat" as const,
      conversationId: conversation.id, previewToken: proposal.preview.previewToken,
    };
    const first = await runCommand("record_movement", input, owner, execution) as { id: string };
    await expect(runCommand("record_movement", input, owner, execution)).resolves.toEqual(first);
    const history = await runCommand("get_chat_history", { conversationId: conversation.id }, owner) as {
      messages: { role: string; request_id: string | null; result: unknown }[];
    };
    expect(history.messages).toEqual([
      expect.objectContaining({ role: "result", request_id: requestId, result: first }),
    ]);
    expect(sql(`select count(*) from public.inventory_movements where id='${first.id}'`)).toEqual(["1"]);
  });
});
