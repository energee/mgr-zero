// tests/auth-confirm.test.ts — the invitation email from link to joined, on real Auth: a mail
// scanner's requests change nothing (#2697), only the person's press spends the code, and a
// link opened again tells them where they stand (#2768). The code accepts the invitation, so it
// stays in an HttpOnly cookie: never in an address, a page or a form.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";

/** One browser's cookies. The GET route answers with its own; the pages and actions use these. */
const browser = vi.hoisted(() => ({ jar: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => browser.jar.has(name) ? { name, value: browser.jar.get(name)! } : undefined,
    getAll: () => [...browser.jar].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string) => { if (value) browser.jar.set(name, value); else browser.jar.delete(name); },
    delete: ({ name }: { name: string }) => { browser.jar.delete(name); },
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (path: string): never => { throw new Error(`redirect:${path}`); },
  unstable_rethrow: (error: unknown) => { throw error; },
}));

import { GET } from "@/app/(auth)/auth/confirm/route";
import AcceptPage from "@/app/(auth)/accept/page";
import InviteExpiredPage from "@/app/(auth)/invite-expired/page";
import { acceptInvite, openInvite } from "@/app/(auth)/actions";
import type { InviteAudience } from "@/lib/auth/invite";
import { runCommand } from "@/lib/commands/registry";
import type { CustomerInvitation, TeamMember } from "@/lib/commands/invites";
import { createServerClient } from "@/lib/supabase/server";
import "@/lib/commands/all";
import { admin, makeBrewery, makeStaff, makeStaffCtx, seedCustomer, sql } from "./helpers";

const mailpit = () => {
  const url = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!);
  url.port = String(Number(url.port) + 3);
  return url;
};

/** The link in the newest email to this address. */
async function inviteLink(email: string) {
  const url = mailpit();
  url.pathname = "/api/v1/search";
  url.searchParams.set("query", `to:${email}`);
  const mail = await fetch(url).then((response) => response.json());
  const message = await fetch(`${url.origin}/api/v1/message/${mail.messages[0].ID}`).then((response) => response.json());
  return new URL(message.HTML.match(/href="([^"]+)"/)[1].replaceAll("&amp;", "&"));
}

const page = async (query: { audience?: string; error?: string } = {}) => renderToStaticMarkup(await AcceptPage({ searchParams: Promise.resolve(query) }));

/** Request the emailed link, keep the cookie it sets, and draw the page it opens. Presses nothing. */
async function openLink(link: URL) {
  const response = await GET(new NextRequest(link));
  const target = new URL(response.headers.get("location")!);
  expect(target.pathname + target.search).toBe("/accept");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("set-cookie")).toMatch(/^mgr-invite=[^;]+; Path=\/accept; Expires=[^;]+; Max-Age=3600; HttpOnly; SameSite=lax$/);
  for (const { name, value } of response.cookies.getAll()) browser.jar.set(name, value);
  const html = await page();
  expect(html).not.toContain(link.searchParams.get("token_hash"));
  return html;
}

/** Press Accept invitation on a drawn page; answers where that goes. */
async function submit(html: string) {
  const form = new FormData();
  for (const [, name, value] of html.matchAll(/<input type="hidden" name="([^"]*)" value="([^"]*)"/g)) form.set(name, value);
  return destination(openInvite(form));
}
const press = async (link: URL) => submit(await openLink(link));

const destination = (result: Promise<unknown>) => result.then(
  () => { throw new Error("expected a redirect"); },
  (error: Error) => { if (!error.message.startsWith("redirect:")) throw error; return error.message.slice("redirect:".length); },
);
const acceptPage = (audience: InviteAudience) => AcceptPage({ searchParams: Promise.resolve({ audience }) });

async function join(audience: InviteAudience) {
  const form = new FormData();
  for (const [name, value] of Object.entries({ audience, name: "Casey Miller", password: "test-password-1" })) form.set(name, value);
  return destination(acceptInvite(form));
}

const signedInAs = async () => (await (await createServerClient()).auth.getUser()).data.user?.id;

describe("invitation email", () => {
  let ctx: Awaited<ReturnType<typeof makeStaffCtx>>, customerId: string;
  beforeAll(async () => {
    ctx = await makeStaffCtx((await makeBrewery()).id);
    ({ customerId } = await seedCustomer(ctx.breweryId));
  });
  beforeEach(() => { browser.jar = new Map(); });

  async function invite(audience: InviteAudience) {
    const email = `${crypto.randomUUID()}@test.local`;
    const { userId } = await (audience === "staff"
      ? runCommand("invite_staff", { email, role: "warehouse" }, ctx)
      : runCommand("invite_customer_user", { email, customerId }, ctx)) as { userId: string };
    /** Whether the inviter still sees this person as not joined. */
    const waiting = async () => audience === "staff"
      ? (await runCommand("list_team_members", {}, ctx) as TeamMember[]).some(member => member.userId === userId && member.invited)
      : (await runCommand("list_customer_invitations", { customerId }, ctx) as CustomerInvitation[]).some(row => row.userId === userId);
    return { email, userId, waiting, link: await inviteLink(email) };
  }

  it("keeps a late legacy Join name and never replaces an existing full_name on rollback", async () => {
    const { email, userId, link } = await invite("staff");
    expect(await press(link)).toBe("/accept?audience=staff");
    const db = await createServerClient();
    // The old app's Join payload, arriving after the one-time backfill.
    expect((await db.auth.updateUser({ password: "test-password-1", data: { name: " Casey Miller ", mgr_invite_accepted: true } })).error).toBeNull();
    const member = async () => (await runCommand("list_team_members", {}, ctx) as TeamMember[]).find(row => row.userId === userId);
    expect(await member()).toMatchObject({ name: `Casey Miller <${email}>`, invited: false });
    expect((await db.auth.getUser()).data.user?.user_metadata).not.toHaveProperty("full_name");

    expect((await db.auth.updateUser({ data: { full_name: "Casey Current" } })).error).toBeNull();
    expect((await db.auth.updateUser({ data: { name: "Old app rollback" } })).error).toBeNull();
    expect(await member()).toMatchObject({ name: `Casey Current <${email}>` });
    expect((await db.auth.getUser()).data.user?.user_metadata).toMatchObject({ full_name: "Casey Current", name: "Old app rollback" });
  });

  describe.each(["staff", "customer"] as const)("for a new %s", audience => {
    const home = audience === "staff" ? "/" : "/portal";

    it("survives a mail scanner that requests the link twice, then accepts one press (#2697)", async () => {
      const { email, userId, waiting, link } = await invite(audience);
      const before = sql(`select last_sign_in_at, email_confirmed_at, confirmation_token from auth.users where id = '${userId}'`);
      for (let request = 0; request < 2; request++) {
        const html = await openLink(link);
        expect(html).toContain("Accept invitation");
        // The page knows nothing about the person until they press.
        expect(html).not.toContain("Your name");
      }
      expect([...browser.jar.keys()]).toEqual(["mgr-invite"]);
      expect(sql(`select last_sign_in_at, email_confirmed_at, confirmation_token from auth.users where id = '${userId}'`)).toEqual(before);
      expect(await waiting()).toBe(true);

      expect(await press(link)).toBe(`/accept?audience=${audience}`);
      expect(browser.jar.has("mgr-invite")).toBe(false);
      expect(await signedInAs()).toBe(userId);
      const form = await page({ audience });
      expect(form).toContain("Your name");
      expect(form).toContain(email);
      expect(await join(audience)).toBe(home);
      expect(await waiting()).toBe(false);
    });

    it("takes a half-finished person back to Join, and a joined one home, in the same browser (#2768)", async () => {
      const { link } = await invite(audience);
      await press(link);
      expect(await press(link)).toBe(`/accept?audience=${audience}`);
      expect(renderToStaticMarkup(await acceptPage(audience))).toContain("Your name");
      // Back to the page the email opened, now that its code is used.
      expect(await page()).toContain("Your name");
      await join(audience);
      expect(await destination(page())).toBe(home);
      expect(await press(link)).toBe(`/accept?audience=${audience}`);
      expect(await destination(acceptPage(audience))).toBe(home);
      // Pressing Join twice is not an expired invitation either.
      expect(await join(audience)).toBe(`/accept?audience=${audience}`);
    });

    it("gives no access to a used link in another browser", async () => {
      const { link } = await invite(audience);
      await press(link);
      browser.jar = new Map();
      expect(await press(link)).toBe(`/invite-expired?audience=${audience}`);
      expect(browser.jar.size).toBe(0);
      expect(await destination(acceptPage(audience))).toBe(`/invite-expired?audience=${audience}`);
    });
  });

  it("can still be sent again after a scanner; only the newest email works", async () => {
    const { email, userId, waiting, link } = await invite("staff");
    await openLink(link);
    await runCommand("resend_staff_invite", { userId }, ctx);
    const newest = await inviteLink(email);
    expect(await press(link)).toBe("/invite-expired?audience=staff");
    expect(await waiting()).toBe(true);
    expect(await press(newest)).toBe("/accept?audience=staff");
  });

  it("gives no access once it has timed out, and stays listed for the inviter", async () => {
    const { userId, waiting, link } = await invite("staff");
    sql(`update auth.users set confirmation_sent_at = now() - interval '25 hours' where id = '${userId}'`);
    expect(await press(link)).toBe("/invite-expired?audience=staff");
    expect(browser.jar.size).toBe(0);
    expect(await waiting()).toBe(true);
  });

  it("gives no access once it is withdrawn", async () => {
    const { userId, link } = await invite("staff");
    await runCommand("revoke_staff", { userId }, ctx);
    await press(link);
    expect(await destination(acceptPage("staff"))).toBe("/invite-expired?audience=staff");
    expect(await join("staff")).toBe("/accept?audience=staff");
    expect((await admin.from("brewery_users").select("user_id").eq("user_id", userId)).data).toEqual([]);
    expect(sql(`select raw_user_meta_data->>'mgr_invite_accepted' is null from auth.users where id = '${userId}'`)).toEqual(["t"]);
  });

  it("never joins the account already signed in, and leaves it alone when the link is dead", async () => {
    const other = await makeStaff((await makeBrewery()).id);
    const signIn = async () => (await createServerClient()).auth.signInWithPassword({ email: other.email, password: "test-password-1" });
    const { userId, link } = await invite("staff");
    await signIn();
    // Pressing a live link signs in the invited person, not the one who was here.
    expect(await press(link)).toBe("/accept?audience=staff");
    expect(await signedInAs()).toBe(userId);
    browser.jar = new Map();
    await signIn();
    expect(await press(link)).toBe("/invite-expired?audience=staff");
    expect(await signedInAs()).toBe(other.id);
    expect(await join("staff")).toBe("/accept?audience=staff");
    expect((await admin.from("brewery_users").select("user_id").eq("user_id", other.id).eq("brewery_id", ctx.breweryId)).data).toEqual([]);
  });

  it("shows Invite expired for a dead link, not the MGR of someone else who joined here (#2768)", async () => {
    const [pat, sam] = [await invite("staff"), await invite("staff")];
    await press(pat.link);
    await join("staff");
    sql(`update auth.users set confirmation_sent_at = now() - interval '25 hours' where id = '${sam.userId}'`);
    expect(await press(sam.link)).toBe("/invite-expired?audience=staff");
    expect(await signedInAs()).toBe(pat.userId);
    // Pat's own used link still takes Pat home.
    expect(await press(pat.link)).toBe("/accept?audience=staff");
    expect(await destination(acceptPage("staff"))).toBe("/");
  });

  it.each(["staff", "customer"] as const)("keeps the %s invitation's pages when the button is pressed after the cookie's hour", async audience => {
    const [pat, sam] = [await invite(audience), await invite(audience)];
    const lapsed = async (link: URL) => { const html = await openLink(link); browser.jar.delete("mgr-invite"); return submit(html); };
    expect(await lapsed(sam.link)).toBe(`/invite-expired?audience=${audience}`);
    // Pressing twice sends the second press without the cookie the first one used up.
    const html = await openLink(pat.link);
    expect(await submit(html)).toBe(`/accept?audience=${audience}`);
    expect(await submit(html)).toBe(`/accept?audience=${audience}`);
    await join(audience);
    // Not Pat's home: Pat did not use this code.
    expect(await lapsed(sam.link)).toBe(`/invite-expired?audience=${audience}`);
    expect(await press(sam.link)).toBe(`/accept?audience=${audience}`);
    expect(await signedInAs()).toBe(sam.userId);
  });

  it("accepts the newest of two opened links, and says whose it is", async () => {
    const [first, second] = [await invite("staff"), await invite("customer")];
    await openLink(first.link);
    expect(await press(second.link)).toBe("/accept?audience=customer");
    expect(await signedInAs()).toBe(second.userId);
    expect(await page({ audience: "customer" })).toContain(second.email);
    expect(await first.waiting()).toBe(true);
    // Another link opened during Join does not take the form over.
    await openLink(first.link);
    expect(await page({ audience: "customer", error: "1" })).toContain("Your name");
  });

  it("opens Invite expired without a link or a session", async () => {
    expect(await destination(page())).toBe("/invite-expired");
    expect(await destination(openInvite(new FormData()))).toBe("/invite-expired");
  });

  it("clears the verified session for a wrong audience", async () => {
    const { link } = await invite("staff");
    link.searchParams.set("audience", "customer");
    expect(await press(link)).toBe("/invite-expired?audience=customer");
    expect(await signedInAs()).toBeUndefined();
  });

  it("answers a made-up code exactly like a real one, so the page reveals nothing", async () => {
    const { link } = await invite("staff");
    const invented = new URL(link);
    invented.searchParams.set("token_hash", "0".repeat(link.searchParams.get("token_hash")!.length));
    // The hidden digest only names the code that was opened.
    const visible = (html: string) => html.replace(/name="code" value="[0-9a-f]{64}"/, "");
    expect(visible(await openLink(invented))).toBe(visible(await openLink(link)));
    expect(await press(invented)).toBe("/invite-expired?audience=staff");
  });

  it("links a buyer's expired invitation to the portal's pages, and anyone else's to the staff's (#2768)", async () => {
    const html = async (query: { audience?: string }) => renderToStaticMarkup(createElement("div", null, await InviteExpiredPage({ searchParams: Promise.resolve(query) })));
    const buyer = await html({ audience: "customer" });
    expect(buyer).toContain('href="/portal/login"');
    expect(buyer).toContain('href="/reset?portal=1"');
    for (const query of [{}, { audience: "staff" }, { audience: "//evil.example" }]) {
      const staff = await html(query);
      expect(staff).toContain('href="/login"');
      expect(staff).toContain('href="/reset"');
    }
  });
});
