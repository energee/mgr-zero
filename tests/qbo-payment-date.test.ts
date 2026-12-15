// QBO payment observations must not claim an invoice edit is a settlement date.
import { expect, it, vi } from "vitest";
vi.mock("@/lib/supabase/integration-tokens", () => ({}));
import { QboOAuthClient } from "@/lib/qbo";

const payment = (id: string, amount: number, date?: string) => ({
  Id: id, TotalAmt: amount, UnappliedAmt: 0, TxnDate: date,
  Line: [{ Amount: amount, LinkedTxn: [{ TxnType: "Invoice", TxnId: "invoice" }] }],
});

it.each([
  { name: "final cash payment before an unrelated invoice edit", balance: 0, payments: [payment("one", 100, "2026-09-09")], cash: 10000 },
  { name: "partial payment", balance: 60, payments: [payment("one", 40, "2026-09-09")], cash: 4000 },
  { name: "multiple partial and final payments", balance: 0, payments: [payment("one", 40, "2026-09-09"), payment("two", 60, "2026-09-11")], cash: 10000 },
  { name: "credit-only closure", balance: 0, payments: [payment("credit", 0, "2026-09-09")], cash: 0 },
  { name: "cash payment without a transaction date", balance: 0, payments: [payment("one", 100)], cash: 10000 },
])("does not invent a payment date for $name", async ({ balance, payments, cash }) => {
  const transport = vi.fn<typeof fetch>(async (url) => {
    const id = new URL(String(url)).pathname.split("/").at(-1);
    const body = id === "invoice" ? { Invoice: {
      Id: "invoice", SyncToken: "1", TotalAmt: 100, Balance: balance,
      MetaData: { LastUpdatedTime: "2026-09-12T00:30:00-07:00" },
      LinkedTxn: payments.map(p => ({ TxnType: "Payment", TxnId: p.Id })),
    } } : { Payment: payments.find(p => p.Id === id) };
    return new Response(JSON.stringify(body));
  });
  const client = new QboOAuthClient({ clientId: "id", clientSecret: "secret", redirectUri: "https://example.test", apiBaseUrl: "https://example.test" }, transport);
  expect(await client.readInvoice("realm", "invoice", "token")).toMatchObject({
    ok: true, balanceCents: balance * 100, cashCollectedCents: cash, paidAt: null,
  });
});

it("retries rejected payment evidence without discarding successful shared allocations", async () => {
  const shared = {
    Id: "shared", TotalAmt: 120, UnappliedAmt: 0,
    Line: [
      { Amount: 40, LinkedTxn: [{ TxnType: "Invoice", TxnId: "invoice" }] },
      { Amount: 80, LinkedTxn: [{ TxnType: "Invoice", TxnId: "other-invoice" }] },
    ],
  };
  const transport = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ Invoice: {
      Id: "invoice", SyncToken: "1", TotalAmt: 100, Balance: 0,
      LinkedTxn: [{ TxnType: "Payment", TxnId: "shared" }, { TxnType: "Payment", TxnId: "expired" }],
    } }))
    .mockResolvedValueOnce(Response.json({ Payment: shared }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(Response.json({ Invoice: {
      Id: "invoice", SyncToken: "1", TotalAmt: 100, Balance: 0,
      LinkedTxn: [{ TxnType: "Payment", TxnId: "shared" }, { TxnType: "Payment", TxnId: "expired" }],
    } }))
    .mockResolvedValueOnce(Response.json({ Payment: payment("expired", 60) }))
    .mockResolvedValueOnce(Response.json({ Invoice: {
      Id: "other-invoice", SyncToken: "1", TotalAmt: 80, Balance: 0,
      LinkedTxn: [{ TxnType: "Payment", TxnId: "shared" }],
    } }));
  const client = new QboOAuthClient({ clientId: "id", clientSecret: "secret", redirectUri: "https://example.test", apiBaseUrl: "https://example.test" }, transport);
  const cache = new Map();
  await expect(client.readInvoice("realm", "invoice", "expired-token", cache))
    .resolves.toEqual({ ok: false, status: 401, definitive: false });
  await expect(client.readInvoice("realm", "invoice", "new-token", cache))
    .resolves.toMatchObject({ ok: true, cashCollectedCents: 10000 });
  await expect(client.readInvoice("realm", "other-invoice", "new-token", cache))
    .resolves.toMatchObject({ ok: true, cashCollectedCents: 8000 });
  expect(transport).toHaveBeenCalledTimes(6);
  expect(String(transport.mock.calls[2][0])).toBe(String(transport.mock.calls[4][0]));
  expect(transport.mock.calls[4][1]?.headers).toMatchObject({ Authorization: "Bearer new-token" });
});

it.each(["missing", "malformed", "unavailable"] as const)("rejects %s payment evidence instead of treating the invoice as deleted or paid", async (failure) => {
  const invoice = () => Response.json({ Invoice: {
    Id: "invoice", SyncToken: "1", TotalAmt: 100, Balance: 0,
    LinkedTxn: [{ TxnType: "Payment", TxnId: "payment" }],
  } });
  const failedPayment = failure === "malformed"
    ? Response.json({ Payment: { ...payment("payment", 100), UnappliedAmt: 101 } })
    : new Response(null, { status: failure === "missing" ? 404 : 503 });
  const transport = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(invoice())
    .mockResolvedValueOnce(failedPayment)
    .mockResolvedValueOnce(invoice())
    .mockResolvedValueOnce(Response.json({ Payment: payment("payment", 100) }));
  const client = new QboOAuthClient({ clientId: "id", clientSecret: "secret", redirectUri: "https://example.test", apiBaseUrl: "https://example.test" }, transport);
  const cache = new Map();
  await expect(client.readInvoice("realm", "invoice", "token", cache))
    .rejects.toThrow("QuickBooks payment response was invalid");
  await expect(client.readInvoice("realm", "invoice", "token", cache))
    .resolves.toMatchObject({ ok: true, cashCollectedCents: 10000 });
  expect(transport).toHaveBeenCalledTimes(4);
});
