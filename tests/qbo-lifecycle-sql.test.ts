import { unwrap } from "@/lib/commands/registry";
import { rawDatabase } from "./raw-database";
// Real isolated-Postgres proof for QBO state, realm replacement and credential races.
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { admin, asUser, makeBrewery, makeCustomerUser, makeStaffCtx, priceSku, seedCatalog, seedCustomer, seedLocation, sql } from "./helpers";
import { beginQboOAuth, completeQboOAuth, QBO_ACCOUNTING_SCOPE, QBO_TAX_SCOPE, QboOAuthClient, refreshQboCredentials } from "@/lib/qbo";
import { quotePortalOrder } from "@/lib/commands/portal";
import {
  claimQboOAuth,
  completeQboOAuthStore,
  disconnectQbo,
  failQboOAuth,
  holdQboOAuthTokens,
  qboRealmInUse,
  qboOAuthExchangeState,
  getQboHealth,
  readVersionedIntegrationTokens,
} from "@/lib/supabase/integration-tokens";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

describe("QuickBooks durable lifecycle", () => {
  it("protects provider-verified Beer Sales saves with service grants, current Admin membership, company identity and request replay", async () => {
    const brewery = await makeBrewery();
    const owner = await makeStaffCtx(brewery.id, "admin");
    const sales = await makeStaffCtx(brewery.id, "sales");
    const foreign = await makeStaffCtx((await makeBrewery()).id, "admin");
    const connection = (await admin.from("qbo_connections").insert({
      brewery_id: brewery.id, realm_id: `beer-${crypto.randomUUID()}`, state: "connected",
    }).select("id").single().throwOnError()).data.id;
    const request = crypto.randomUUID();
    const args = { p_brewery: brewery.id, p_connection: connection, p_actor: owner.userId,
      p_qbo_item_id: "beer", p_request_id: request, p_verified: true };
    for (const actor of [sales, foreign]) {
      expect((await admin.rpc("set_qbo_beer_sales_mapping", { ...args, p_actor: actor.userId })).error?.code).toBe("42501");
    }
    expect((await owner.db.rpc("set_qbo_beer_sales_mapping", args)).error?.code).toBe("42501");
    expect(await admin.rpc("set_qbo_beer_sales_mapping", { ...args, p_verified: false })).toMatchObject({ data: null, error: null });
    expect(await getQboHealth(owner)).toMatchObject({ beerSalesItemId: null });
    expect((await rawDatabase(admin).rpc("set_qbo_beer_sales_mapping", { ...args, p_actor: null })).error?.code).toBe("42501");
    expect((await admin.rpc("set_qbo_beer_sales_mapping", { ...args, p_qbo_item_id: " " })).error?.code).toBe("22023");
    expect((await admin.rpc("set_qbo_beer_sales_mapping", { ...args, p_connection: crypto.randomUUID() })).error?.code).toBe("MG409");
    const saved = await admin.rpc("set_qbo_beer_sales_mapping", args);
    expect(saved).toMatchObject({ error: null, data: { connectionId: connection, qboItemId: "beer" } });
    expect(await admin.rpc("set_qbo_beer_sales_mapping", args)).toMatchObject(saved);
    expect((await admin.rpc("set_qbo_beer_sales_mapping", { ...args, p_qbo_item_id: "other" })).error?.code).toBe("MG409");
    expect((await admin.rpc("set_qbo_beer_sales_mapping", { ...args, p_request_id: crypto.randomUUID(), p_qbo_item_id: "next" })).error).toBeNull();
    expect(await admin.rpc("set_qbo_beer_sales_mapping", { ...args, p_verified: false })).toMatchObject(saved);
    expect(await getQboHealth(owner)).toMatchObject({ beerSalesItemId: "next" });
    expect((await admin.from("brewery_users").update({ roles: ["sales"] }).eq("brewery_id", brewery.id).eq("user_id", owner.userId)).error).toBeNull();
    expect((await admin.rpc("set_qbo_beer_sales_mapping", args)).error?.code).toBe("42501");
    expect((await admin.from("brewery_users").update({ roles: ["admin"] }).eq("brewery_id", brewery.id).eq("user_id", owner.userId)).error).toBeNull();
    expect((await admin.from("qbo_connections").update({ id: crypto.randomUUID(), realm_id: `replacement-${crypto.randomUUID()}`, qbo_beer_sales_item_id: null }).eq("id", connection)).error).toBeNull();
    expect((await admin.rpc("set_qbo_beer_sales_mapping", args)).error?.code).toBe("MG409");
    expect(await getQboHealth(owner)).toMatchObject({ beerSalesItemId: null });
  });

  it("lets warehouse plus sales push and finalize, but rechecks sales membership before credential and finish writes", async () => {
    const brewery = await makeBrewery();
    const operator = await makeStaffCtx(brewery.id, ["warehouse", "sales"]);
    const warehouse = await makeStaffCtx(brewery.id, "warehouse");
    const foreign = await makeBrewery();
    const outsider = await makeStaffCtx(foreign.id, ["admin", "sales"]);
    const customer = await seedCustomer(brewery.id);
    const catalog = await seedCatalog(brewery.id);
    const realm = `multi-role-${crypto.randomUUID()}`;
    const connection = await admin.from("qbo_connections").insert({
      brewery_id: brewery.id, realm_id: realm, state: "connected", credential_version: 1, qbo_beer_sales_item_id: "item-multi",
    }).select("id").single();
    expect(connection.error).toBeNull();
    expect((await admin.from("customers").update({ qbo_customer_id: "customer-multi", qbo_realm_id: realm })
      .eq("id", customer.customerId)).error).toBeNull();
    const invoice = await admin.from("invoices").insert({
      brewery_id: brewery.id, customer_id: customer.customerId, issued_on: "2026-10-16",
    }).select("id").single();
    expect(invoice.error).toBeNull();
    expect((await admin.from("invoice_lines").insert({
      brewery_id: brewery.id, invoice_id: invoice.data!.id, kind: "sku", sku_id: catalog.skuId,
      qty: 1, unit_price_cents: 1000, description: "Multi-role case",
    })).error).toBeNull();
    sql(`insert into private.integration_tokens(brewery_id,provider,connection_id,access_token,refresh_token,credential_version)
      values('${brewery.id}','qbo','${connection.data!.id}','multi-access','multi-refresh',1)`);
    const start = (ctx: typeof operator) => ctx.db.rpc("start_qbo_push", {
      p_brewery: brewery.id, p_invoice: invoice.data!.id, p_new_attempt_reason: null, p_request_id: crypto.randomUUID(),
    });
    for (const denied of [warehouse, outsider]) expect((await start(denied)).error?.code).toBe("42501");
    expect(sql(`select count(*) from public.qbo_pushes where invoice_id='${invoice.data!.id}'`)).toEqual(["0"]);
    const started = await start(operator);
    expect(started.error).toBeNull();
    const push = started.data as { pushId: string; finishRequestId: string; requestBody: string };
    expect(JSON.parse(push.requestBody)).toMatchObject({ CustomerRef: { value: "customer-multi" } });
    const finish = (actor: string) => admin.rpc("finish_qbo_push", {
      p_brewery: brewery.id, p_push: push.pushId, p_actor: actor, p_status: "pushed",
      p_qbo_entity_id: "multi-remote", p_error: null,
      p_response: { Id: "multi-remote", SyncToken: "0", TotalAmt: 10, Balance: 10 },
      p_request_id: push.finishRequestId,
    });
    const refresh = (actor: string) => admin.rpc("cas_integration_tokens", {
      p_brewery: brewery.id, p_provider: "qbo", p_connection: connection.data!.id, p_actor: actor,
      p_expected_version: 1, p_access_token: "updated-access", p_refresh_token: "updated-refresh",
      p_received_at: new Date().toISOString(), p_access_seconds: 3600, p_refresh_seconds: null, p_hard_seconds: null,
    });
    expect((await admin.from("brewery_users").update({ roles: ["warehouse"] })
      .eq("brewery_id", brewery.id).eq("user_id", operator.userId)).error).toBeNull();
    for (const denied of [operator, warehouse, outsider]) {
      expect((await finish(denied.userId)).error?.code).toBe("42501");
      expect(await refresh(denied.userId)).toMatchObject({ data: false, error: null });
      expect((await admin.rpc("read_integration_tokens", {
        p_brewery: brewery.id, p_provider: "qbo", p_connection: connection.data!.id, p_actor: denied.userId,
      })).data).toEqual([]);
    }
    expect(sql(`select status from public.qbo_pushes where id='${push.pushId}'`)).toEqual(["pending"]);
    expect((await admin.from("brewery_users").update({ roles: ["warehouse", "sales"] })
      .eq("brewery_id", brewery.id).eq("user_id", operator.userId)).error).toBeNull();
    expect(await refresh(operator.userId)).toMatchObject({ data: true, error: null });
    expect(await finish(operator.userId)).toMatchObject({ error: null, data: { status: "pushed", remoteId: "multi-remote" } });
    expect((await admin.from("invoices").select("qbo_invoice_id,qbo_sync_status").eq("id", invoice.data!.id).single()).data)
      .toEqual({ qbo_invoice_id: "multi-remote", qbo_sync_status: "pushed" });
  });

  it("requires admin membership for OAuth even when a non-admin has several integration roles", async () => {
    const brewery = await makeBrewery();
    const operator = await makeStaffCtx(brewery.id, ["sales", "warehouse"]);
    const foreign = await makeBrewery();
    const outsider = await makeStaffCtx(foreign.id, "admin");
    const owner = await makeStaffCtx(brewery.id, ["sales", "admin"]);
    const begin = (ctx: typeof operator) => ctx.db.rpc("begin_qbo_oauth", {
      p_brewery: brewery.id, p_redirect_uri: "https://mgr.test/qbo", p_state_hash: hash(crypto.randomUUID()),
      p_provider_intent: "connect", p_request_id: crypto.randomUUID(),
    });
    for (const denied of [operator, outsider]) expect((await begin(denied)).error?.code).toBe("42501");
    expect(sql(`select count(*) from private.qbo_oauth_intents where brewery_id='${brewery.id}'`)).toEqual(["0"]);
    expect((await begin(owner)).error).toBeNull();
    expect(sql(`select actor_id from private.qbo_oauth_intents where brewery_id='${brewery.id}'`)).toEqual([owner.userId]);
  });

  it.each([400, 500])("records only definitive invalid_grant refresh rejection (%s)", async (status) => {
    const brewery = await makeBrewery();
    const ctx = await makeStaffCtx(brewery.id, "admin");
    const connection = await admin.from("qbo_connections").insert({
      brewery_id: brewery.id, realm_id: `invalid-grant-${crypto.randomUUID()}`, state: "connected", credential_version: 1,
    }).select("id").single();
    expect(connection.error).toBeNull();
    sql(`insert into private.integration_tokens(brewery_id,provider,connection_id,access_token,refresh_token,credential_version)
      values('${brewery.id}','qbo','${connection.data!.id}','access-secret','refresh-secret',1)`);
    const transport = vi.fn<typeof globalThis.fetch>(async () => Response.json({
      error: "invalid_grant", error_description: "secret provider detail",
    }, { status }));
    const client = new QboOAuthClient({ clientId: "client", clientSecret: "secret",
      redirectUri: "https://mgr.test/qbo", apiBaseUrl: "https://sandbox-quickbooks.api.intuit.com" }, transport);
    await expect(refreshQboCredentials(ctx, client)).rejects.toThrow("QuickBooks is unavailable");
    const health = await getQboHealth(ctx);
    expect(health).toMatchObject({ state: status === 400 ? "recovery_required" : "connected",
      lastError: status === 400 ? "QuickBooks authorization expired or was revoked" : null });
    expect(sql(`select refresh_token from private.integration_tokens where connection_id='${connection.data!.id}'`))
      .toEqual(["refresh-secret"]);
  });

  it("carries exact intent scopes through an omitted token scope into the tax credential path", async () => {
    const brewery = await makeBrewery();
    const ctx = await makeStaffCtx(brewery.id, "admin");
    const source = await seedLocation(brewery.id, { name: "OAuth scope warehouse" });
    const catalog = await seedCatalog(brewery.id, { product: "OAuth scope beer", sku: "OAuth scope case", packageType: "can", bblPerUnit: 0.0645 });
    const customer = await seedCustomer(brewery.id);
    await priceSku(brewery.id, { saleChannelId: customer.saleChannelId, brandId: catalog.brandId, formatId: catalog.formatId, cents: 3600 });
    const realm = `realm-${crypto.randomUUID()}`;
    expect((await admin.from("breweries").update({ portal_fulfillment_location_id: source.id }).eq("id", brewery.id)).error).toBeNull();
    expect((await admin.from("locations").update({ address: "10 Brewery Rd, Town, PA 19000" }).eq("id", source.id)).error).toBeNull();
    expect((await admin.from("customers").update({ qbo_customer_id: "customer-item", qbo_realm_id: realm }).eq("id", customer.customerId)).error).toBeNull();
    const config = {
      clientId: "client-id", clientSecret: "client-secret",
      redirectUri: "https://mgr.test/api/integrations/qbo/oauth",
      apiBaseUrl: "https://sandbox-quickbooks.api.intuit.com",
      taxApiBaseUrl: "https://qb-sandbox.api.intuit.com/graphql",
    };
    const requestedScopes = [QBO_ACCOUNTING_SCOPE, QBO_TAX_SCOPE];
    const oauthFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        access_token: "access-secret", refresh_token: "refresh-secret", expires_in: 3600,
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ CompanyInfo: { Id: "1" } }), { status: 200 }));
    const oauthClient = new QboOAuthClient(config, oauthFetch);
    const started = await beginQboOAuth(ctx, oauthClient, "connect", crypto.randomUUID());
    const authorize = new URL(started.authorizeUrl);
    expect(authorize.searchParams.get("scope")).toBe(requestedScopes.join(" "));
    expect(sql(`select array_to_json(requested_scopes)::text from private.qbo_oauth_intents where state_hash='${hash(authorize.searchParams.get("state")!)}'`))
      .toEqual([JSON.stringify(requestedScopes)]);
    await completeQboOAuth({
      request: new Request(`${config.redirectUri}?code=one-time-code&state=${authorize.searchParams.get("state")}&realmId=${realm}`),
      actorId: ctx.userId, selectedBreweryId: brewery.id, redirectUri: config.redirectUri,
      client: oauthClient, store: { claim: claimQboOAuth, hold: holdQboOAuthTokens, complete: completeQboOAuthStore, fail: failQboOAuth, realmInUse: qboRealmInUse },
    });
    expect((await admin.from("qbo_connections").select("granted_scopes").eq("brewery_id", brewery.id).single()).data?.granted_scopes)
      .toEqual(requestedScopes);
    expect((await admin.from("qbo_connections").update({ qbo_beer_sales_item_id: "beer-item" }).eq("brewery_id", brewery.id)).error).toBeNull();

    const buyer = await makeCustomerUser(customer.customerId);
    const portalCtx = { db: await asUser(buyer.email), userId: buyer.id, breweryId: brewery.id,
      customerId: customer.customerId, roles: ["customer" as const] };
    const taxFetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(JSON.stringify({
      data: { indirectTaxCalculateSaleTransactionTax: { taxCalculation: {
        taxTotals: { totalTaxAmountExcludingShipping: { value: "1.00", currency: "USD" } },
        shipping: { taxAmount: { value: "0.00", currency: "USD" } },
      } } },
    }), { status: 200 }));
    await expect(quotePortalOrder(portalCtx, {
      shipToId: customer.shipToId, lines: [{ skuId: catalog.skuId, qty: 1 }],
    }, crypto.randomUUID(), new QboOAuthClient(config, taxFetch))).resolves.toMatchObject({ taxStatus: "calculated", taxCents: 100 });
    expect(taxFetch).toHaveBeenCalledTimes(1);

    const narrowFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        access_token: "narrow-access", refresh_token: "narrow-refresh", expires_in: 3600,
        scope: QBO_ACCOUNTING_SCOPE,
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ CompanyInfo: { Id: "1" } }), { status: 200 }));
    const narrowClient = new QboOAuthClient(config, narrowFetch);
    const narrow = new URL((await beginQboOAuth(ctx, narrowClient, "reconnect", crypto.randomUUID())).authorizeUrl);
    await completeQboOAuth({
      request: new Request(`${config.redirectUri}?code=narrow-code&state=${narrow.searchParams.get("state")}&realmId=${realm}`),
      actorId: ctx.userId, selectedBreweryId: brewery.id, redirectUri: config.redirectUri,
      client: narrowClient, store: { claim: claimQboOAuth, hold: holdQboOAuthTokens, complete: completeQboOAuthStore, fail: failQboOAuth, realmInUse: qboRealmInUse },
    });
    expect((await admin.from("qbo_connections").select("granted_scopes").eq("brewery_id", brewery.id).single()).data?.granted_scopes)
      .toEqual([QBO_ACCOUNTING_SCOPE]);
  });

  it("rejects wrong-actor, expired, and replayed callbacks before the mocked token fetch", async () => {
    const brewery = await makeBrewery();
    const ctx = await makeStaffCtx(brewery.id, "admin");
    const otherAdmin = await makeStaffCtx(brewery.id, "admin");
    const redirectUri = "https://mgr.test/api/integrations/qbo/oauth";
    const realmId = `realm-${crypto.randomUUID()}`;
    const config = {
      clientId: "client-id", clientSecret: "client-secret", redirectUri,
      apiBaseUrl: "https://sandbox-quickbooks.api.intuit.com",
    };
    const tokenResponse = (accessToken = "access-secret") => new Response(JSON.stringify({
      access_token: accessToken, refresh_token: "refresh-secret", expires_in: 3600,
      x_refresh_token_expires_in: 8640000,
    }), { status: 200, headers: { "content-type": "application/json" } });
    const companyResponse = () => new Response(JSON.stringify({ CompanyInfo: { Id: "1" } }), {
      status: 200, headers: { "content-type": "application/json" },
    });
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (url) =>
      String(url).includes("/tokens/bearer") ? tokenResponse() : companyResponse());
    const store = { claim: claimQboOAuth, hold: holdQboOAuthTokens, complete: completeQboOAuthStore, fail: failQboOAuth, realmInUse: qboRealmInUse };
    const begin = (state: string) => ctx.db.rpc("begin_qbo_oauth", {
      p_brewery: brewery.id, p_redirect_uri: redirectUri, p_state_hash: hash(state),
      p_provider_intent: "connect", p_request_id: crypto.randomUUID(),
    });
    const callback = (state: string, actorId = ctx.userId) => completeQboOAuth({
      request: new Request(`${redirectUri}?code=one-time-code&state=${state}&realmId=${realmId}`),
      actorId, selectedBreweryId: brewery.id, redirectUri,
      client: new QboOAuthClient(config, fetch), store,
    });

    const wrongActorState = `wrong-${crypto.randomUUID()}`;
    expect((await begin(wrongActorState)).error).toBeNull();
    await expect(callback(wrongActorState, otherAdmin.userId)).rejects.toThrow("oauth state invalid");

    const expiredState = `expired-${crypto.randomUUID()}`;
    expect((await begin(expiredState)).error).toBeNull();
    sql(`update private.qbo_oauth_intents set expires_at=now()-interval '1 second' where state_hash='${hash(expiredState)}'`);
    await expect(callback(expiredState)).rejects.toThrow("oauth state invalid");
    expect(fetch).not.toHaveBeenCalled();

    const demotedState = `demoted-${crypto.randomUUID()}`;
    expect((await begin(demotedState)).error).toBeNull();
    expect((await admin.from("brewery_users").update({ roles: ["brewer"] })
      .eq("brewery_id", brewery.id).eq("user_id", ctx.userId)).error).toBeNull();
    await expect(callback(demotedState)).rejects.toThrow("oauth state invalid");
    expect(fetch).not.toHaveBeenCalled();
    expect((await admin.from("brewery_users").update({ roles: ["admin"] })
      .eq("brewery_id", brewery.id).eq("user_id", ctx.userId)).error).toBeNull();

    const knownRealm = `known-${crypto.randomUUID()}`;
    const tamperedState = `tampered-${crypto.randomUUID()}`;
    expect((await begin(tamperedState)).error).toBeNull();
    const tamperedFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(tokenResponse("attacker-access-secret"))
      .mockResolvedValueOnce(new Response(JSON.stringify({ Fault: { Detail: "attacker-access-secret" } }), { status: 403 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    await expect(completeQboOAuth({
      request: new Request(`${redirectUri}?code=tampered-code&state=${tamperedState}&realmId=${knownRealm}`),
      actorId: ctx.userId, selectedBreweryId: brewery.id, redirectUri,
      client: new QboOAuthClient(config, tamperedFetch), store,
    })).rejects.toThrow("QuickBooks is unavailable");
    // #426: verification failed before anything was stored, so the issued
    // tokens are unstored and live at Intuit; the third call revokes them.
    expect(tamperedFetch).toHaveBeenCalledTimes(3);
    expect(String(tamperedFetch.mock.calls[2][0])).toBe("https://developer.api.intuit.com/v2/oauth2/tokens/revoke");
    expect(tamperedFetch.mock.calls[2][1]?.body).toBe(JSON.stringify({ token: "refresh-secret" }));
    expect(sql(`select count(*) from public.qbo_connections where brewery_id='${brewery.id}' or realm_id='${knownRealm}'`)).toEqual(["0"]);
    await expect(qboRealmInUse(knownRealm)).resolves.toBe(false);
    expect(sql(`select exchange_state from private.qbo_oauth_intents where state_hash='${hash(tamperedState)}'`)).toEqual(["recovery_required"]);
    expect(JSON.stringify(sql(`select detail from private.qbo_connection_events where brewery_id='${brewery.id}'`))).not.toMatch(/attacker-access-secret|refresh-secret/);

    const legitimateBrewery = await makeBrewery();
    const legitimateAdmin = await makeStaffCtx(legitimateBrewery.id, "admin");
    const legitimateState = `legitimate-${crypto.randomUUID()}`;
    expect((await legitimateAdmin.db.rpc("begin_qbo_oauth", {
      p_brewery: legitimateBrewery.id, p_redirect_uri: redirectUri, p_state_hash: hash(legitimateState),
      p_provider_intent: "connect", p_request_id: crypto.randomUUID(),
    })).error).toBeNull();
    const legitimateFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(tokenResponse("legitimate-access-secret"))
      .mockResolvedValueOnce(companyResponse());
    await expect(completeQboOAuth({
      request: new Request(`${redirectUri}?code=legitimate-code&state=${legitimateState}&realmId=${knownRealm}`),
      actorId: legitimateAdmin.userId, selectedBreweryId: legitimateBrewery.id, redirectUri,
      client: new QboOAuthClient(config, legitimateFetch), store,
    })).resolves.toEqual(expect.any(String));
    expect(sql(`select brewery_id from public.qbo_connections where realm_id='${knownRealm}'`)).toEqual([legitimateBrewery.id]);
    // Now a failed callback for knownRealm must not revoke: that would cut this connection.
    await expect(qboRealmInUse(knownRealm)).resolves.toBe(true);

    const validState = `valid-${crypto.randomUUID()}`;
    const supersededState = `superseded-${crypto.randomUUID()}`;
    expect((await begin(supersededState)).error).toBeNull();
    expect((await begin(validState)).error).toBeNull();
    await expect(callback(supersededState)).rejects.toThrow("oauth state invalid");
    expect(fetch).not.toHaveBeenCalled();
    await expect(qboOAuthExchangeState(hash(validState), ctx.userId, brewery.id)).resolves.toBe("pending");
    await expect(callback(validState)).resolves.toEqual(expect.any(String));
    await expect(callback(validState)).rejects.toThrow("oauth state invalid");
    expect(fetch).toHaveBeenCalledTimes(2);
    // A replayed callback can read how the first one ended, but only for the
    // Admin and brewery that began it; a superseded state reads
    // 'recovery_required', so the route still reports error=oauth.
    await expect(qboOAuthExchangeState(hash(validState), ctx.userId, brewery.id)).resolves.toBe("completed");
    await expect(qboOAuthExchangeState(hash(validState), otherAdmin.userId, brewery.id)).resolves.toBeNull();
    await expect(qboOAuthExchangeState(hash(validState), ctx.userId, legitimateBrewery.id)).resolves.toBeNull();
    await expect(qboOAuthExchangeState(hash(supersededState), ctx.userId, brewery.id)).resolves.toBe("recovery_required");
    await expect(qboOAuthExchangeState(hash(`unknown-${crypto.randomUUID()}`), ctx.userId, brewery.id)).resolves.toBeNull();

    const lostState = `lost-${crypto.randomUUID()}`;
    expect((await begin(lostState)).error).toBeNull();
    const lostFetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new TypeError("socket closed"));
    await expect(completeQboOAuth({
      request: new Request(`${redirectUri}?code=lost-code&state=${lostState}&realmId=${realmId}`),
      actorId: ctx.userId, selectedBreweryId: brewery.id, redirectUri,
      client: new QboOAuthClient(config, lostFetch), store,
    })).rejects.toThrow("QuickBooks is unavailable");
    expect(lostFetch).toHaveBeenCalledTimes(1);
    expect(sql(`select exchange_state from private.qbo_oauth_intents where state_hash='${hash(lostState)}'`))
      .toEqual(["recovery_required"]);
    expect(sql(`select count(*) from private.qbo_connection_events where brewery_id='${brewery.id}' and kind='oauth_recovery_required'`))
      .toEqual(["2"]);

    const delayedState = `delayed-${crypto.randomUUID()}`;
    expect((await begin(delayedState)).error).toBeNull();
    let releaseExchange!: (response: Response) => void;
    const delayedFetch = vi.fn<typeof globalThis.fetch>().mockImplementation((url) =>
      String(url).includes("/tokens/bearer")
        ? new Promise((resolve) => { releaseExchange = resolve; })
        : Promise.resolve(companyResponse()));
    const delayedCallback = completeQboOAuth({
      request: new Request(`${redirectUri}?code=delayed-code&state=${delayedState}&realmId=${realmId}`),
      actorId: ctx.userId, selectedBreweryId: brewery.id, redirectUri,
      client: new QboOAuthClient(config, delayedFetch), store,
    });
    await vi.waitFor(() => expect(delayedFetch).toHaveBeenCalledTimes(1));
    // #1034: a duplicate callback arriving now finds the first still exchanging.
    await expect(qboOAuthExchangeState(hash(delayedState), ctx.userId, brewery.id)).resolves.toBe("exchanging");
    await expect(qboOAuthExchangeState(hash(delayedState), otherAdmin.userId, brewery.id)).resolves.toBeNull();
    const connection = await admin.from("qbo_connections").select("id").eq("brewery_id", brewery.id).single();
    expect(connection.error).toBeNull();
    await expect(disconnectQbo(ctx, connection.data!.id, vi.fn().mockResolvedValue(undefined), crypto.randomUUID()))
      .resolves.toMatchObject({ disconnected: true });
    releaseExchange(new Response(JSON.stringify({
      access_token: "late-access", refresh_token: "late-refresh", expires_in: 3600,
      x_refresh_token_expires_in: 8640000,
    }), { status: 200, headers: { "content-type": "application/json" } }));
    await expect(delayedCallback).rejects.toThrow("QuickBooks is unavailable");
    expect(sql(`select count(*) from private.integration_tokens where brewery_id='${brewery.id}'`)).toEqual(["0"]);
    expect((await admin.from("qbo_connections").select("state").eq("brewery_id", brewery.id).single()).data?.state).toBe("disconnected");
  });

  it("consumes state once, replaces only changed-realm identity, and rejects stale refresh or a demoted actor", async () => {
    const brewery = await makeBrewery();
    const ctx = await makeStaffCtx(brewery.id, "admin");
    const customer = await seedCustomer(brewery.id);
    const catalog = await seedCatalog(brewery.id);
    const redirect = "https://mgr.test/api/integrations/qbo/oauth";

    const connect = async (state: string, realm: string) => {
      const requestId = crypto.randomUUID();
      const receivedAt = "2026-09-09T18:00:00.000Z";
      expect((await ctx.db.rpc("begin_qbo_oauth", {
        p_brewery: brewery.id, p_redirect_uri: redirect, p_state_hash: hash(state),
        p_provider_intent: "reconnect", p_request_id: requestId,
      })).error).toBeNull();
      const claim = await admin.rpc("claim_qbo_oauth", {
        p_state_hash: hash(state), p_actor: ctx.userId, p_brewery: brewery.id, p_redirect_uri: redirect,
      });
      expect(claim.error).toBeNull();
      expect(claim.data).toHaveLength(1);
      expect((await admin.rpc("claim_qbo_oauth", {
        p_state_hash: hash(state), p_actor: ctx.userId, p_brewery: brewery.id, p_redirect_uri: redirect,
      })).data).toHaveLength(0);
      const result = await admin.rpc("complete_qbo_oauth", {
        p_intent: claim.data![0].intent_id, p_actor: ctx.userId, p_realm_id: realm, p_realm_label: realm,
        p_access_token: `access-${realm}`, p_refresh_token: `refresh-${realm}`,
        p_received_at: receivedAt,
        p_access_seconds: 3600, p_refresh_seconds: 86400, p_hard_seconds: null,
      });
      expect(result.error).toBeNull();
      const expiry = await admin.from("qbo_connections").select("access_expires_at,refresh_expires_at,refresh_hard_expires_at")
        .eq("brewery_id", brewery.id).single();
      expect(expiry.error).toBeNull();
      expect(new Date(expiry.data!.access_expires_at!).toISOString()).toBe("2026-09-09T19:00:00.000Z");
      expect(new Date(expiry.data!.refresh_expires_at!).toISOString()).toBe("2026-09-10T18:00:00.000Z");
      expect(expiry.data!.refresh_hard_expires_at).toBeNull();
      return result.data as string;
    };

    const run = crypto.randomUUID();
    const oldConnection = await connect(`state-one-${run}`, `realm-one-${run}`);
    const health = await getQboHealth(ctx);
    expect(health).toMatchObject({ connected: true, connectionId: oldConnection, beerSalesItemId: null });
    expect((await admin.from("qbo_connections").update({ qbo_beer_sales_item_id: "beer-old" }).eq("id", oldConnection)).error).toBeNull();
    expect(await connect(`state-same-${run}`, `realm-one-${run}`)).toBe(oldConnection);
    expect(await getQboHealth(ctx)).toMatchObject({ beerSalesItemId: "beer-old" });
    expect(JSON.stringify(health)).not.toMatch(/access-|refresh-|token/i);
    expect((await admin.from("customers").update({ qbo_customer_id: "customer-old" }).eq("id", customer.customerId)).error).toBeNull();
    expect((await admin.from("skus").update({ qbo_item_id: "item-old" }).eq("id", catalog.skuId)).error).toBeNull();
    expect((await admin.from("invoices").insert({ brewery_id: brewery.id, customer_id: customer.customerId, qbo_invoice_id: "invoice-old" })).error).toBeNull();
    const old = await readVersionedIntegrationTokens(ctx, "qbo");

    const retainedQuote = crypto.randomUUID();
    const quoteRequest = crypto.randomUUID();
    sql(`insert into private.command_requests(actor_id,brewery_id,request_id,command_name,payload_hash,result)
      values('${ctx.userId}','${brewery.id}','${quoteRequest}','portal_quote_order',digest('{}','sha256'),'{}')`);
    sql(`insert into private.portal_order_quotes(id,actor_id,brewery_id,customer_id,request_id,snapshot,result,connection_id,expires_at)
      values('${retainedQuote}','${ctx.userId}','${brewery.id}','${customer.customerId}','${quoteRequest}','{}','{}','${oldConnection}',now()-interval '1 day')`);

    const newConnection = await connect(`state-two-${run}`, `realm-two-${run}`);
    expect(newConnection).not.toBe(oldConnection);
    expect(sql(`select connection_id::text from private.portal_order_quotes where id='${retainedQuote}'`)).toEqual([oldConnection]);
    expect(sql(`select count(*) from public.qbo_connections where id='${oldConnection}'`)).toEqual(["0"]);
    expect((await admin.from("customers").select("qbo_customer_id").eq("id", customer.customerId).single()).data?.qbo_customer_id).toBeNull();
    expect(await getQboHealth(ctx)).toMatchObject({ connectionId: newConnection, beerSalesItemId: null });
    // Retired SKU columns are inert until separately approved data removal.
    expect((await admin.from("skus").select("qbo_item_id").eq("id", catalog.skuId).single()).data?.qbo_item_id).toBe("item-old");
    expect((await admin.from("invoices").select("qbo_invoice_id").eq("brewery_id", brewery.id).single()).data?.qbo_invoice_id).toBeNull();

    const competingBrewery = await makeBrewery();
    const competingRealm = await admin.from("qbo_connections").insert({
      brewery_id: competingBrewery.id, realm_id: `realm-two-${run}`,
    });
    expect(competingRealm.error?.code).toBe("23505");

    const stale = await admin.rpc("cas_integration_tokens", {
      p_brewery: brewery.id, p_provider: "qbo", p_connection: old.connectionId, p_actor: ctx.userId,
      p_expected_version: old.credentialVersion, p_access_token: "stale-access", p_refresh_token: "stale-refresh",
      p_received_at: new Date().toISOString(),
      p_access_seconds: 3600, p_refresh_seconds: 86400, p_hard_seconds: null,
    });
    expect(stale).toMatchObject({ data: false, error: null });
    expect((await readVersionedIntegrationTokens(ctx, "qbo")).refreshToken).toBe(`refresh-realm-two-${run}`);

    expect((await admin.from("qbo_connections").update({ qbo_beer_sales_item_id: "beer-current" }).eq("id", newConnection)).error).toBeNull();
    expect((await admin.from("customers").update({ qbo_customer_id: "customer-current" }).eq("id", customer.customerId)).error).toBeNull();
    expect((await admin.from("skus").update({ qbo_item_id: "item-current" }).eq("id", catalog.skuId)).error).toBeNull();
    expect((await admin.from("invoices").update({
      qbo_invoice_id: "invoice-current", qbo_sync_status: "pushed",
      qbo_tax_cents: 100, qbo_total_cents: 1100, qbo_balance_cents: 600,
    }).eq("brewery_id", brewery.id)).error).toBeNull();

    const beforeDisconnect = await readVersionedIntegrationTokens(ctx, "qbo");
    const revoke = vi.fn().mockRejectedValue(new Error("provider unavailable"));
    const disconnectRequestId = crypto.randomUUID();
    await expect(disconnectQbo(ctx, newConnection, revoke, disconnectRequestId)).resolves.toEqual({
      disconnected: true, remoteRevocationState: "unresolved",
    });
    expect(revoke).toHaveBeenCalledWith(beforeDisconnect.refreshToken);
    // The first server execution committed but its HTTP response may be lost;
    // the exact retry reads the safe recorded result and never revokes twice.
    const replayRevoke = vi.fn();
    await expect(disconnectQbo(ctx, newConnection, replayRevoke, disconnectRequestId)).resolves.toEqual({
      disconnected: true, remoteRevocationState: "unresolved",
    });
    expect(replayRevoke).not.toHaveBeenCalled();
    expect(sql(`select result->>'remoteRevocationState' from private.command_requests where actor_id='${ctx.userId}' and request_id='${disconnectRequestId}'`))
      .toEqual(["unresolved"]);
    expect(sql(`select kind || ':' || count(*) from private.qbo_connection_events where connection_id='${newConnection}' and kind in ('disconnected','remote_revocation_unresolved') group by kind order by kind`))
      .toEqual(["disconnected:1", "remote_revocation_unresolved:1"]);
    expect(sql(`select count(*) from private.integration_tokens where brewery_id='${brewery.id}'`)).toEqual(["0"]);
    expect((await admin.from("qbo_connections").select("state,remote_revocation_state,last_error").eq("brewery_id", brewery.id).single()).data)
      .toMatchObject({ state: "disconnected", remote_revocation_state: "unresolved", last_error: "Remote revocation could not be confirmed" });
    const releasedRealm = await admin.from("qbo_connections").insert({
      brewery_id: competingBrewery.id, realm_id: `realm-two-${run}`,
    });
    expect(releasedRealm.error).toBeNull();
    expect((await admin.from("qbo_connections").select("realm_id,state").eq("brewery_id", brewery.id).single()).data)
      .toEqual({ realm_id: `realm-two-${run}`, state: "disconnected" });
    expect((await admin.from("qbo_connections").update({ state: "disconnected" }).eq("brewery_id", competingBrewery.id)).error).toBeNull();
    const newestConnection = await connect(`state-three-${run}`, `realm-two-${run}`);
    expect(newestConnection).toBe(newConnection);
    expect(await getQboHealth(ctx)).toMatchObject({ beerSalesItemId: "beer-current" });
    expect((await admin.from("customers").select("qbo_customer_id").eq("id", customer.customerId).single()).data?.qbo_customer_id).toBe("customer-current");
    expect((await admin.from("skus").select("qbo_item_id").eq("id", catalog.skuId).single()).data?.qbo_item_id).toBe("item-current");
    expect((await admin.from("invoices").select("qbo_invoice_id,qbo_sync_status,qbo_tax_cents,qbo_total_cents,qbo_balance_cents").eq("brewery_id", brewery.id).single()).data)
      .toMatchObject({ qbo_invoice_id: "invoice-current", qbo_sync_status: "pushed", qbo_tax_cents: 100, qbo_total_cents: 1100, qbo_balance_cents: 600 });
    expect((await admin.rpc("cas_integration_tokens", {
      p_brewery: brewery.id, p_provider: "qbo", p_connection: beforeDisconnect.connectionId, p_actor: ctx.userId,
      p_expected_version: beforeDisconnect.credentialVersion, p_access_token: "late-access", p_refresh_token: "late-refresh",
      p_received_at: new Date().toISOString(),
      p_access_seconds: 3600, p_refresh_seconds: 86400, p_hard_seconds: null,
    }))).toMatchObject({ data: false, error: null });
    const afterReconnect = await readVersionedIntegrationTokens(ctx, "qbo");
    expect(afterReconnect.refreshToken).toBe(`refresh-realm-two-${run}`);
    expect(afterReconnect.credentialVersion).toBeGreaterThan(beforeDisconnect.credentialVersion);

    const current = afterReconnect;
    const refresh = (suffix: string) => admin.rpc("cas_integration_tokens", {
      p_brewery: brewery.id, p_provider: "qbo", p_connection: current.connectionId, p_actor: ctx.userId,
      p_expected_version: current.credentialVersion, p_access_token: `race-access-${suffix}`,
      p_refresh_token: `race-refresh-${suffix}`, p_received_at: new Date().toISOString(),
      p_access_seconds: 3600, p_refresh_seconds: 86400, p_hard_seconds: null,
    });
    const raced = await Promise.all([refresh("a"), refresh("b")]);
    expect(raced.map(({ data, error }) => [data, error]).sort()).toEqual([[false, null], [true, null]].sort());
    expect((await readVersionedIntegrationTokens(ctx, "qbo")).refreshToken).toMatch(/^race-refresh-[ab]$/);

    expect((await admin.from("brewery_users").update({ roles: ["brewer"] }).eq("brewery_id", brewery.id).eq("user_id", ctx.userId)).error).toBeNull();
    await expect(readVersionedIntegrationTokens(ctx, "qbo")).rejects.toMatchObject({ status: 403 });
    expect((await rawDatabase(ctx.db).schema("private").from("integration_tokens").select("refresh_token")).error).not.toBeNull();
  });

  it("restricts recovery writes and recognizes a locally expired credential without provider work", async () => {
    const brewery = await makeBrewery();
    const ctx = await makeStaffCtx(brewery.id, "sales");
    const foreign = await makeBrewery();
    const { data: connection, error } = await admin.from("qbo_connections").insert({
      brewery_id: brewery.id, realm_id: `expired-${crypto.randomUUID()}`, state: "connected", credential_version: 1,
      refresh_expires_at: "2026-01-01T00:00:00Z",
    }).select("id").single();
    expect(error).toBeNull();
    sql(`insert into private.integration_tokens(brewery_id,provider,connection_id,access_token,refresh_token,credential_version)
      values('${brewery.id}','qbo','${connection!.id}','old-access','old-refresh',1)`);
    const args = { p_brewery: brewery.id, p_connection: connection!.id, p_actor: ctx.userId, p_expected_version: 1 };
    expect(sql(`select r.role from (values ('anon'),('authenticated'),('service_role')) r(role)
      where has_function_privilege(r.role,'public.mark_qbo_authorization_failed(uuid,uuid,uuid,bigint,uuid,uuid)','execute')`))
      .toEqual(["service_role"]);
    expect((await ctx.db.rpc("mark_qbo_authorization_failed", args)).error?.code).toBe("42501");
    expect(await admin.rpc("mark_qbo_authorization_failed", { ...args, p_brewery: foreign.id }))
      .toMatchObject({ data: false, error: null });
    expect(await admin.rpc("mark_qbo_authorization_failed", { ...args, p_actor: crypto.randomUUID() }))
      .toMatchObject({ data: false, error: null });
    const transport = vi.fn<typeof globalThis.fetch>();
    await expect(refreshQboCredentials(ctx, new QboOAuthClient({ clientId: "client", clientSecret: "secret",
      redirectUri: "https://mgr.test/qbo", apiBaseUrl: "https://sandbox-quickbooks.api.intuit.com" }, transport)))
      .rejects.toThrow("QuickBooks is unavailable");
    expect(transport).not.toHaveBeenCalled();
    expect(await getQboHealth(ctx)).toMatchObject({ state: "recovery_required" });
  });

  it.each(["refresh", "reconnect", "disconnect", "role change"])("ignores a rejected stale refresh after %s", async (change) => {
    const brewery = await makeBrewery();
    const ctx = await makeStaffCtx(brewery.id, "admin");
    const { data: connection, error } = await admin.from("qbo_connections").insert({
      brewery_id: brewery.id, realm_id: `recovery-race-${crypto.randomUUID()}`, state: "connected", credential_version: 1,
    }).select("id").single();
    expect(error).toBeNull();
    sql(`insert into private.integration_tokens(brewery_id,provider,connection_id,access_token,refresh_token,credential_version)
      values('${brewery.id}','qbo','${connection!.id}','old-access','old-refresh',1)`);
    const transport = vi.fn<typeof globalThis.fetch>(async () => {
      if (change === "refresh") {
        expect(await admin.rpc("cas_integration_tokens", {
          p_brewery: brewery.id, p_provider: "qbo", p_connection: connection!.id, p_actor: ctx.userId,
          p_expected_version: 1, p_access_token: "new-access", p_refresh_token: "new-refresh",
          p_received_at: new Date().toISOString(), p_access_seconds: 3600, p_refresh_seconds: null, p_hard_seconds: null,
        })).toMatchObject({ data: true, error: null });
      } else if (change === "reconnect") {
        const state = crypto.randomUUID();
        await unwrap(ctx.db.rpc("begin_qbo_oauth", { p_brewery: brewery.id, p_redirect_uri: "https://mgr.test/qbo",
          p_state_hash: hash(state), p_provider_intent: "reconnect", p_request_id: crypto.randomUUID() }));
        const claim = await claimQboOAuth(hash(state), ctx.userId, brewery.id, "https://mgr.test/qbo");
        const { data: row } = await admin.from("qbo_connections").select("realm_id").eq("id", connection!.id).single();
        await completeQboOAuthStore(claim!.intentId, ctx.userId, row!.realm_id, {
          accessToken: "reconnected-access", refreshToken: "reconnected-refresh", receivedAt: new Date().toISOString(),
          accessExpiresIn: 3600, refreshExpiresIn: null, refreshHardExpiresIn: null, grantedScopes: null,
        });
      } else if (change === "disconnect") {
        await disconnectQbo(ctx, connection!.id, vi.fn().mockResolvedValue(undefined), crypto.randomUUID());
      } else {
        expect((await admin.from("brewery_users").update({ roles: ["brewer"] })
          .eq("brewery_id", brewery.id).eq("user_id", ctx.userId)).error).toBeNull();
      }
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    });
    await expect(refreshQboCredentials(ctx, new QboOAuthClient({ clientId: "client", clientSecret: "secret",
      redirectUri: "https://mgr.test/qbo", apiBaseUrl: "https://sandbox-quickbooks.api.intuit.com" }, transport)))
      .rejects.toThrow("QuickBooks is unavailable");
    expect((await admin.from("qbo_connections").select("state,last_error").eq("id", connection!.id).single()).data)
      .toMatchObject({ state: change === "disconnect" ? "disconnected" : "connected", last_error: null });
  });

  it("makes a concurrent refresh caller wait for and use the holder's result, and rejects a response that arrives after disconnect", async () => {
    const config = {
      clientId: "client-id", clientSecret: "client-secret", redirectUri: "https://mgr.test/qbo",
      apiBaseUrl: "https://sandbox-quickbooks.api.intuit.com",
    };
    const brewery = await makeBrewery();
    const ctx = await makeStaffCtx(brewery.id, "admin");
    const connection = await admin.from("qbo_connections").insert({
      brewery_id: brewery.id, realm_id: `refresh-race-${crypto.randomUUID()}`, state: "connected", credential_version: 1,
      access_expires_at: "2026-01-01T00:00:00Z",
    }).select("id").single();
    expect(connection.error).toBeNull();
    sql(`insert into private.integration_tokens(brewery_id,provider,connection_id,access_token,refresh_token,credential_version)
      values('${brewery.id}','qbo','${connection.data!.id}','old-access','old-refresh',1)`);
    const releases: Array<(response: Response) => void> = [];
    const refreshClient = (suffix: string) => new QboOAuthClient(config, vi.fn<typeof globalThis.fetch>(() =>
      new Promise<Response>((resolve) => releases.push((response) => resolve(response)))).mockName(suffix));
    const refreshes = [refreshQboCredentials(ctx, refreshClient("a")), refreshQboCredentials(ctx, refreshClient("b"))];
    // The refresh lease (#1032) lets one caller reach Intuit; the other waits.
    // Unserialized, the second caller would add a second request no one releases, and the test would time out.
    await vi.waitFor(() => expect(releases).toHaveLength(1));
    releases[0](new Response(JSON.stringify({ access_token: "race-access", refresh_token: "race-refresh", expires_in: 3600 }), { status: 200 }));
    const winners = (await Promise.all(refreshes)).map((tokens) => tokens.accessToken);
    const persisted = await readVersionedIntegrationTokens(ctx, "qbo");
    expect(winners).toEqual(["race-access", "race-access"]);
    expect(persisted).toMatchObject({ accessToken: "race-access", refreshToken: "race-refresh" });

    let releaseLate!: (response: Response) => void;
    const lateFetch = vi.fn<typeof globalThis.fetch>(() => new Promise<Response>((resolve) => { releaseLate = resolve; }));
    const lateRefresh = refreshQboCredentials(ctx, new QboOAuthClient(config, lateFetch));
    await vi.waitFor(() => expect(lateFetch).toHaveBeenCalledTimes(1));
    await expect(disconnectQbo(ctx, connection.data!.id, vi.fn().mockResolvedValue(undefined), crypto.randomUUID()))
      .resolves.toMatchObject({ disconnected: true });
    releaseLate(new Response(JSON.stringify({
      access_token: "late-access", refresh_token: "late-refresh", expires_in: 3600,
    }), { status: 200 }));
    await expect(lateRefresh).rejects.toThrow("QuickBooks is unavailable");
    expect(sql(`select count(*) from private.integration_tokens where brewery_id='${brewery.id}'`)).toEqual(["0"]);
  });

  it("disconnects a recovery-required connection: purges locally and records the revocation outcome (#620)", async () => {
    const brewery = await makeBrewery();
    const ctx = await makeStaffCtx(brewery.id, "admin");
    const connection = await admin.from("qbo_connections").insert({
      brewery_id: brewery.id, realm_id: `recovery-${crypto.randomUUID()}`, state: "recovery_required", credential_version: 1,
      access_expires_at: "2026-01-01T00:00:00Z",
    }).select("id").single();
    expect(connection.error).toBeNull();
    sql(`insert into private.integration_tokens(brewery_id,provider,connection_id,access_token,refresh_token,credential_version)
      values('${brewery.id}','qbo','${connection.data!.id}','recovery-access','recovery-refresh',1)`);
    const revoke = vi.fn().mockResolvedValue(undefined);
    await expect(disconnectQbo(ctx, connection.data!.id, revoke, crypto.randomUUID()))
      .resolves.toEqual({ disconnected: true, remoteRevocationState: "confirmed" });
    expect(revoke).toHaveBeenCalledWith("recovery-refresh");
    expect(sql(`select count(*) from private.integration_tokens where brewery_id='${brewery.id}'`)).toEqual(["0"]);
    expect((await admin.from("qbo_connections").select("state,remote_revocation_state").eq("id", connection.data!.id).single()).data)
      .toEqual({ state: "disconnected", remote_revocation_state: "confirmed" });
  });
});
