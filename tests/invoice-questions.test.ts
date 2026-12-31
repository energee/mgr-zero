// tests/invoice-questions.test.ts — Program 10 task 8: a portal buyer asks
// about an invoice (raise_invoice_question), the question lands on the sales
// Today list, Mark answered (resolve_invoice_question) clears it, and another
// customer never sees it.
import { beforeAll, describe, expect, it } from "vitest";
import { admin, asUser, makeBrewery, makeCustomerUser, makeStaffCtx, seedCustomer } from "./helpers";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import type { TodayItem } from "@/lib/commands/today";
import "@/lib/commands/all";

let b: { id: string }, sales: Ctx, warehouse: Ctx, buyer: Ctx, other: Ctx, invoiceId: string;

async function customerCtx(customerId: string, breweryId = b.id): Promise<Ctx> {
  const u = await makeCustomerUser(customerId);
  return { db: await asUser(u.email), userId: u.id, breweryId, roles: ["customer"], customerId };
}

beforeAll(async () => {
  b = await makeBrewery();
  [sales, warehouse] = await Promise.all([makeStaffCtx(b.id, "sales"), makeStaffCtx(b.id, "warehouse")]);
  const mine = await seedCustomer(b.id, { name: "Ridgeline" });
  const theirs = await seedCustomer(b.id, { name: "Other Bar" });
  [buyer, other] = await Promise.all([customerCtx(mine.customerId), customerCtx(theirs.customerId)]);
  invoiceId = (await admin.from("invoices").insert({ brewery_id: b.id, customer_id: mine.customerId, kind: "invoice" }).select().single()).data!.id;
});

describe("invoice questions", () => {
  it("a buyer raises one on their own invoice only, and a missing invoice reads the same as a foreign one", async () => {
    await expect(runCommand("raise_invoice_question", { invoiceId, body: "The Pils count looks short." }, other)).rejects.toThrow(/permission denied/);
    // enumeration: an id that matches nothing must not be distinguishable from someone else's
    await expect(runCommand("raise_invoice_question", { invoiceId: crypto.randomUUID(), body: "x" }, buyer)).rejects.toThrow(/permission denied/);
    const q = await runCommand("raise_invoice_question", { invoiceId, body: "The Pils count looks short." }, buyer) as { id: string; invoice_id: string };
    expect(q.invoice_id).toBe(invoiceId);
    await expect(runCommand("raise_invoice_question", { invoiceId, body: "x" }, sales)).rejects.toThrow(/permission denied/);
  });

  it("lands on the sales Today list and clears when marked answered", async () => {
    const before = await runCommand("get_today", {}, sales) as TodayItem[];
    const row = before.find((i) => i.reason === "invoice_question");
    expect(row).toMatchObject({ subjectType: "invoice", href: `/invoices/${invoiceId}` });
    expect((await runCommand("get_today", {}, warehouse) as TodayItem[]).some((i) => i.reason === "invoice_question")).toBe(false);

    const open = await runCommand("list_invoice_questions", {}, sales) as { id: string; answered_at: string | null; body: string }[];
    expect(open.map((q) => q.body)).toContain("The Pils count looks short.");
    await expect(runCommand("resolve_invoice_question", { questionId: open[0].id }, warehouse)).rejects.toThrow(/permission denied/);
    await runCommand("resolve_invoice_question", { questionId: open[0].id }, sales);
    expect((await runCommand("get_today", {}, sales) as TodayItem[]).some((i) => i.reason === "invoice_question")).toBe(false);
    expect((await runCommand("list_invoice_questions", { invoiceId }, sales) as { answered_at: string | null }[])[0].answered_at).not.toBeNull();
  });

  it.each(["admin", "sales"] as const)("a buyer cannot read the responder after %s marks their question answered", async (role) => {
    const staff = await makeStaffCtx(b.id, role);
    const question = await runCommand("raise_invoice_question", { invoiceId, body: "Can you check the price?" }, buyer) as { id: string };
    expect(await runCommand("list_invoice_questions", { invoiceId }, staff)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: question.id, answered_at: null }),
    ]));
    await runCommand("resolve_invoice_question", { questionId: question.id }, staff);
    const answered = await staff.db.from("invoice_questions").select("*").eq("id", question.id).single().throwOnError();
    expect(answered.data).toMatchObject({ answered_by: staff.userId, answered_at: expect.any(String) });
    const read = await buyer.db.from("invoice_questions").select("*").eq("invoice_id", invoiceId);
    expect(read.error).toBeNull();
    expect(read.data).toEqual([]);
  });

  it("two open questions on one invoice are two rows with their own identities", async () => {
    await runCommand("raise_invoice_question", { invoiceId, body: "And the delivery date?" }, buyer);
    await runCommand("raise_invoice_question", { invoiceId, body: "Is the deposit included?" }, buyer);
    const rows = (await runCommand("get_today", {}, sales) as TodayItem[]).filter((i) => i.reason === "invoice_question");
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.subjectId)).size).toBe(2);
    expect(rows.every((r) => r.href === `/invoices/${invoiceId}`)).toBe(true);
  });

  it("reports only the latest brewery day to buyers of the same account, not other customers", async () => {
    const coworker = await customerCtx(buyer.customerId!);
    const invoice = await admin.from("invoices").insert({ brewery_id: b.id, customer_id: buyer.customerId!, kind: "invoice" }).select("id").single().throwOnError();
    const id = invoice.data.id;
    const read = (ctx: Ctx) => runCommand("portal_invoice", { invoiceId: id }, ctx);
    expect(await read(coworker)).toMatchObject({ latestQuestionOn: null });
    for (const created_at of ["2026-12-26T02:30:00Z", "2026-12-22T10:00:00Z"]) {
      const q = await runCommand("raise_invoice_question", { invoiceId: id, body: "How can I pay?" }, buyer) as { id: string };
      await admin.from("invoice_questions").update({ created_at }).eq("id", q.id).throwOnError();
      await runCommand("resolve_invoice_question", { questionId: q.id }, sales);
    }
    const latest = await read(coworker);
    expect(latest).toMatchObject({ latestQuestionOn: "2026-12-25" });
    expect(JSON.stringify(latest)).not.toContain("How can I pay?");
    expect(await read(buyer)).toMatchObject({ latestQuestionOn: "2026-12-25" });
    await expect(read(other)).rejects.toMatchObject({ code: "not_found" });
  });

  it("projects only question dates for the buyer's account, not another customer or brewery", async () => {
    const foreignBrewery = await makeBrewery();
    const foreignCustomer = await seedCustomer(foreignBrewery.id, { name: "Foreign Bar" });
    const foreignBuyer = await customerCtx(foreignCustomer.customerId, foreignBrewery.id);
    const questions = [];
    for (const sender of [buyer, other, foreignBuyer]) {
      const invoice = await admin.from("invoices").insert({
        brewery_id: sender.breweryId, customer_id: sender.customerId!, kind: "invoice",
      }).select("id").single().throwOnError();
      const question = await runCommand("raise_invoice_question", {
        invoiceId: invoice.data.id, body: "Please check this invoice.",
      }, sender) as { id: string; invoice_id: string; customer_id: string; created_at: string };
      questions.push(question);
    }
    const [mine, ...foreign] = questions;
    await runCommand("resolve_invoice_question", { questionId: mine.id }, sales);
    const safe = { invoice_id: mine.invoice_id, customer_id: mine.customer_id, created_at: mine.created_at };
    const ids = questions.map((question) => question.invoice_id);
    const view = await buyer.db.from("portal_invoice_questions").select("*").in("invoice_id", ids).throwOnError();
    expect(view.data).toEqual([safe]);
    const all = await buyer.db.rpc("portal_invoice_question_rows").select("*").in("invoice_id", ids).throwOnError();
    expect(all.data).toEqual([safe]);
    const scoped = await buyer.db.rpc("portal_invoice_question_rows", { p_invoice: mine.invoice_id }).select("*").throwOnError();
    expect(scoped.data).toEqual([safe]);
    for (const id of [...foreign.map((question) => question.invoice_id), crypto.randomUUID()]) {
      const denied = await buyer.db.rpc("portal_invoice_question_rows", { p_invoice: id }).select("*").throwOnError();
      expect(denied.data).toEqual([]);
    }
    for (const ctx of [buyer, other, foreignBuyer]) {
      const base = await ctx.db.from("invoice_questions").select("*").eq("invoice_id", mine.invoice_id);
      expect(base.error).toBeNull();
      expect(base.data).toEqual([]);
    }
  });
});
