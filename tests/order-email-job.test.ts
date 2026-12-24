import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
// link_order_emails runs before every lease and is answered here, so each test queues only the calls it is about.
const { link } = vi.hoisted(() => ({ link: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: (name: string, ...args: unknown[]) => (name === "link_order_emails" ? link : rpc)(name, ...args) }) }));
import { runOrderEmailBatch } from "@/lib/email/jobs";
import { POST } from "@/app/api/email/jobs/deliver/route";
import { POST as digestPOST } from "@/app/api/email/jobs/digest/route";

const delivery = { id: crypto.randomUUID(), lease_token: crypto.randomUUID(), lease_expires_at: new Date(Date.now() + 600_000).toISOString(), retry_before: new Date(Date.now() + 82_800_000).toISOString(), payload: { from: "MGR <orders@example.test>", to: "buyer@example.test", subject: "Order confirmed", text: "Confirmed" } };
beforeEach(() => {
  rpc.mockReset();
  rpc.mockResolvedValue({ data: 0, error: null }); // count_undelivered_order_emails, unless a test queues more
  vi.stubEnv("RESEND_API_KEY", "test-key");
  vi.stubEnv("ORDER_EMAIL_FROM", "MGR <orders@example.test>");
  vi.stubEnv("APP_URL", "https://mgr.test/");
  link.mockReset().mockResolvedValue({ data: null, error: null });
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });
// The digest route's RPCs: no digest rows, the next lease from `nextLease`, and finish_order_email keeping its lease.
function digestRpc(nextLease: () => unknown) {
  return (name: string) => {
    switch (name) {
      case "release_digest_rows": return {
        order() { return this; },
        range() { return this; },
        async throwOnError() { return { data: [], count: 0, error: null }; },
      };
      case "lease_order_emails": return { data: nextLease(), error: null };
      default: return { data: true, error: null };
    }
  };
}

describe("order email job", () => {
  it("adds the site's address to saved confirmations before leasing any", async () => {
    rpc.mockImplementation(async () => { expect(link).toHaveBeenCalledExactlyOnceWith("link_order_emails", { p_origin: "https://mgr.test" }); return { data: [], error: null }; });
    await expect(runOrderEmailBatch()).resolves.toEqual({ accepted: 0, retry: 0, blocked: 0 });
    expect(rpc).toHaveBeenCalledOnce();
  });
  it("sends nothing when the address cannot be added", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    link.mockResolvedValue({ data: null, error: { message: "buyer@example.test" } });
    await expect(runOrderEmailBatch()).rejects.toMatchObject({ message: "buyer@example.test" });
    expect(rpc).not.toHaveBeenCalled();
    expect(log.mock.calls).toEqual([["Order email delivery failure", { stage: "link", category: "database" }]]);
  });
  it.each([[401, "authentication", true], [403, "authentication", true], [429, "rate_limit", true], [503, "outage", true], [422, "rejected", false], [409, "concurrent_request", true], [409, "rejected", false]] as const)("logs sanitized provider category for HTTP %i without changing retry safety", async (status, category, retryable) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    rpc.mockResolvedValueOnce({ data: [delivery], error: null }).mockResolvedValueOnce({ data: true, error: null });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ name: category === "concurrent_request" ? "concurrent_idempotent_requests" : "private-name", message: "buyer@example.test test-key Confirmed" }, { status })));
    await expect(runOrderEmailBatch()).resolves.toEqual({ accepted: 0, retry: retryable ? 1 : 0, blocked: retryable ? 0 : 1 });
    expect(log.mock.calls).toEqual([["Order email delivery failure", { stage: "send", category, providerStatus: status, deliveryId: delivery.id }]]);
    expect(rpc).toHaveBeenLastCalledWith("finish_order_email", expect.objectContaining({ p_error: retryable ? "provider_uncertain" : "provider_rejected" }));
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/buyer@|orders@|test-key|Confirmed|private-name/);
  });
  it.each([[408, "network"], [409, "malformed_response"]] as const)("keeps an unreadable HTTP %i outcome retryable", async (status, category) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    rpc.mockResolvedValueOnce({ data: [delivery], error: null }).mockResolvedValueOnce({ data: true, error: null });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("truncated", { status })));
    await expect(runOrderEmailBatch()).resolves.toEqual({ accepted: 0, retry: 1, blocked: 0 });
    expect(log).toHaveBeenCalledWith("Order email delivery failure", { stage: "send", category, providerStatus: status, deliveryId: delivery.id });
    expect(rpc).toHaveBeenLastCalledWith("finish_order_email", expect.objectContaining({ p_error: "provider_uncertain" }));
  });
  it.each(["network", "malformed_response"] as const)("logs %s as uncertain without leaking exception or payload", async category => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    rpc.mockResolvedValueOnce({ data: [delivery], error: null }).mockResolvedValueOnce({ data: true, error: null });
    vi.stubGlobal("fetch", category === "network" ? vi.fn().mockRejectedValue(new Error("buyer@example.test test-key Confirmed")) : vi.fn().mockResolvedValue(new Response("buyer@example.test test-key Confirmed", { status: 200 })));
    await expect(runOrderEmailBatch()).resolves.toEqual({ accepted: 0, retry: 1, blocked: 0 });
    expect(log.mock.calls).toEqual([["Order email delivery failure", { stage: "send", category, ...(category === "malformed_response" ? { providerStatus: 200 } : {}), deliveryId: delivery.id }]]);
  });
  it.each([new DOMException("buyer@example.test test-key Confirmed", "AbortError"), new TypeError("buyer@example.test test-key Confirmed"), new SyntaxError("buyer@example.test test-key Confirmed")])("distinguishes interrupted provider bodies from invalid JSON (%s)", async failure => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    rpc.mockResolvedValueOnce({ data: [delivery], error: null }).mockResolvedValueOnce({ data: true, error: null });
    const response = Response.json({ id: "provider-id" });
    vi.spyOn(response, "json").mockRejectedValue(failure);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    await expect(runOrderEmailBatch()).resolves.toEqual({ accepted: 0, retry: 1, blocked: 0 });
    expect(log.mock.calls).toEqual([["Order email delivery failure", { stage: "send", category: failure instanceof SyntaxError ? "malformed_response" : "network", providerStatus: 200, deliveryId: delivery.id }]]);
    expect(rpc).toHaveBeenLastCalledWith("finish_order_email", expect.objectContaining({ p_error: "provider_uncertain" }));
  });
  it.each(["lease", "record_result"] as const)("sanitizes rejected RPC promises at %s", async stage => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    if (stage === "record_result") {
      rpc.mockResolvedValueOnce({ data: [delivery], error: null });
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ id: "provider-id" })));
    }
    rpc.mockRejectedValueOnce(new Error("buyer@example.test test-key Confirmed"));
    await expect(runOrderEmailBatch()).rejects.toThrow();
    expect(log.mock.calls).toEqual([["Order email delivery failure", { stage, category: "database", ...(stage === "record_result" ? { deliveryId: delivery.id } : {}) }]]);
  });
  it.each(["configuration", "lease", "lease_payload", "record_result", "lease_lost"] as const)("logs safe worker evidence at %s and keeps a failed job response", async failure => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("ORDER_EMAIL_JOB_SECRET", "email-only");
    if (failure === "configuration") vi.stubEnv("RESEND_API_KEY", "");
    else if (failure === "lease") rpc.mockResolvedValueOnce({ data: null, error: { message: "buyer@example.test test-key Confirmed" } });
    else if (failure === "lease_payload") rpc.mockResolvedValueOnce({ data: [{ ...delivery, id: "buyer@example.test" }], error: null });
    else {
      rpc.mockResolvedValueOnce({ data: [delivery], error: null }).mockResolvedValueOnce(failure === "lease_lost" ? { data: false, error: null } : { data: null, error: { message: "buyer@example.test test-key Confirmed" } });
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ id: "provider-id" })));
    }
    const response = await POST(new Request("https://mgr.test/api/email/jobs/deliver", { method: "POST", headers: { authorization: "Bearer email-only" } }));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ ok: false });
    const rowLog = ["Order email delivery failure", {
      stage: failure === "configuration" ? "configuration" : failure === "lease" || failure === "lease_payload" ? "lease" : "record_result",
      category: failure === "configuration" ? "configuration" : failure === "lease_payload" ? "malformed_response" : failure === "lease_lost" ? "lease_lost" : "database",
      ...(failure === "record_result" || failure === "lease_lost" ? { deliveryId: delivery.id } : {}),
    }];
    expect(log.mock.calls).toEqual(failure === "lease_lost"
      ? [rowLog, ["Order email delivery failure", { stage: "batch", category: "lease_lost" }]]
      : [rowLog]);
  });
  it.each(["expired", "lost"] as const)("continues the remaining deliveries after a lease is %s, then fails the job", async (failure) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const stale = { ...delivery, id: crypto.randomUUID(), ...(failure === "expired" ? { lease_expires_at: new Date(Date.now() - 1).toISOString() } : {}) };
    rpc.mockResolvedValueOnce({ data: [stale, delivery], error: null });
    if (failure === "lost") rpc.mockResolvedValueOnce({ data: false, error: null });
    rpc.mockResolvedValueOnce({ data: true, error: null });
    const fetch = vi.fn().mockImplementation(async () => Response.json({ id: "provider-id" }));
    vi.stubGlobal("fetch", fetch);
    await expect(runOrderEmailBatch()).rejects.toThrow("Order email batch lost a lease");
    expect(fetch).toHaveBeenCalledTimes(failure === "expired" ? 1 : 2);
    expect(rpc).toHaveBeenLastCalledWith("finish_order_email", expect.objectContaining({ p_delivery: delivery.id, p_provider_id: "provider-id" }));
    expect(log.mock.calls).toEqual([
      ["Order email delivery failure", { stage: failure === "expired" ? "send" : "record_result", category: failure === "expired" ? "lease_expired" : "lease_lost", deliveryId: stale.id }],
      ["Order email delivery failure", { stage: "batch", category: "lease_lost" }],
    ]);
  });
  it("records provider acceptance against only its opaque lease", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    rpc.mockResolvedValueOnce({ data: [delivery], error: null }).mockResolvedValueOnce({ data: true, error: null });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ id: "provider-id" })));
    await expect(runOrderEmailBatch()).resolves.toEqual({ accepted: 1, retry: 0, blocked: 0 });
    expect(rpc).toHaveBeenLastCalledWith("finish_order_email", { p_delivery: delivery.id, p_lease: delivery.lease_token, p_provider_id: "provider-id", p_error: null });
    expect(log).not.toHaveBeenCalled();
  });
  it("records a retry after uncertain transport without regenerating the message", async () => {
    rpc.mockResolvedValueOnce({ data: [delivery], error: null }).mockResolvedValueOnce({ data: true, error: null });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("lost")));
    await expect(runOrderEmailBatch()).resolves.toEqual({ accepted: 0, retry: 1, blocked: 0 });
    expect(rpc).toHaveBeenLastCalledWith("finish_order_email", expect.objectContaining({ p_delivery: delivery.id, p_provider_id: null, p_error: "provider_uncertain" }));
  });
  it("does not classify a failed acceptance commit as a provider rejection", async () => {
    rpc.mockResolvedValueOnce({ data: [delivery], error: null }).mockResolvedValueOnce({ data: null, error: { message: "database unavailable" } });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ id: "provider-id" })));
    await expect(runOrderEmailBatch()).rejects.toThrow();
    expect(rpc).toHaveBeenCalledTimes(2);
  });
  it("never sends after the saved provider retry window, even when a worker resumes late", async () => {
    rpc.mockResolvedValueOnce({ data: [{ ...delivery, retry_before: new Date(Date.now() - 1).toISOString() }], error: null }).mockResolvedValueOnce({ data: true, error: null });
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(runOrderEmailBatch()).resolves.toEqual({ accepted: 0, retry: 0, blocked: 1 });
    expect(fetch).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenLastCalledWith("finish_order_email", expect.objectContaining({ p_error: "retry_window_expired" }));
  });
  it("leaves recipient judgement to the provider so one unusual address cannot stall the batch", async () => {
    const odd = { ...delivery, id: crypto.randomUUID(), payload: { ...delivery.payload, to: "o&k@brewer.test" } };
    rpc.mockResolvedValueOnce({ data: [odd, delivery], error: null }).mockResolvedValue({ data: true, error: null });
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => Response.json({ id: "provider-id" })));
    await expect(runOrderEmailBatch()).resolves.toEqual({ accepted: 2, retry: 0, blocked: 0 });
  });
  it("fails closed before leasing when provider configuration is absent", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    await expect(runOrderEmailBatch()).rejects.toThrow("RESEND_API_KEY");
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("email job admission", () => {
  it.each([
    [401, 503, { accepted: 0, retry: 1, blocked: 0 }],
    [403, 503, { accepted: 0, retry: 1, blocked: 0 }],
    [429, 503, { accepted: 0, retry: 1, blocked: 0 }],
    [503, 503, { accepted: 0, retry: 1, blocked: 0 }],
    [422, 200, { accepted: 0, retry: 0, blocked: 1 }], // one bad address shows on its order; it is no outage
    [200, 200, { accepted: 1, retry: 0, blocked: 0 }],
  ])("reports provider HTTP %i to the scheduler as HTTP %i", async (providerStatus, expectedStatus, deliveries) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("ORDER_EMAIL_JOB_SECRET", "email-only");
    rpc.mockResolvedValueOnce({ data: [delivery], error: null }).mockResolvedValueOnce({ data: true, error: null });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ id: "provider-id" }, { status: providerStatus })));
    const response = await POST(new Request("https://mgr.test/api/email/jobs/deliver", { method: "POST", headers: { authorization: "Bearer email-only" } }));
    expect(response.status).toBe(expectedStatus);
    expect(await response.json()).toEqual({ ok: expectedStatus === 200, deliveries, undelivered: 0 });
  });
  it("alerts on a network-only failure without exposing provider details", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("ORDER_EMAIL_JOB_SECRET", "email-only");
    rpc.mockResolvedValueOnce({ data: [delivery], error: null }).mockResolvedValueOnce({ data: true, error: null });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("buyer@example.test test-key")));
    const response = await POST(new Request("https://mgr.test/api/email/jobs/deliver", { method: "POST", headers: { authorization: "Bearer email-only" } }));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ok: false, deliveries: { accepted: 0, retry: 1, blocked: 0 }, undelivered: 0 });
  });
  it("keeps a partially successful batch green while reporting retry counts", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("ORDER_EMAIL_JOB_SECRET", "email-only");
    rpc.mockResolvedValueOnce({ data: [delivery, { ...delivery, id: crypto.randomUUID() }], error: null })
      .mockResolvedValueOnce({ data: true, error: null }).mockResolvedValueOnce({ data: true, error: null });
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json({ id: "provider-id" }))
      .mockResolvedValueOnce(Response.json({}, { status: 401 })));
    const response = await POST(new Request("https://mgr.test/api/email/jobs/deliver", { method: "POST", headers: { authorization: "Bearer email-only" } }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, deliveries: { accepted: 1, retry: 1, blocked: 0 }, undelivered: 0 });
  });
  it.each([
    ["the run that gives up on expired mail leases nothing", []],
    ["new mail goes out after the outage", [delivery]],
  ])("stays failed while an outage's mail is undelivered, even when %s", async (_, leases) => {
    vi.stubEnv("ORDER_EMAIL_JOB_SECRET", "email-only");
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => Response.json({ id: "provider-id" })));
    let undelivered = 2;
    rpc.mockImplementation((name: string) => {
      switch (name) {
        case "lease_order_emails": return { data: leases, error: null };
        case "count_undelivered_order_emails": return { data: undelivered, error: null };
        default: return { data: true, error: null };
      }
    });
    const call = () => POST(new Request("https://mgr.test/api/email/jobs/deliver", { method: "POST", headers: { authorization: "Bearer email-only" } }));
    const response = await call();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ ok: false, undelivered: 2 });
    undelivered = 0;
    expect((await call()).status).toBe(200);
  });
  it("fails the job when the undelivered count cannot be read", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("ORDER_EMAIL_JOB_SECRET", "email-only");
    rpc.mockResolvedValueOnce({ data: [], error: null }).mockResolvedValueOnce({ data: null, error: { message: "buyer@example.test" } });
    const response = await POST(new Request("https://mgr.test/api/email/jobs/deliver", { method: "POST", headers: { authorization: "Bearer email-only" } }));
    expect(response.status).toBe(500);
    expect(log.mock.calls).toEqual([["Order email delivery failure", { stage: "count", category: "database" }]]);
  });
  it("sends the digests it queues right away instead of leaving them for the hourly retry job", async () => {
    vi.stubEnv("ORDER_EMAIL_JOB_SECRET", "email-only");
    vi.stubEnv("APP_URL", "https://mgr.test");
    const leases = [[delivery], [{ ...delivery, id: crypto.randomUUID() }], []];
    rpc.mockImplementation(digestRpc(() => leases.shift()));
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => Response.json({ id: "provider-id" })));
    const response = await digestPOST(new Request("https://mgr.test/api/email/jobs/digest", { method: "POST", headers: { authorization: "Bearer email-only" } }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, digests: 0, queued: 0, deliveries: { accepted: 2, retry: 0, blocked: 0 } });
    expect(rpc.mock.calls.filter(([name]) => name === "lease_order_emails")).toHaveLength(3);
  });
  it.each([["keeps sending", 200, 10, 200],["stops after a batch the provider refuses", 401, 1, 503]] as const)("bounds the digest route's delivery loop: it %s", async (_, providerStatus, leaseCalls, status) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("ORDER_EMAIL_JOB_SECRET", "email-only");
    vi.stubEnv("APP_URL", "https://mgr.test");
    rpc.mockImplementation(digestRpc(() => [{ ...delivery, id: crypto.randomUUID() }]));
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => Response.json({ id: "provider-id" }, { status: providerStatus })));
    const response = await digestPOST(new Request("https://mgr.test/api/email/jobs/digest", { method: "POST", headers: { authorization: "Bearer email-only" } }));
    expect(response.status).toBe(status);
    expect(rpc.mock.calls.filter(([name]) => name === "lease_order_emails")).toHaveLength(leaseCalls);
  });
  it("requires its own configured bearer secret before touching the outbox", async () => {
    const call = async (token: string) => (await POST(new Request("https://mgr.test/api/email/jobs/deliver", { method: "POST", headers: { authorization: `Bearer ${token}` } }))).status;
    vi.stubEnv("CHAT_JOB_SECRET", "chat-only");
    vi.stubEnv("ORDER_EMAIL_JOB_SECRET", "");
    expect(await call("chat-only")).toBe(401);
    vi.stubEnv("ORDER_EMAIL_JOB_SECRET", "email-only");
    expect(await call("chat-only")).toBe(401);
    rpc.mockResolvedValueOnce({ data: [], error: null });
    expect(await call("email-only")).toBe(200);
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(["lease_order_emails", "count_undelivered_order_emails"]);
  });
});
