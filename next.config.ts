import { existsSync } from "node:fs";
import type { NextConfig } from "next";
import { createMDX } from "fumadocs-mdx/next";

const nextConfig: NextConfig = {
  typescript: {
    tsconfigPath: process.env.NODE_ENV === "production" ? "tsconfig.build.json" : "tsconfig.json",
  },
  experimental: {
    // The icon set is one 6,000-line barrel; this keeps dev compiles from parsing it whole.
    optimizePackageImports: ["@hugeicons/core-free-icons"],
    // Reuse a restored cache, but don't create one if Vercel will discard it.
    turbopackFileSystemCacheForBuild:
      process.env.VERCEL_FORCE_NO_BUILD_CACHE_UPLOAD !== "1" || existsSync(".next/cache/turbopack"),
  },
  // The customer guides in content/docs are rendered at /docs/<name>. The
  // pre-Fumadocs URLs redirect there: the master guide was renamed to index,
  // so /docs/user-guide{,.html} needs its own destination. Names are matched
  // explicitly — a permanent redirect is browser-cached, so an open :guide
  // would cache /docs/anything.html onto a 404.
  redirects: async () => [
    // Old frame numbers were array positions, not stable record identifiers.
    { source: "/docs/screens", destination: "/docs", permanent: false },
    { source: "/docs/screens-explore", destination: "/docs", permanent: false },
    { source: "/screens/frame/:s", destination: "/docs", permanent: false },
    { source: "/packaging/repack", destination: "/packaging?repack=1", permanent: false },
    { source: "/transfers/new", destination: "/transfers?newTransfer=1", permanent: false },
    { source: "/catalog/skus", destination: "/catalog", permanent: false },
    { source: "/catalog/skus/new", destination: "/catalog", permanent: false },
    { source: "/guide", destination: "/docs", permanent: false },
    { source: "/docs/user-guide{.html}?", destination: "/docs", permanent: true },
    { source: "/docs/:guide(staff-guide|portal-guide).html", destination: "/docs/:guide", permanent: true },
    // #325 split the compliance registry: brewery licenses stand alone, brand
    // approvals moved onto the brand. Nothing in the app links here any more, so
    // this serves old bookmarks only — not permanent, because compliance is still
    // being restructured and a cached redirect would outlive the destination.
    { source: "/compliance/registry", destination: "/compliance/licenses", permanent: false },
  ],
  headers: async () => [{
    source: "/:path*",
    headers: [
      { key: "Content-Security-Policy", value: "frame-ancestors 'self'; object-src 'none'; base-uri 'self'" },
      { key: "X-Frame-Options", value: "SAMEORIGIN" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Permissions-Policy", value: "accelerometer=(), camera=(), display-capture=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()" },
    ],
  }, {
    // The global referrer policy is overwritten at the wire by this dedicated
    // broker rule, before a payment provider can receive a redirect.
    source: "/portal/invoices/:id/pay",
    headers: [{ key: "Referrer-Policy", value: "no-referrer" }],
  }],
};

export default createMDX()(nextConfig);
