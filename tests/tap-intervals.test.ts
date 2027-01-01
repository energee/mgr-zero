import { rawDatabase } from "./raw-database";
import { assert } from "vitest";
import { Client } from "pg";
import { expect, it } from "vitest";
import { DB, admin, closePgSessions, ins, makeBrewery, makeStaffCtx, orderLineBaseline, priceSku, seedCatalog, seedCustomer, seedLocation, sql, staffSession } from "./helpers";
import { runCommand } from "@/lib/commands/registry";
import "@/lib/commands/all";

async function fixture() {
  const brewery = await makeBrewery(), ctx = await makeStaffCtx(brewery.id, "taproom");
  const cat = await seedCatalog(brewery.id, { packageType: "keg", bblPerUnit: .5 });
  const location = await seedLocation(brewery.id, { uses: ["taproom"] });
  return { brewery, ctx, cat, location };
}
type F = Awaited<ReturnType<typeof fixture>>;
const input = (f: F) => ({ p_brewery: f.brewery.id, p_location: f.location.id, p_sku: f.cat.skuId, p_label: null, p_nominal_bbl: null, p_tap_number: null, p_opening_fill: 1, p_request_id: crypto.randomUUID() });
const state = (f: F) => sql(`select (select count(*) from public.tap_intervals where brewery_id='${f.brewery.id}')||':'||(select count(*) from public.inventory_movements where brewery_id='${f.brewery.id}')||':'||(select count(*) from private.command_requests where brewery_id='${f.brewery.id}')`);
const fingerprint = (f: F) => sql(`select md5(coalesce(jsonb_agg(to_jsonb(t) order by id)::text,'')) from public.inventory_movements t where brewery_id='${f.brewery.id}'; select md5(coalesce(jsonb_agg(to_jsonb(t) order by request_id)::text,'')) from private.command_requests t where brewery_id='${f.brewery.id}'`);
async function open(f: F) { const r = await f.ctx.db.rpc("tap_keg", input(f)); expect(r.error).toBeNull(); return r.data; }
const close = (f: F, id: string) => ({ p_brewery: f.brewery.id, p_interval: id, p_closing_fill: 0, p_reason: "Empty", p_request_id: crypto.randomUUID() });
const swap = (f: F, id: string) => ({ ...close(f,id), p_sku: null, p_label: null, p_nominal_bbl: null, p_tap_number: null, p_opening_fill: 1 });

it("opens packaged kegs with frozen nominal volume, stock flag, optional repeatable numbers and complete read", async () => {
  const f = await fixture(); const i = input(f);
  const first = await f.ctx.db.rpc("tap_keg", i); expect(first.error).toBeNull();
  expect(first.data).toMatchObject({ sku_id: f.cat.skuId, nominal_bbl: .5, not_in_inventory: true, opening_fill: 1, opened_by: f.ctx.userId });
  await ins("inventory_movements", { brewery_id: f.brewery.id, sku_id: f.cat.skuId, location_id: f.location.id, bin_id: f.location.binId, qty: 4, type: "opening_balance", created_by: f.ctx.userId });
  for (const opening_fill of [.25,.5,.6,1]) {
    const r = await f.ctx.db.rpc("tap_keg", { ...input(f), p_tap_number: "1", p_opening_fill: opening_fill });
    expect(r.error).toBeNull(); assert(r.data !== null);
    expect(r.data.not_in_inventory).toBe(false);
  }
  expect((await admin.from("formats").update({ bbl_per_unit: .25 }).eq("id", f.cat.formatId)).error).toBeNull();
  expect((await f.ctx.db.rpc("tap_keg", i)).data).toEqual(first.data);
  const rows = await runCommand("list_open_taps", { locationId: f.location.id }, f.ctx) as { nominal_bbl: number; tap_number: string | null }[];
  expect(rows).toHaveLength(5); expect(rows.every(r => r.nominal_bbl === .5)).toBe(true); expect(rows.at(-1)?.tap_number).toBeNull();
  expect(state(f)).toEqual(["5:1:5"]);
});

it("atomically swaps, defaults own SKU, replays frozen identity after later close and rejects changed payload", async () => {
  const f = await fixture(), a = await open(f);
  assert(a !== null);
  const i = swap(f, a.id);
  const b = await f.ctx.db.rpc("swap_keg", i); expect(b.error).toBeNull();
  assert(b.data !== null);
  expect(b.data.outgoing).toMatchObject({ id: a.id, closed_by: f.ctx.userId, closing_fill: 0 });
  expect(b.data.incoming.sku_id).toBe(f.cat.skuId);
  expect((await f.ctx.db.rpc("swap_keg", swap(f,b.data.incoming.id))).error).toBeNull();
  expect((await f.ctx.db.rpc("swap_keg", i)).data).toEqual(b.data);
  const before = state(f);
  expect((await f.ctx.db.rpc("swap_keg", { ...i, p_reason: "Different" })).error?.code).toBe("MG409");
  expect((await f.ctx.db.rpc("swap_keg", { ...i, p_request_id: crypto.randomUUID() })).error?.code).toBe("MG409");
  expect(state(f)).toEqual(before);
});

it("validates incoming identity after closing within the transaction, with no partial close or claimed request", async () => {
  const f = await fixture(), foreign = await fixture(), a = await open(f), before = state(f), effects = fingerprint(f);
  for (const change of [{ p_sku: foreign.cat.skuId }, { p_sku: crypto.randomUUID() }, { p_label: "ambiguous" }, { p_opening_fill: .75 }, { p_nominal_bbl: .5 }]) {
    assert(a !== null);
    expect((await f.ctx.db.rpc("swap_keg", { ...swap(f,a.id), ...change })).error).not.toBeNull();
    expect(state(f)).toEqual(before); expect(fingerprint(f)).toEqual(effects);
    expect((await admin.from("tap_intervals").select("closed_at").eq("id",a.id).single()).data?.closed_at).toBeNull();
  }
});

it("guests require explicit label and finite size, and never fabricate a SKU", async () => {
  const f = await fixture();
  const i = { ...input(f), p_sku: null, p_label: "Guest cider", p_nominal_bbl: .5 };
  const a = await f.ctx.db.rpc("tap_keg", i); expect(a.error).toBeNull();
  expect(a.data).toMatchObject({ sku_id: null, label: "Guest cider", nominal_bbl: .5, not_in_inventory: true });
  assert(a.data !== null);
  expect((await f.ctx.db.rpc("swap_keg", swap(f,a.data.id))).error).not.toBeNull();
  expect((await f.ctx.db.rpc("swap_keg", { ...swap(f,a.data.id), p_label: "Next guest", p_nominal_bbl: .25 })).error).toBeNull();
  for (const change of [{ p_label: null }, { p_label: " " }, { p_nominal_bbl: 0 }, { p_nominal_bbl: "NaN" }, { p_nominal_bbl: "Infinity" }]) {
    expect((await rawDatabase(f.ctx.db).rpc("tap_keg", { ...i, ...change, p_request_id: crypto.randomUUID() })).error).not.toBeNull();
  }
});

it("saves 75% and Full through commands without changing older history or stock", async () => {
  const f = await fixture();
  const old = await open(f); assert(old !== null);
  await kick(f, old.id, .25);
  const before = await runCommand("list_tap_history", { locationId: f.location.id }, f.ctx) as { id: string }[];
  const ledger = await removals(f);
  for (const closeFill of [.75, 1]) {
    for (const name of ["kick_keg", "swap_keg"]) {
      const tapped = await open(f); assert(tapped !== null);
      await runCommand(name, { openIntervalId: tapped.id, closeFill, reason: "Tapped by mistake", ...(name === "swap_keg" ? { incomingOpeningFill: 1 } : {}) }, f.ctx);
    }
  }
  const history = await runCommand("list_tap_history", { locationId: f.location.id }, f.ctx) as { id: string; closing_fill: number; close_reason: string }[];
  expect(history.find(row => row.id === old.id)).toEqual(before[0]);
  expect(history.filter(row => row.id !== old.id).map(row => [row.closing_fill, row.close_reason]).sort()).toEqual([
    [.75, "Tapped by mistake"], [.75, "Tapped by mistake"], [1, "Tapped by mistake"], [1, "Tapped by mistake"],
  ]);
  expect(await removals(f)).toEqual(ledger);
});

it("serializes two swaps and kick versus swap: exactly one close and at most one incoming", async () => {
  for (const rival of ["swap_keg", "kick_keg"] as const) {
    const f = await fixture(), a = await open(f);
    assert(a !== null);
    const results = await Promise.all([f.ctx.db.rpc("swap_keg", swap(f,a.id)), f.ctx.db.rpc(rival, rival === "swap_keg" ? swap(f,a.id) : close(f,a.id))]);
    expect(results.filter(r => !r.error)).toHaveLength(1); expect(results.filter(r => r.error?.code === "MG409")).toHaveLength(1);
    const rows = await admin.from("tap_intervals").select("id,closed_at").eq("brewery_id",f.brewery.id);
    expect(rows.data?.filter(r => r.closed_at)).toHaveLength(1); expect(rows.data!.length).toBeLessThanOrEqual(2);
  }
});

it("rejects foreign locations, nonkeg SKUs, invalid fills and direct DML, preserving ledger and request state", async () => {
  const f = await fixture(), other = await fixture(), a = await open(f);
  const can = await seedCatalog(f.brewery.id, { product: "Can", sku: "Can" });
  const warehouse = await seedLocation(f.brewery.id, { name: "Warehouse" });
  const before = state(f);
  for (const change of [{ p_location: other.location.id }, { p_location: warehouse.id }, { p_sku: can.skuId }, { p_sku: "bad" }, { p_opening_fill: 0 }, { p_opening_fill: null }, { p_sku: other.cat.skuId }, { p_nominal_bbl: .25 }])
    expect((await f.ctx.db.rpc("tap_keg", { ...input(f), ...change })).error).not.toBeNull();
  assert(a !== null);
  for (const p_closing_fill of [.6, .9, -1, null]) expect((await f.ctx.db.rpc("kick_keg", { ...close(f,a.id), p_closing_fill })).error).not.toBeNull();
  expect((await other.ctx.db.rpc("kick_keg", close(f,a.id))).error?.code).toBe("42501");
  expect((await other.ctx.db.rpc("kick_keg", { ...close(other,a.id) })).error).not.toBeNull();
  for (const role of ["sales","brewer"] as const) {
    const ctx = await makeStaffCtx(f.brewery.id,role);
    expect((await ctx.db.rpc("tap_keg",input(f))).error?.code).toBe("42501");
    assert(a !== null);
    expect((await ctx.db.rpc("kick_keg",close(f,a.id))).error?.code).toBe("42501");
    expect((await ctx.db.rpc("list_open_taps",{ p_brewery: f.brewery.id,p_location:f.location.id })).error?.code).toBe("42501");
  }
  for (const role of ["admin","warehouse"] as const) {
    const ctx = await makeStaffCtx(f.brewery.id,role);
    const r = await ctx.db.rpc("tap_keg",input(f)); expect(r.error).toBeNull();
    assert(r.data !== null);
    expect((await ctx.db.rpc("kick_keg",close(f,r.data.id))).error).toBeNull();
  }
  expect((await rawDatabase(f.ctx.db).from("tap_intervals").insert({})).error?.code).toBe("42501");

  expect((await f.ctx.db.from("tap_intervals").update({ label: "bad" }).eq("id",a.id)).error?.code).toBe("42501");
  expect((await f.ctx.db.from("tap_intervals").delete().eq("id",a.id)).error?.code).toBe("42501");
  expect(before).toEqual(["1:0:1"]);
  expect(state(f)).toEqual(["3:0:5"]);
});

it("returns every open interval beyond 1000 and bounded closed history without private user fields", async () => {
  const f = await fixture();
  const actorEmail = (await admin.auth.admin.getUserById(f.ctx.userId)).data.user!.email!;
  sql(`insert into public.tap_intervals(brewery_id,location_id,label,nominal_bbl,opening_fill,not_in_inventory,opened_by)
    select '${f.brewery.id}','${f.location.id}','Guest '||i,.5,1,true,'${f.ctx.userId}' from generate_series(1,1005) i`);
  const rows = await runCommand("list_open_taps", { locationId: f.location.id }, f.ctx) as { id: string }[];
  expect(rows).toHaveLength(1005);
  for (const r of rows.slice(0,3)) expect((await f.ctx.db.rpc("kick_keg", close(f,r.id))).error).toBeNull();
  const history = await runCommand("list_tap_history", { locationId: f.location.id }, f.ctx) as { opened_by_label: string; closed_by_label: string }[];
  expect(history).toHaveLength(3);
  for (const row of history) {
    expect(row.opened_by_label).toContain(actorEmail);
    expect(row.closed_by_label).toContain(actorEmail);
    for (const key of ["email", "password", "raw_user_meta_data", "raw_app_meta_data"]) expect(row).not.toHaveProperty(key);
  }
  expect(history[0]).toHaveProperty("closed_by_label");
  sql(`insert into public.tap_intervals(brewery_id,location_id,label,nominal_bbl,opening_fill,not_in_inventory,opened_by,closed_at,closed_by,closing_fill,close_reason)
    select '${f.brewery.id}','${f.location.id}','Closed '||i,.5,1,true,'${f.ctx.userId}',now(),'${f.ctx.userId}',0,'Empty' from generate_series(1,55) i`);
  expect(await runCommand("list_tap_history", { locationId:f.location.id }, f.ctx)).toHaveLength(50);
  const stale = await f.ctx.db.rpc("kick_keg", close(f, rows[0].id));
  expect(stale.error).toMatchObject({ code: "MG409" });
  expect(stale.error?.message).toContain(actorEmail);
  expect(stale.error?.message).not.toContain(f.ctx.userId);
  expect((await runCommand("list_open_taps", { locationId: f.location.id }, f.ctx) as unknown[])).toHaveLength(1002);
});

it("rechecks role before successful replay and canonicalizes UUIDs and trimmed input", async () => {
  const f = await fixture(), i = input(f);
  const first = await f.ctx.db.rpc("tap_keg",i); expect(first.error).toBeNull();
  expect((await f.ctx.db.rpc("tap_keg", { ...i, p_sku: i.p_sku.toUpperCase(), p_location: i.p_location.toUpperCase() })).data).toEqual(first.data);
  expect((await admin.from("brewery_users").update({ roles: ["sales"] }).eq("user_id",f.ctx.userId).eq("brewery_id",f.brewery.id)).error).toBeNull();
  expect((await f.ctx.db.rpc("tap_keg",i)).error?.code).toBe("42501");
  expect(state(f)).toEqual(["1:0:1"]);
});


it("competing swap and kick connections wait for the outgoing row and cannot close it twice", async () => {
  for (const operation of ["swap_keg", "kick_keg"] as const) {
  const f = await fixture(), a = await open(f), client = new Client({ connectionString: DB });
  await client.connect(); let pending: PromiseLike<unknown> | undefined;
  try {
    await client.query("begin");
    await client.query("select set_config('request.jwt.claim.sub',$1,true)", [f.ctx.userId]);
    await client.query("set local role authenticated");
    assert(a !== null);
      const b = await client.query("select public.swap_keg($1,$2,0,'Empty',null,null,null,null,1,$3) result", [f.brewery.id,a.id,crypto.randomUUID()]);
      const rival = f.ctx.db.rpc(operation,operation === "swap_keg" ? swap(f,a.id) : close(f,a.id)).then(r => r); pending = rival;
    let waiting = false;
    for (let i=0;i<100;i++) {
      const locks = sql("select 1 from pg_locks where locktype='transactionid' and not granted");
      if (locks.length) { waiting=true; break; }
      await new Promise(resolve => setTimeout(resolve,10));
    }
    expect(waiting).toBe(true);
    await client.query("commit");
    expect((await rival).error?.code).toBe("MG409");
    const rows = await runCommand("list_open_taps",{ locationId:f.location.id },f.ctx) as { id:string }[];
    expect(rows.map(r=>r.id)).toEqual([b.rows[0].result.incoming.id]);
  } finally { await client.query("rollback"); await client.end(); if(pending) await pending; }
  }
});


it("freezes the format version committed before its opening lock, not a stale pre-lock value", async () => {
  const f = await fixture(), client = new Client({ connectionString: DB });
  await client.connect(); let pending: PromiseLike<unknown> | undefined;
  try {
    await client.query("begin");
    await client.query("update public.formats set bbl_per_unit=.25 where id=$1",[f.cat.formatId]);
    const opening = f.ctx.db.rpc("tap_keg",input(f)).then(r=>r); pending=opening;
    let waiting=false;
    for(let i=0;i<100;i++) {
      if(sql("select 1 from pg_locks where locktype='transactionid' and not granted").length) { waiting=true; break; }
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    expect(waiting).toBe(true); await client.query("commit");
    const result=await opening; expect(result.error).toBeNull(); assert(result.data !== null);
    expect(result.data.nominal_bbl).toBe(.25);
    expect((await admin.from("formats").update({bbl_per_unit:.5}).eq("id",f.cat.formatId)).error).toBeNull();
    expect((await admin.from("tap_intervals").select("nominal_bbl").eq("id",result.data.id).single()).data?.nominal_bbl).toBe(.25);
  } finally { await client.query("rollback"); await client.end(); if(pending) await pending; }
});

it("freezes the authoritative composed packaged keg volume too", async () => {
  const f = await fixture();
  const child = await ins("formats",{brewery_id:f.brewery.id,name:"Keg component",basis:"packaged",package_type:"keg",bbl_per_unit:.25});
  expect((await admin.from("formats").update({bbl_per_unit:null}).eq("id",f.cat.formatId)).error).toBeNull();
  await ins("format_components",{brewery_id:f.brewery.id,parent_format_id:f.cat.formatId,child_format_id:child.id,qty:2});
  const a=await open(f); assert(a !== null);
  expect(a.nominal_bbl).toBe(.5);
  expect((await admin.from("formats").update({bbl_per_unit:.5}).eq("id",child.id)).error).toBeNull();
  expect((await admin.from("tap_intervals").select("nominal_bbl").eq("id",a.id).single()).data?.nominal_bbl).toBe(.5);
  const next = await open(f);
  assert(next !== null);
  expect(next.nominal_bbl).toBe(1);
});

it("tenant foreign keys reject foreign locations and SKUs even through fixture inserts", async () => {
  const f=await fixture(), other=await fixture();
  const row={brewery_id:f.brewery.id,location_id:f.location.id,sku_id:f.cat.skuId,nominal_bbl:.5,opening_fill:1,not_in_inventory:true,opened_by:f.ctx.userId};
  for(const change of [{location_id:other.location.id},{sku_id:other.cat.skuId}])
    expect((await admin.from("tap_intervals").insert({...row,...change})).error?.code).toBe("23503");
});

it("rejects invalid new tap numbers at the RPC boundary without partial swap or request effects", async () => {
  const f = await fixture(), outgoing = await open(f);
  assert(outgoing !== null);
  const before = state(f), effects = fingerprint(f);
  for (const tapNumber of ["abc", "-3", "1.5", "1e2", "0", "000", " ", "+3", "9007199254740992", "99999999999999999999", "9".repeat(81)]) {
    const tapped = await f.ctx.db.rpc("tap_keg", { ...input(f), p_tap_number: tapNumber });
    expect(tapped.error?.code).toBe("P0001");
    const swapped = await f.ctx.db.rpc("swap_keg", { ...swap(f, outgoing.id), p_tap_number: tapNumber });
    expect(swapped.error?.code).toBe("P0001");
    await expect(runCommand("tap_keg", { locationId: f.location.id, keg: { skuId: f.cat.skuId }, openingFill: 1, tapNumber }, f.ctx)).rejects.toMatchObject({ status: 400 });
    await expect(runCommand("swap_keg", { openIntervalId: outgoing.id, closeFill: 0, reason: "Empty", incomingOpeningFill: 1, tapNumber }, f.ctx)).rejects.toMatchObject({ status: 400 });
    expect(state(f)).toEqual(before);
    expect(fingerprint(f)).toEqual(effects);
    expect((await admin.from("tap_intervals").select("closed_at").eq("id", outgoing.id).single()).data?.closed_at).toBeNull();
  }
  for (const tapNumber of [null, "1", "1", "003", "9007199254740991", "0".repeat(79) + "1"]) {
    const tapped = await f.ctx.db.rpc("tap_keg", { ...input(f), p_tap_number: tapNumber });
    expect(tapped.error).toBeNull();
    expect(tapped.data).toMatchObject({ tap_number: tapNumber });
  }
});

it("lists taps in number order, then old text labels, then kegs with no number (#2789)", async () => {
  const f = await fixture();
  // A new tap needs a whole number, so the old label is written the way it was first stored.
  for (const [name, tap] of [["Ten", "'10'"], ["None", "null"], ["Two", "'2'"], ["Old", "'abc'"], ["Old four", "'#4'"], ["Second on two", "'2'"], ["One", "'1'"]]) {
    sql(`begin;
      set local session_replication_role = replica;
      insert into public.tap_intervals(brewery_id,location_id,label,nominal_bbl,tap_number,opening_fill,not_in_inventory,opened_by)
      values ('${f.brewery.id}','${f.location.id}','${name}',.5,${tap},1,true,'${f.ctx.userId}');
      commit;`, true);
  }
  const rows = await runCommand("list_open_taps", { locationId: f.location.id }, f.ctx) as { label: string }[];
  expect(rows.map(row => row.label)).toEqual(["One", "Two", "Second on two", "Ten", "Old four", "Old", "None"]);
});

it("keeps historical invalid tap labels readable, kickable, and command replays recoverable", async () => {
  const f = await fixture(), request = input(f);
  const legacy = sql(`begin;
    set local session_replication_role = replica;
    set local request.jwt.claim.sub = '${f.ctx.userId}';
    select public.tap_keg('${request.p_brewery}','${request.p_location}','${request.p_sku}',null,null,'abc',1,'${request.p_request_id}')->>'id';
    commit;`, true)[0];
  expect((await f.ctx.db.rpc("tap_keg", { ...request, p_tap_number: "abc" })).data).toMatchObject({ id: legacy, tap_number: "abc" });
  await expect(runCommand("tap_keg", { locationId: f.location.id, keg: { skuId: f.cat.skuId }, openingFill: 1, tapNumber: "abc" }, f.ctx,
    { requestId: request.p_request_id, correlationId: crypto.randomUUID(), origin: "ui" })).resolves.toMatchObject({ id: legacy, tap_number: "abc" });
  expect(await runCommand("list_open_taps", { locationId: f.location.id }, f.ctx)).toEqual(expect.arrayContaining([expect.objectContaining({ id: legacy, tap_number: "abc" })]));
  expect((await f.ctx.db.rpc("kick_keg", close(f, legacy))).error).toBeNull();
  expect(await runCommand("list_tap_history", { locationId: f.location.id }, f.ctx)).toEqual(expect.arrayContaining([expect.objectContaining({ id: legacy, tap_number: "abc" })]));
});

it("replays a committed legacy swap through the command boundary without applying it twice", async () => {
  const f = await fixture(), outgoing = await open(f), requestId = crypto.randomUUID();
  assert(outgoing !== null);
  sql(`begin;
    set local session_replication_role = replica;
    set local request.jwt.claim.sub = '${f.ctx.userId}';
    select public.swap_keg('${f.brewery.id}','${outgoing.id}',0,'Empty',null,null,null,'abc',1,'${requestId}');
    commit;`, true);
  const original = await f.ctx.db.rpc("swap_keg", { ...swap(f, outgoing.id), p_tap_number: "abc", p_request_id: requestId });
  expect(original.error).toBeNull();
  const before = state(f), effects = fingerprint(f);
  const commandInput = { openIntervalId: outgoing.id, closeFill: 0, reason: "Empty", incomingOpeningFill: 1, tapNumber: "abc" };
  const execution = { requestId, correlationId: crypto.randomUUID(), origin: "ui" as const };
  await expect(runCommand("swap_keg", commandInput, f.ctx, execution)).resolves.toEqual(original.data);
  expect(state(f)).toEqual(before);
  expect(fingerprint(f)).toEqual(effects);
  const sales = await makeStaffCtx(f.brewery.id, "sales");
  await expect(runCommand("swap_keg", commandInput, sales, execution)).rejects.toMatchObject({ status: 403 });
  const other = await fixture();
  await expect(runCommand("swap_keg", commandInput, other.ctx, execution)).rejects.toMatchObject({ status: 400 });
  expect(state(f)).toEqual(before);
});

it("keeps the verified account email beside editable tap-history names", async () => {
  const f = await fixture();
  expect((await admin.auth.admin.updateUserById(f.ctx.userId, { user_metadata: { full_name: "  Dana Brewer  " } })).error).toBeNull();
  const email = (await admin.auth.admin.getUserById(f.ctx.userId)).data.user!.email!;
  const opened = await open(f);
  assert(opened !== null);
  const active = await runCommand("list_open_taps", { locationId: f.location.id }, f.ctx) as { id: string; opened_by_label: string }[];
  const openingLabel = active.find(row => row.id === opened.id)?.opened_by_label;
  expect(openingLabel).toContain("Dana Brewer");
  expect(openingLabel).toContain(email);
  expect((await f.ctx.db.rpc("kick_keg", close(f, opened.id))).error).toBeNull();
  const history = await runCommand("list_tap_history", { locationId: f.location.id }, f.ctx) as { id: string; opened_by_label: string; closed_by_label: string }[];
  const interval = history.find(row => row.id === opened.id)!;
  for (const field of ["opened_by_label", "closed_by_label"] as const) {
    expect(interval[field]).toContain("Dana Brewer");
    expect(interval[field]).toContain(email);
  }
  for (const key of ["email", "password", "raw_user_meta_data", "raw_app_meta_data"]) expect(interval).not.toHaveProperty(key);
  const conflict = await f.ctx.db.rpc("kick_keg", close(f, opened.id));
  expect(conflict.error?.message).toContain("Dana Brewer");
  expect(conflict.error?.message).toContain(email);
  expect((await admin.auth.admin.updateUserById(f.ctx.userId, { user_metadata: { full_name: " " } })).error).toBeNull();
  const renamedHistory = await runCommand("list_tap_history", { locationId: f.location.id }, f.ctx) as { id: string; opened_by_label: string; closed_by_label: string }[];
  const renamedInterval = renamedHistory.find(row => row.id === opened.id);
  assert(renamedInterval !== undefined);
  for (const field of ["opened_by_label", "closed_by_label"] as const) {
    expect(renamedInterval[field]).toContain(email);
    expect(renamedInterval[field]).not.toContain("Dana Brewer");
  }
});

/** Names the location's first bin as its taproom bin; its other bin stands in for the warehouse. */
async function warehouseBeside(f: F) {
  const other = await admin.from("bins").select("id").eq("location_id", f.location.id).neq("id", f.location.binId).limit(1).single();
  expect((await admin.from("bins").update({ for_taproom: true }).eq("id", f.location.binId)).error).toBeNull();
  return other.data!.id;
}
async function lot(f: F, code: string, packaged_on: string) {
  const run = await ins("packaging_runs", { brewery_id: f.brewery.id, brand_id: f.cat.brandId, planned_on: packaged_on, created_by: f.ctx.userId });
  return (await ins("lots", { brewery_id: f.brewery.id, packaging_run_id: run.id, brand_id: f.cat.brandId, code, packaged_on })).id;
}
const stock = (f: F, qty: number, at: { bin?: string; lot?: string } = {}) => ins("inventory_movements", { brewery_id: f.brewery.id, sku_id: f.cat.skuId,
  location_id: f.location.id, bin_id: at.bin ?? f.location.binId, lot_id: at.lot ?? null, qty, type: "opening_balance", created_by: f.ctx.userId });
/** What left stock, oldest first. */
const removals = async (f: F) => (await admin.from("inventory_movements").select("qty,bin_id,lot_id").eq("brewery_id", f.brewery.id).neq("type", "opening_balance").order("created_at")).data;
async function kick(f: F, id: string, fill = 0) {
  const r = await f.ctx.db.rpc("kick_keg", { ...close(f, id), p_closing_fill: fill });
  expect(r.error).toBeNull(); assert(r.data !== null);
  return r.data;
}

it("a kick at Empty removes one keg as a taproom sale, once, and Admin can reverse it", async () => {
  const f = await fixture(); await stock(f, 2);
  const tapped = await f.ctx.db.rpc("tap_keg", { ...input(f), p_tap_number: "2" });
  assert(tapped.data !== null);
  const request = close(f, tapped.data.id);
  const kicked = await f.ctx.db.rpc("kick_keg", request);
  expect(kicked.error).toBeNull(); assert(kicked.data !== null);
  expect((await f.ctx.db.rpc("kick_keg", request)).data).toEqual(kicked.data);
  const written = await admin.from("inventory_movements").select("id,qty,bbl,type,tax_treatment,ref,note,created_by,sale_channels(system_code)").eq("brewery_id", f.brewery.id).neq("type", "opening_balance");
  expect(written.data).toEqual([{ id: kicked.data.movement_id, qty: -1, bbl: -.5, type: "depletion", tax_treatment: "taxable", ref: null,
    note: "Kicked, Tap 2", created_by: f.ctx.userId, sale_channels: { system_code: "taproom" } }]);

  const owner = await makeStaffCtx(f.brewery.id, "admin");
  await runCommand("reverse_inventory_movement", { movementId: kicked.data.movement_id!, note: "Wrong tap" }, owner);
  expect((await removals(f))!.map(row => row.qty)).toEqual([-1, 1]);
});

it("a keg pulled with beer remaining, and any guest keg, leaves stock alone", async () => {
  const f = await fixture(); await stock(f, 2);
  for (const fill of [.25, .5, .75, 1]) {
    const tapped = await open(f); assert(tapped !== null);
    expect(await kick(f, tapped.id, fill)).toMatchObject({ closing_fill: fill, movement_id: null });
  }
  const guest = await f.ctx.db.rpc("tap_keg", { ...input(f), p_sku: null, p_label: "Guest cider", p_nominal_bbl: .5 });
  expect(await kick(f, guest.data!.id)).toMatchObject({ movement_id: null });
  expect(await removals(f)).toEqual([]);
});

it("a kick takes the taproom bin's oldest lot, and an older lot in the warehouse stays until that bin is empty", async () => {
  // This keg goes on before any stock is recorded, so its tap has no keg to move.
  const f = await fixture(), warehouse = await warehouseBeside(f), early = await open(f);
  const [oldest, older, newer] = [await lot(f, "A", "2026-01-01"), await lot(f, "B", "2026-02-01"), await lot(f, "C", "2026-03-01")];
  await stock(f, 1, { bin: warehouse, lot: oldest }); await stock(f, 1, { lot: newer }); await stock(f, 1, { lot: older });
  const kegs = [await open(f), await open(f), early];
  for (const keg of kegs) await kick(f, keg!.id);
  expect(await removals(f)).toEqual([
    { qty: -1, bin_id: f.location.binId, lot_id: older }, { qty: -1, bin_id: f.location.binId, lot_id: newer }, { qty: -1, bin_id: warehouse, lot_id: oldest },
  ]);
});

it("a kick with no such keg in stock closes the tap, removes nothing and says so", async () => {
  const f = await fixture(), empty = await open(f);
  assert(empty !== null);
  expect(await kick(f, empty.id)).toMatchObject({ closing_fill: 0, movement_id: null });
  expect(await removals(f)).toEqual([]);
});

it("a kick never takes a keg picked for a transfer or an order", async () => {
  const f = await fixture(), warehouse = await warehouseBeside(f), staff = await makeStaffCtx(f.brewery.id, "admin");
  await stock(f, 1);
  const second = await seedLocation(f.brewery.id, { name: "Second taproom", uses: ["taproom"] });
  const { transferId } = await runCommand("create_stock_transfer", { fromLocationId: f.location.id, toLocationId: second.id,
    lines: [{ skuId: f.cat.skuId, qty: 1, fromBinId: f.location.binId, toBinId: second.binId }] }, staff) as { transferId: string };
  const line = (await admin.from("stock_transfer_lines").select("id").eq("transfer_id", transferId).single()).data!;
  await runCommand("record_stock_transfer_pick", { transferId, picks: [{ lineId: line.id, qty: 1 }] }, staff);
  expect(await kick(f, (await open(f))!.id)).toMatchObject({ movement_id: null });

  await stock(f, 1, { bin: warehouse });
  const customer = await seedCustomer(f.brewery.id), other = await seedCatalog(f.brewery.id, { product: "Helles", sku: "Helles case" });
  for (const cat of [f.cat, other]) await priceSku(f.brewery.id, { ...cat, saleChannelId: customer.saleChannelId, cents: 1000 });
  const { order_id: orderId } = await runCommand("create_order", { kind: "wholesale", fromLocationId: f.location.id, customerId: customer.customerId,
    shipToId: customer.shipToId, lines: [{ skuId: f.cat.skuId, qty: 1 }, { skuId: other.skuId, qty: 1 }] }, staff) as { order_id: string };
  await runCommand("submit_order", { orderId }, staff); await runCommand("confirm_order", { orderId }, staff);
  // The first pick leaves the order confirmed, as adding a line to a picked order does. The keg is pulled either way.
  for (const [skuId, status] of [[f.cat.skuId, "confirmed"], [other.skuId, "picked"]] as const) {
    const orderLine = (await admin.from("order_lines").select("id").eq("order_id", orderId).eq("sku_id", skuId).single()).data!;
    await runCommand("record_pick", { orderId, picks: [{ lineId: orderLine.id, qty: 1 }] }, staff);
    expect((await admin.from("orders").select("status").eq("id", orderId).single()).data).toEqual({ status });
    expect(await kick(f, (await open(f))!.id)).toMatchObject({ movement_id: null });
  }
  // Asking for more clears the line's count until it is picked again. The keg already pulled is still held.
  await runCommand("adjust_order_lines", { orderId, expectedLines: orderLineBaseline(orderId), reason: "One more keg", reasonCode: "customer_request",
    lines: [{ skuId: f.cat.skuId, qty: 2 }, { skuId: other.skuId, qty: 1 }] }, staff);
  expect((await admin.from("order_lines").select("qty_picked").eq("order_id", orderId).eq("sku_id", f.cat.skuId).single()).data).toEqual({ qty_picked: null });
  expect(await kick(f, (await open(f))!.id)).toMatchObject({ movement_id: null });
  expect(await removals(f)).toEqual([]);

  // On the truck, the taproom bin's keg is still held. The free one arrives in the warehouse after this keg is tapped.
  expect((await admin.from("stock_transfers").update({ status: "in_transit" }).eq("id", transferId)).error).toBeNull();
  const early = (await open(f))!;
  await stock(f, 1, { bin: warehouse });
  await kick(f, early.id);
  expect(await removals(f)).toEqual([{ qty: -1, bin_id: warehouse, lot_id: null }]);

  // A cancelled order needs its keg no more, even before anyone puts it back.
  await runCommand("cancel_order", { orderId, reason: "Bar closed" }, staff);
  expect((await admin.from("orders").select("needs_restock").eq("id", orderId).single()).data).toEqual({ needs_restock: true });
  expect(await kick(f, (await open(f))!.id)).toMatchObject({ movement_id: expect.any(String) });
});

it("two kegs of one beer kicked at once never remove the same stock twice", async () => {
  const f = await fixture(); await stock(f, 1);
  const first = await open(f), other = await open(f), client = new Client({ connectionString: DB });
  assert(first !== null); assert(other !== null);
  await client.connect(); let pending: PromiseLike<unknown> | undefined;
  try {
    await client.query("begin");
    await client.query("select set_config('request.jwt.claim.sub',$1,true)", [f.ctx.userId]);
    await client.query("set local role authenticated");
    await client.query("select public.kick_keg($1,$2,0,'Empty',$3)", [f.brewery.id, first.id, crypto.randomUUID()]);
    const rival = kick(f, other.id); pending = rival;
    // The second kick waits on this brewery's ledger lock (private.lock_ledger's key).
    await expect.poll(() => sql(`select 1 from pg_locks where locktype='advisory' and objsubid=1 and not granted
      and ((classid::bigint<<32)|objid::bigint)=hashtextextended('ledger:inventory_movements:${f.brewery.id}',0)`).length, { timeout: 10_000 }).toBe(1);
    await client.query("commit");
    expect(await rival).toMatchObject({ closing_fill: 0, movement_id: null });
    expect((await removals(f))!.map(row => row.qty)).toEqual([-1]);
  } finally { await client.query("rollback"); await client.end(); if (pending) await pending; }
});

it("a swap at Empty removes the keg coming off, and its replacement knows none is left", async () => {
  const f = await fixture(); await stock(f, 1);
  const outgoing = await open(f); assert(outgoing !== null);
  expect(outgoing.not_in_inventory).toBe(false);
  const swapped = await f.ctx.db.rpc("swap_keg", swap(f, outgoing.id));
  expect(swapped.error).toBeNull(); assert(swapped.data !== null);
  expect(swapped.data.outgoing.movement_id).not.toBeNull();
  expect(swapped.data.incoming.not_in_inventory).toBe(true);
  expect((await removals(f))!.map(row => row.qty)).toEqual([-1]);
});

it("a kick that must remove a keg fails whole when the Taproom channel is missing", async () => {
  const f = await fixture(); await stock(f, 1);
  const tapped = await open(f); assert(tapped !== null);
  expect((await admin.from("sale_channels").delete().eq("brewery_id", f.brewery.id).eq("system_code", "taproom")).error).toBeNull();
  const refused = await f.ctx.db.rpc("kick_keg", close(f, tapped.id));
  expect(refused.error?.message).toMatch(/restore the Taproom sale channel/);
  expect((await admin.from("tap_intervals").select("closed_at").eq("id", tapped.id).single()).data?.closed_at).toBeNull();
});

/** Kegs moved between bins, oldest first: where from, where to, and why. */
const moves = async (f: F) => (await admin.from("inventory_movements").select("qty,bin_id,lot_id,note").eq("brewery_id", f.brewery.id).eq("type", "location_transfer").order("created_at").order("qty")).data;

it("tapping uses the taproom bin's spare first, then moves the oldest keg from another bin", async () => {
  const f = await fixture(), warehouse = await warehouseBeside(f);
  const [older, newer] = [await lot(f, "A", "2026-01-01"), await lot(f, "B", "2026-02-01")];
  await stock(f, 1, { lot: newer }); await stock(f, 1, { bin: warehouse, lot: newer }); await stock(f, 1, { bin: warehouse, lot: older });
  expect(await open(f)).toMatchObject({ not_in_inventory: false });
  expect(await moves(f)).toEqual([]);
  const second = await f.ctx.db.rpc("tap_keg", { ...input(f), p_tap_number: "2" });
  expect(second.data).toMatchObject({ not_in_inventory: false });
  const move = { lot_id: older, note: "Tapped, Tap 2" };
  expect(await moves(f)).toEqual([{ ...move, qty: -1, bin_id: warehouse }, { ...move, qty: 1, bin_id: f.location.binId }]);
  expect(await open(f)).toMatchObject({ not_in_inventory: false });
  // Three in stock and three on tap: a fourth has no keg left to take.
  expect(await open(f)).toMatchObject({ not_in_inventory: true });
  expect(await moves(f)).toHaveLength(4);
});

it("a tap leaves a picked keg where it is and says its own is not in stock", async () => {
  const f = await fixture(), warehouse = await warehouseBeside(f), staff = await makeStaffCtx(f.brewery.id, "admin");
  await stock(f, 1, { bin: warehouse });
  const second = await seedLocation(f.brewery.id, { name: "Second taproom", uses: ["taproom"] });
  const { transferId } = await runCommand("create_stock_transfer", { fromLocationId: f.location.id, toLocationId: second.id,
    lines: [{ skuId: f.cat.skuId, qty: 1, fromBinId: warehouse, toBinId: second.binId }] }, staff) as { transferId: string };
  const line = (await admin.from("stock_transfer_lines").select("id").eq("transfer_id", transferId).single()).data!;
  await runCommand("record_stock_transfer_pick", { transferId, picks: [{ lineId: line.id, qty: 1 }] }, staff);
  expect(await open(f)).toMatchObject({ not_in_inventory: true });
  expect(await moves(f)).toEqual([]);
});

it("a keg swapped at Half for the same beer moves a new keg, not the one coming off", async () => {
  const f = await fixture(), warehouse = await warehouseBeside(f);
  await stock(f, 1); await stock(f, 1, { bin: warehouse });
  const outgoing = await open(f); assert(outgoing !== null);
  const swapped = await f.ctx.db.rpc("swap_keg", { ...swap(f, outgoing.id), p_closing_fill: .5 });
  expect(swapped.error).toBeNull(); assert(swapped.data !== null);
  expect(swapped.data.incoming.not_in_inventory).toBe(false);
  expect((await moves(f))!.map(row => [row.bin_id, row.qty])).toEqual([[warehouse, -1], [f.location.binId, 1]]);
});

it("a swap at Empty removes a keg tapped before its stock was recorded, not its replacement's", async () => {
  const f = await fixture(), early = await open(f); assert(early !== null);
  await stock(f, 1);
  const swapped = await f.ctx.db.rpc("swap_keg", swap(f, early.id));
  expect(swapped.error).toBeNull(); assert(swapped.data !== null);
  expect(swapped.data.outgoing.movement_id).not.toBeNull();
  expect(swapped.data.incoming.not_in_inventory).toBe(true);
});

it("kicking a keg that was never in stock leaves the keg on another tap", async () => {
  const f = await fixture(); await stock(f, 1);
  const inStock = await open(f), notInStock = await open(f); assert(inStock !== null); assert(notInStock !== null);
  expect(await kick(f, notInStock.id)).toMatchObject({ movement_id: null });
  expect((await kick(f, inStock.id)).movement_id).not.toBeNull();
});

it("a location stays a taproom while a keg is on tap there", async () => {
  const f = await fixture(), staff = await makeStaffCtx(f.brewery.id, "admin"), keg = await open(f); assert(keg !== null);
  const stopBeingTaproom = () => runCommand("update_location", { locationId: f.location.id, name: "Warehouse", uses: ["warehouse"] }, staff);
  await expect(stopBeingTaproom()).rejects.toThrow(/off tap/);
  await kick(f, keg.id);
  await expect(stopBeingTaproom()).resolves.toMatchObject({ uses: ["warehouse"] });
});

it("a location that lost Taproom with a keg still on tap says how to save it", async () => {
  const f = await fixture(), staff = await makeStaffCtx(f.brewery.id, "admin"), keg = await open(f); assert(keg !== null);
  const save = (uses: string[]) => runCommand("update_location", { locationId: f.location.id, name: "Renamed", uses }, staff);
  sql(`update public.locations set uses = '{warehouse}' where id = '${f.location.id}'`); // as MGR once allowed
  await expect(save(["warehouse"])).rejects.toThrow("select Taproom until every keg is off tap");
  await save(["warehouse", "taproom"]);
  await kick(f, keg.id);
  await expect(save(["warehouse"])).resolves.toMatchObject({ name: "Renamed", uses: ["warehouse"] });
});

it("a location stays a taproom while a keg is just being tapped there", async () => {
  const f = await fixture(), staff = await makeStaffCtx(f.brewery.id, "admin"), bartender = await staffSession(f.ctx.userId);
  try {
    await bartender.query("select public.tap_keg($1,$2,$3,null,null,null,1,$4)", [f.brewery.id, f.location.id, f.cat.skuId, crypto.randomUUID()]);
    const stopBeingTaproom = staff.db.rpc("update_location", { p_brewery: f.brewery.id, p_id: f.location.id, p_name: "Warehouse", p_uses: ["warehouse"], p_request_id: crypto.randomUUID() }).then(result => result);
    await expect.poll(() => sql("select 1 from pg_locks where locktype='transactionid' and not granted").length, { timeout: 5000 }).toBeGreaterThan(0);
    await bartender.query("commit");
    expect((await stopBeingTaproom).error?.message).toMatch(/off tap/);
  } finally { await closePgSessions(); }
});
