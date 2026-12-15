// #1299: the error card shows Next's digest so a report can be matched to the
// server log line instrumentation.ts writes, and never shows the error text.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { RouteError, claimAutoRetry } from "@/components/mgr/route-error";
import { onRequestError } from "@/instrumentation";

const render = (error: unknown) => renderToStaticMarkup(createElement(RouteError, { error, retry: () => {} }));

describe("route error reference (#1299)", () => {
  it("shows the digest as a reference, never the error message", () => {
    const html = render(Object.assign(new Error("brewery_users read failed: secret"), { digest: "4012345678" }));
    expect(html).toContain("Reference: 4012345678");
    expect(html).not.toContain("secret");
  });

  it("offers customer read recovery without revealing the server message", () => {
    const error = Object.assign(new Error("secret"), { digest: "4012345678" });
    const html = renderToStaticMarkup(createElement(RouteError, { error, retry: vi.fn(), customerListHref: "/customers?q=al" }));
    expect(html).toContain("Back to customers");
    expect(html).toContain("Try again");
    expect(html).toContain("4012345678");
    expect(html).not.toContain("secret");
    expect(render(error)).not.toContain("Back to customers");
  });

  it("shows no reference line when there is no digest", () => {
    expect(render(new Error("client render failed"))).not.toContain("Reference");
    expect(render("thrown string")).not.toContain("Reference");
    expect(render("thrown string")).not.toContain("thrown string");
  });

  it("logs one structured line with the digest and route, not the message", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await onRequestError(
      Object.assign(new Error("secret"), { digest: "4012345678" }),
      { path: "/", method: "GET", headers: {} },
      { routerKind: "App Router", routePath: "/(app)/page", routeType: "render", renderSource: "server-rendering", revalidateReason: undefined },
    );
    expect(log).toHaveBeenCalledTimes(1);
    const line = String(log.mock.calls[0].join(" "));
    expect(line).toContain('"digest":"4012345678"');
    expect(line).toContain('"routePath":"/(app)/page"');
    expect(line).not.toContain("secret");
    log.mockRestore();
  });

  it("retries a server error once, then not again for 30 s, so a lasting failure cannot loop", () => {
    expect(claimAutoRetry(1_000_000)).toBe(true);
    expect(claimAutoRetry(1_010_000)).toBe(false);
    expect(claimAutoRetry(1_030_001)).toBe(true);
  });
});
