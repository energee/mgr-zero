// QboOAuthClient.queryCustomers against a faked transport: paged, all-or-error reads for the mapping picker.
import { describe, expect, it, vi } from "vitest";
import { QboHttpError, QboOAuthClient } from "@/lib/qbo";

const config = {
  clientId: "client-id", clientSecret: "client-secret",
  redirectUri: "https://mgr.test/api/integrations/qbo/oauth",
  apiBaseUrl: "https://sandbox-quickbooks.api.intuit.com",
};

function wire(n: number, overrides: Record<string, unknown> = {}) {
  return { Id: String(n), DisplayName: `Customer ${n}`, Active: true, ...overrides };
}
const page = (customers: unknown[]) =>
  new Response(JSON.stringify({ QueryResponse: customers.length ? { Customer: customers } : {} }), { status: 200 });
const range = (from: number, count: number) => Array.from({ length: count }, (_, i) => wire(from + i));
const setup = (...responses: (Response | Error)[]) => {
  const transport = vi.fn<typeof globalThis.fetch>();
  for (const r of responses) {
    if (r instanceof Error) transport.mockRejectedValueOnce(r);
    else transport.mockResolvedValueOnce(r);
  }
  return { transport, client: new QboOAuthClient(config, transport) };
};
const queryOf = (transport: ReturnType<typeof setup>["transport"], call: number) =>
  new URL(String(transport.mock.calls[call][0])).searchParams.get("query");

describe("queryCustomers pages", () => {
  it("returns an empty completed query", async () => {
    const { client, transport } = setup(page([]));
    expect(await client.queryCustomers("realm-fixture", "access-fixture")).toEqual([]);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("reads a full page of 1000 then the remainder", async () => {
    const { client, transport } = setup(page(range(1, 1000)), page(range(1001, 1)));
    const result = await client.queryCustomers("realm-fixture", "access-fixture");
    expect(result).toHaveLength(1001);
    expect(transport).toHaveBeenCalledTimes(2);
    const first = new URL(String(transport.mock.calls[0][0]));
    expect(first.pathname).toBe("/v3/company/realm-fixture/query");
    expect(first.searchParams.get("minorversion")).toBe("75");
    expect(queryOf(transport, 0)).toBe("SELECT * FROM Customer WHERE Active = true STARTPOSITION 1 MAXRESULTS 1000");
    expect(queryOf(transport, 1)).toBe("SELECT * FROM Customer WHERE Active = true STARTPOSITION 1001 MAXRESULTS 1000");
    expect(transport.mock.calls[0][1]).toMatchObject({
      method: "GET", redirect: "error",
      headers: expect.objectContaining({ Authorization: "Bearer access-fixture", Accept: "application/json" }),
    });
  });

  it("asks for one more page when the last page is exactly full, and accepts it empty", async () => {
    const { client, transport } = setup(page(range(1, 1000)), page([]));
    expect(await client.queryCustomers("realm-fixture", "access-fixture")).toHaveLength(1000);
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it("fails the whole query when a later page errors", async () => {
    const { client } = setup(page(range(1, 1000)), new Response("{}", { status: 500 }));
    await expect(client.queryCustomers("realm-fixture", "access-fixture")).rejects.toThrow(/customer query failed \(500\)/);
  });

  it("fails when a later page throws at the network layer", async () => {
    const { client } = setup(page(range(1, 1000)), new Error("socket hang up"));
    await expect(client.queryCustomers("realm-fixture", "access-fixture")).rejects.toThrow();
  });

  it("fails rather than loop when the provider repeats a page", async () => {
    const { client } = setup(page(range(1, 1000)), page(range(1, 1000)));
    await expect(client.queryCustomers("realm-fixture", "access-fixture")).rejects.toThrow(/invalid/);
  });

  it.each([[401], [429], [503]])("rejects HTTP %i with a numeric status a caller can branch on", async (status) => {
    const { client } = setup(new Response("{}", { status }));
    const error = await client.queryCustomers("realm-fixture", "access-fixture").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(QboHttpError);
    expect((error as QboHttpError).status).toBe(status);
    expect((error as Error).message).toMatch(new RegExp(`\\(${status}\\)`));
  });

  it("rejects a page with more than 1000 rows", async () => {
    const { client } = setup(page(range(1, 1001)));
    await expect(client.queryCustomers("realm-fixture", "access-fixture")).rejects.toThrow(/invalid/);
  });
});

describe("queryCustomers parsing", () => {
  it("returns each active customer's id and name as sent, and leaves out an inactive one", async () => {
    const { client } = setup(page([wire(1, { Id: " 1 ", DisplayName: " Acme " }), wire(2, { Active: false })]));
    expect(await client.queryCustomers("realm-fixture", "access-fixture")).toEqual([{ id: " 1 ", name: " Acme " }]);
  });

  it.each([
    ["missing Id", { Id: undefined }],
    ["blank Id", { Id: "  " }],
    ["missing DisplayName", { DisplayName: undefined }],
    ["blank DisplayName", { DisplayName: "\t" }],
    ["missing Active", { Active: undefined }],
    ["string Active", { Active: "true" }],
  ])("rejects a customer with %s", async (_label, overrides) => {
    const { client } = setup(page([wire(1), wire(2, overrides)]));
    await expect(client.queryCustomers("realm-fixture", "access-fixture")).rejects.toThrow(/invalid/);
  });

  it("rejects an unparseable JSON body", async () => {
    const { client } = setup(new Response('{"QueryResponse":{"Customer":[', { status: 200 }));
    await expect(client.queryCustomers("realm-fixture", "access-fixture")).rejects.toThrow(/invalid/);
  });

  it("rejects duplicate ids, a Fault body, and non-array Customer", async () => {
    for (const body of [
      { QueryResponse: { Customer: [wire(1), wire(1)] } },
      { QueryResponse: { Fault: { Error: [{ Message: "bad" }] } } },
      { Fault: { Error: [{ Message: "bad" }] }, QueryResponse: {} },
      { Fault: { Error: [{ Message: "bad" }] } },
      { QueryResponse: { Customer: wire(1) } },
      { nope: true },
    ]) {
      const { client } = setup(new Response(JSON.stringify(body), { status: 200 }));
      await expect(client.queryCustomers("realm-fixture", "access-fixture")).rejects.toThrow(/invalid/);
    }
  });
});
