// lib/mgr/beer-view.ts — view-model for the Beer landing (get_beer_overview).
import type { StaffRole } from "@/lib/commands/registry";
import { canOpen, navAbout } from "@/lib/mgr/nav";
import { plural } from "@/lib/mgr/plural";

export type BeerNavView = { key: string; title: string; detail: string; href?: string };

export type BeerViewModel = {
  navs: BeerNavView[];
  stock?: { key: string; title: string; detail: string; qty: string }[];
  stockEmpty?: string;
};

export type BeerOverview = {
  fgShortages: number;
  taproomBelowPar: number;
  /** Open tap intervals: kegs on tap now, guest kegs included. */
  openTaps: number;
  /** Open vessel occupancies: one per tank holding beer. */
  openOccupancies: number;
  kegsOut: number;
};

/** The live page and the inventory fixture both pass get_beer_overview's counts
 *  and the viewer's roles, which keep only the rows the sidebar offers them (#1513), plus Locations for Warehouse. */
export type BeerSnapshot = {
  overview: BeerOverview;
  roles: readonly StaffRole[];
};

export function toBeerViewProps(s: BeerSnapshot): BeerViewModel {
  const o = s.overview;
  const navs = [
    { key: "fg", title: "Finished goods", detail: `${plural(o.fgShortages, "shortage")} · Available by SKU`, href: "/inventory" },
    { key: "taproom", title: "Weekly count", detail: navAbout("Weekly count"), href: "/taproom" },
    { key: "replenishment", title: "Replenishment", detail: `${plural(o.taproomBelowPar, "SKU")} below par`, href: "/replenishment" },
    { key: "taps", title: "Tap board", detail: `${plural(o.openTaps, "keg")} on tap`, href: "/taproom/board" },
    { key: "variance", title: "Variance by brand", detail: navAbout("Variance by brand"), href: "/taproom/variance" },
    { key: "cellar", title: "Cellar", detail: `${plural(o.openOccupancies, "tank")} in use`, href: "/cellar" },
    // On a phone this row is the only way into Materials on hand, so it stays.
    { key: "materials", title: "Materials on hand", detail: "Stock on hand · cycle counts", href: "/materials" },
    { key: "kegs", title: "Keg fleet", detail: `${plural(o.kegsOut, "keg")} at customers`, href: "/kegs" },
    // Admin opens Locations from Settings (#1513), which Warehouse cannot.
    ...(s.roles.includes("admin") ? [] : [{ key: "locations", title: "Locations", detail: navAbout("Locations"), href: "/locations" }]),
  ];
  return { navs: navs.filter((n) => canOpen(s.roles, n.href)) };
}

/** One beer at one taproom, as get_beer_overview returns it to Taproom. `par` is null when none is set or the SKU is switched off. `onOrder` is 0 when none is on its way. */
export type TaproomStockRow = { skuId: string; locationId: string; sku: string; location: string; qty: number; par: number | null; onOrder: number };

export function taproomBeerView(stock: TaproomStockRow[]): BeerViewModel {
  return {
    navs: [
      { key: "count", title: "Weekly count", detail: navAbout("Weekly count"), href: "/taproom" },
      { key: "board", title: "Tap board", detail: navAbout("Tap board"), href: "/taproom/board" },
      { key: "variance", title: "Variance by brand", detail: navAbout("Variance by brand"), href: "/taproom/variance" },
    ],
    stock: stock.toSorted((a, b) => a.location.localeCompare(b.location) || a.sku.localeCompare(b.sku)).map(row => ({ key: `${row.skuId}:${row.locationId}`, title: row.sku, detail: row.location, qty: [`${row.qty} on hand`, row.par !== null && `par ${row.par}`, row.onOrder > 0 && `${row.onOrder} on the way`].filter(Boolean).join(" · ") })),
    stockEmpty: "No taproom stock recorded",
  };
}
