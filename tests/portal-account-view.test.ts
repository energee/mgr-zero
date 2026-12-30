// tests/portal-account-view.test.ts — Account and Portal Me adapters plus
// HTML. Views own no sample data.
import { readFileSync } from "node:fs";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PortalAccountView } from "../components/mgr/views/portal-account";
import { PortalMeView } from "../components/mgr/views/portal-me";
import { portalAccountRidgeline, portalMeRidgeline } from "./fixtures/portal-account";
import { RIDGELINE } from "./fixtures/demo";
import { money } from "../lib/mgr/money";
import { toPortalAccountViewProps } from "../lib/mgr/portal-account-view";
import { toPortalMeViewProps } from "../lib/mgr/portal-me-view";

const htmlOf = (node: ReactNode) => renderToStaticMarkup(createElement("div", null, node));

describe("Account view", () => {
  it("maps get_portal_account through the adapter", () => {
    const model = toPortalAccountViewProps(portalAccountRidgeline);
    expect(model.customer).toBe(RIDGELINE.name);
    expect(model.shipTos.map((s) => [s.title, s.detail])).toEqual([
      ["Main ship-to", "Phoenixville, PA"],
      ["Dock ship-to", "Royersford, PA"],
    ]);
    expect(model.membership).toEqual({ title: "You · buyer", detail: "This login", trailing: "Active" });
    expect(model.deposits).toEqual([{
      key: "½ bbl",
      title: "Keg deposits held",
      detail: "38 × ½ bbl",
      amount: money(114000),
    }]);
    expect(model.info).toBe("Contact the brewery to change account details.");
  });

  it("names a foreign ship-to's country and never prints a missing part as null", () => {
    const model = toPortalAccountViewProps({ ...portalAccountRidgeline, shipTos: [{ id: "jp", label: "Main", country: "JP", city: null, state: null }] });
    expect(model.shipTos[0]?.detail).toBe("Japan");
  });

  it("distinguishes ship-tos down to the unit number and gives buyers a number to call", () => {
    const shipTos = [{ id: "m", label: "Main", country: "US", address1: "123 Bridge St", address2: "Unit 8", city: "Phoenixville", state: "PA", zip: "19460" }];
    const model = toPortalAccountViewProps({ ...portalAccountRidgeline, shipTos });
    const html = htmlOf(createElement(PortalAccountView, { model, breweryName: "Demo Brewing", breweryPhone: "6105550142" }));
    expect(html).toContain("123 Bridge St, Unit 8 · Phoenixville, PA 19460");
    expect(html).toContain("Demo Brewing. Call ");
    expect(html).toContain('href="tel:6105550142"');
  });

  it("prints a stored keg size the way staff read it", () => {
    const model = toPortalAccountViewProps({ ...portalAccountRidgeline, deposits: [{ kegSize: "half_bbl", kegsOnDeposit: 1, depositCents: 3000 }] });
    expect(model.deposits[0]?.detail).toBe("1 × ½ bbl");
  });

  it("omits keg-deposit rows when the snapshot has none", () => {
    const model = toPortalAccountViewProps({ ...portalAccountRidgeline, deposits: [] });
    expect(model.deposits).toEqual([]);
    const html = htmlOf(createElement(PortalAccountView, { model, breweryName: "Demo Brewing", breweryPhone: null }));
    expect(html).not.toContain("tel:");
    expect(html).toMatch(/Main ship-to/);
    expect(html).not.toMatch(/Keg deposits/);
  });

  it("renders Main ship-to and keg deposits from the adapter", () => {
    const html = htmlOf(createElement(PortalAccountView, { model: toPortalAccountViewProps(portalAccountRidgeline), breweryName: "Demo Brewing", breweryPhone: null }));
    expect(html).toMatch(/Main ship-to/);
    expect(html).toMatch(/Phoenixville, PA/);
    expect(html).toMatch(/Dock ship-to/);
    expect(html).toMatch(/Keg deposits/);
    expect(html).toMatch(/38 × ½ bbl/);
    expect(html).toContain(money(114000));
    expect(html).toContain(RIDGELINE.name);
    expect(html).not.toMatch(/→/);
  });
});

describe("Portal Me view", () => {
  it("maps email and account from the snapshot", () => {
    const model = toPortalMeViewProps(portalMeRidgeline);
    expect(model.email).toBe("jordan@ridgelinetap.com");
    expect(model.account).toBe(RIDGELINE.name);
  });

  it("renders Change password and Sign out", () => {
    const html = htmlOf(createElement(PortalMeView, { model: toPortalMeViewProps(portalMeRidgeline) }));
    expect(html).toMatch(/Signed in as/);
    expect(html).toMatch(/jordan@ridgelinetap.com/);
    expect(html).toMatch(/Change password/);
    expect(html).toMatch(/Sign out/);
    expect(html).toMatch(/bg-destructive/);
    expect(html).toContain(RIDGELINE.name);
    expect(html).not.toMatch(/→/);
  });

  it("a footer slot replaces the inventory buttons", () => {
    const html = htmlOf(createElement(PortalMeView, {
      model: toPortalMeViewProps(portalMeRidgeline),
      footer: "live footer",
    }));
    expect(html).toMatch(/live footer/);
    expect(html).not.toMatch(/Change password/);
    expect(html).not.toMatch(/Sign out/);
  });
});

describe("live Account", () => {


  it("the live Account page mounts PortalAccountView with no second E.* tree", () => {
    const src = readFileSync("app/(portal)/portal/account/page.tsx", "utf8");
    expect(src).toMatch(/<PortalAccountView\b/);
    expect(src).not.toMatch(/from "@\/components\/mgr\/e"/);
  });

  it("the live portal Me sheet mounts PortalMeView with the real actions", () => {
    const layout = readFileSync("app/(portal)/layout.tsx", "utf8");
    expect(layout).toMatch(/from "@\/components\/mgr\/views\/portal-me"/);
    expect(layout).toMatch(/toPortalMeViewProps/);
    expect(layout).toMatch(/<MeSheet[\s\S]*<PortalMeView\b/);
    expect(layout).not.toMatch(/signOut="outline"/);
    // The destructive variant is the solid pair itself (#1079), checked in theme-contrast.test.ts.
    expect(readFileSync("components/mgr/me-sheet.tsx", "utf8")).toMatch(/<Button type="submit" variant="destructive"[^>]*>Sign out<\/Button>/);
  });
});
