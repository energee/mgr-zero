import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Ctx } from "@/lib/commands/registry";
import type * as IntegrationTokens from "@/lib/supabase/integration-tokens";

const store = vi.hoisted(() => ({ read: vi.fn(), begin: vi.fn(), fail: vi.fn(), finish: vi.fn() }));
vi.mock("@/lib/supabase/integration-tokens", async (importOriginal) => ({
  ...await importOriginal<typeof IntegrationTokens>(),
  beginQboInvoiceSync: store.begin,
  readVersionedIntegrationTokens: store.read,
  recordQboInvoiceSyncFailure: store.fail,
  finishQboPush: store.finish,
  leaseQboTokenRefresh: async () => "leased",
  releaseQboTokenRefresh: async () => undefined,
  compareAndSwapQboTokens: async () => undefined,
}));

import { pushInvoiceToQbo, QboOAuthClient, syncQboInvoices } from "@/lib/qbo";

const credentials = {
  connectionId: "connection-1", credentialVersion: 1, accessToken: "access-secret", refreshToken: "refresh-secret",
  accessExpiresAt: null, refreshExpiresAt: null, refreshHardExpiresAt: null,
};
const ctx = { roles: ["admin"] } as Ctx;
const config = { clientId: "id", clientSecret: "secret", redirectUri: "https://mgr.test/oauth", apiBaseUrl: "https://mgr.test" };
/** Intuit's JSON error envelope. */
const fault = (code: string) => ({ Fault: { Error: [{ Message: "Refused", Detail: "private detail", code }], type: "ValidationFault" } });

describe("QuickBooks invoice failure diagnostics", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    store.begin.mockResolvedValue({
      actorId: "actor-1", connectionId: "connection-1", realmId: "realm-1",
      targets: [{ invoiceId: "invoice-1", remoteId: "remote-1", requestBody: JSON.stringify({ DocNumber: "42" }) }],
    });
    store.read.mockResolvedValue(credentials);
    store.fail.mockResolvedValue(undefined);
  });
  afterEach(() => { vi.restoreAllMocks(); vi.resetAllMocks(); });

  it.each([false, true])("logs the original read failure after refresh=%s", async (retry) => {
    const client = new QboOAuthClient({ clientId: "id", clientSecret: "secret", redirectUri: "https://mgr.test/oauth", apiBaseUrl: "https://mgr.test" });
    const read = vi.spyOn(client, "readInvoice");
    if (retry) {
      read.mockResolvedValueOnce({ ok: false, status: 401, definitive: false });
      store.read.mockResolvedValueOnce(credentials).mockResolvedValue({ ...credentials, credentialVersion: 2 });
      vi.spyOn(client, "refresh").mockResolvedValue({
        accessToken: "next-access-secret", refreshToken: "next-refresh-secret", receivedAt: new Date().toISOString(),
        accessExpiresIn: 3600, refreshExpiresIn: null, refreshHardExpiresIn: null, grantedScopes: null,
      });
    }
    read.mockRejectedValueOnce(new TypeError("DNS access-secret refresh-secret"));
    await expect(syncQboInvoices(ctx, "request-1", client)).rejects.toBeInstanceOf(Error);
    expect(console.error).toHaveBeenCalledWith("qbo_unavailable", {
      name: "TypeError", status: null, stage: retry ? "invoice_sync_read_retry" : "invoice_sync_read",
    });
    expect(store.fail).toHaveBeenCalledWith(ctx, "request-1");
    expect(read).toHaveBeenCalledTimes(retry ? 2 : 1);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("secret");
  });

  it.each([false, true])("logs a non-definitive HTTP response after refresh=%s", async (retry) => {
    const client = new QboOAuthClient({ clientId: "id", clientSecret: "secret", redirectUri: "https://mgr.test/oauth", apiBaseUrl: "https://mgr.test" });
    const read = vi.spyOn(client, "readInvoice").mockResolvedValue({ ok: false, status: 503, definitive: false });
    if (retry) {
      read.mockResolvedValueOnce({ ok: false, status: 401, definitive: false });
      store.read.mockResolvedValueOnce(credentials).mockResolvedValue({ ...credentials, credentialVersion: 2 });
      vi.spyOn(client, "refresh").mockResolvedValue({
        accessToken: "next-access-secret", refreshToken: "next-refresh-secret", receivedAt: new Date().toISOString(),
        accessExpiresIn: 3600, refreshExpiresIn: null, refreshHardExpiresIn: null, grantedScopes: null,
      });
    }
    await expect(syncQboInvoices(ctx, "request-1", client)).rejects.toBeInstanceOf(Error);
    expect(console.error).toHaveBeenCalledWith("qbo_unavailable", {
      name: "Error", status: 503, stage: retry ? "invoice_sync_read_retry" : "invoice_sync_read",
    });
  });

  // One unreadable document stops the whole batch, so staff must learn which one it was.
  it.each([["Invoice", "INV-0042"], ["CreditMemo", "CM-0042"]] as const)("names the %s QuickBooks refused to return", async (entityType, label) => {
    store.begin.mockResolvedValue({
      actorId: "actor-1", connectionId: "connection-1", realmId: "realm-1",
      targets: [{ entityType, invoiceId: "invoice-1", remoteId: "remote-1", requestBody: JSON.stringify({ DocNumber: "42" }) }],
    });
    const client = new QboOAuthClient(config, vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(fault("6000"), { status: 400 })));
    await expect(syncQboInvoices(ctx, "request-1", client)).rejects.toMatchObject({
      name: "CommandError", status: 502, message: expect.stringMatching(new RegExp(`could not read ${label} .*HTTP 400`)),
    });
  });

  it.each([
    [400, "Check INV-0042 in QuickBooks"], [403, "try again later"], [429, "try again later"], [503, "try again later"],
  ])("advises checking the document only when HTTP %s can be about it", async (status, advice) => {
    const client = new QboOAuthClient(config, vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status })));
    await expect(syncQboInvoices(ctx, "request-1", client)).rejects.toThrow(new RegExp(`INV-0042 .*HTTP ${status}.*${advice}`));
  });

  it("names the invoice whose linked payment QuickBooks refused to return", async () => {
    const client = new QboOAuthClient(config, vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ Invoice: {
        Id: "remote-1", SyncToken: "0", TotalAmt: 10, Balance: 0, LinkedTxn: [{ TxnId: "payment-1", TxnType: "Payment" }],
      } }))
      .mockResolvedValueOnce(Response.json(fault("610"), { status: 400 })));
    await expect(syncQboInvoices(ctx, "request-1", client)).rejects.toThrow("could not read INV-0042");
  });

  it("blames the connection, not an invoice, when QuickBooks refuses the refreshed credential", async () => {
    const client = new QboOAuthClient(config);
    vi.spyOn(client, "readInvoice").mockResolvedValue({ ok: false, status: 401, definitive: false });
    vi.spyOn(client, "refresh").mockResolvedValue({
      accessToken: "next-access-secret", refreshToken: "next-refresh-secret", receivedAt: new Date().toISOString(),
      accessExpiresIn: 3600, refreshExpiresIn: null, refreshHardExpiresIn: null, grantedScopes: null,
    });
    store.read.mockResolvedValueOnce(credentials).mockResolvedValue({ ...credentials, credentialVersion: 2 });
    await expect(syncQboInvoices(ctx, "request-1", client)).rejects.toThrow("QuickBooks is unavailable");
  });

  it.each([
    [404, undefined, true], [400, "610", true],
    [400, "6000", false], [400, undefined, false], [403, "610", false], [500, "610", false],
  ])("reads HTTP %s with fault %s as deleted: %s", async (status, code, definitive) => {
    const client = new QboOAuthClient(config, vi.fn<typeof globalThis.fetch>()
      .mockResolvedValue(code ? Response.json(fault(code), { status }) : new Response("not json", { status })));
    await expect(client.readInvoice("realm-1", "remote-1", "access")).resolves.toEqual({ ok: false, status, definitive });
  });

  it.each([
    ["6140", "QuickBooks rejected the invoice (code 6140)"],
    [undefined, "QuickBooks rejected the invoice"],
  ])("records fault code %s of a rejected push without blaming the mapping", async (code, error) => {
    const rpc = vi.fn().mockResolvedValue({ data: {
      pushId: "push-1", providerRequestId: "provider-1", finishRequestId: "finish-1",
      requestBody: "{}", entityType: "Invoice", realmId: "realm-1", connectionId: "connection-1", mayPost: true,
    }, error: null });
    const client = new QboOAuthClient(config, vi.fn<typeof globalThis.fetch>()
      .mockResolvedValue(code ? Response.json(fault(code), { status: 400 }) : new Response("not json", { status: 400 })));
    const push = pushInvoiceToQbo({ ...ctx, db: { rpc } } as unknown as Ctx, "invoice-1", "request-1", client);
    await expect(push).rejects.toThrow(error);
    await expect(push).rejects.not.toThrow(/mapping/);
    expect(store.finish).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      status: "push_failed", error, response: { httpStatus: 400, faultCode: code ?? null },
    }));
  });

  it("logs a retryable push HTTP status without recording a definitive rejection", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: {
      pushId: "push-1", providerRequestId: "provider-1", finishRequestId: "finish-1",
      requestBody: "{}", entityType: "Invoice", realmId: "realm-1", connectionId: "connection-1", mayPost: true,
    }, error: null });
    const pushCtx = { ...ctx, db: { rpc } } as unknown as Ctx;
    const client = new QboOAuthClient(
      { clientId: "id", clientSecret: "secret", redirectUri: "https://mgr.test/oauth", apiBaseUrl: "https://mgr.test" },
      vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ token: "body-secret" }, { status: 503 })),
    );
    await expect(pushInvoiceToQbo(pushCtx, "invoice-1", "request-1", client)).rejects.toBeInstanceOf(Error);
    expect(console.error).toHaveBeenCalledWith("qbo_unavailable", {
      name: "Error", status: 503, stage: "invoice_push",
    });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("secret");
  });
});
