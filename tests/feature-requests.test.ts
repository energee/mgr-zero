// tests/feature-requests.test.ts — a Slack feature request becomes one public GitHub
// issue for the MGR team to triage. GitHub is stubbed; nothing leaves the machine.
import { afterEach, describe, expect, it, vi } from "vitest";
import { featureRequest, fileFeatureRequest } from "@/lib/agent/feature-requests";

const request = { title: "Several additions at once", detail: "Let the cellar additions page record several ingredients on one batch in one go." };

function github(answer: () => Response) {
  const fetcher = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => answer());
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("feature requests", () => {
  it("files a labelled issue whose text cannot render as markup, and returns its number", async () => {
    vi.stubEnv("GITHUB_FEATURE_TOKEN", "github-fixture");
    const fetcher = github(() => Response.json({ number: 4321 }, { status: 201 }));
    expect(await fileFeatureRequest(request)).toBe(4321);
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe("https://api.github.com/repos/energee/mgr-zero/issues");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer github-fixture");
    const issue = JSON.parse(init.body as string);
    expect(issue).toMatchObject({ title: "Feature request: Several additions at once", labels: ["enhancement", "needs review"] });
    expect(issue.body).toContain(`\`\`\`\n${request.detail}\n\`\`\``);
    expect(issue.body).toContain("unreviewed");
  });

  it("drops # from the title, which has no code fence to keep a reference from linking", async () => {
    vi.stubEnv("GITHUB_FEATURE_TOKEN", "github-fixture");
    const fetcher = github(() => Response.json({ number: 7 }, { status: 201 }));
    await fileFeatureRequest({ ...request, title: "Label for Mineral #7" });
    expect(JSON.parse(fetcher.mock.calls[0][1].body as string).title).toBe("Feature request: Label for Mineral 7");
  });

  it("refuses without a token before calling GitHub", async () => {
    const fetcher = github(() => Response.json({ number: 1 }, { status: 201 }));
    await expect(fileFeatureRequest(request)).rejects.toThrow(/not set up/);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    ["a server error", () => Response.json({ message: "boom" }, { status: 500 })],
    ["a refusal", () => Response.json({ message: "Validation Failed" }, { status: 422 })],
    ["an answer that names no issue", () => Response.json({}, { status: 201 })],
    ["an answer that is not JSON", () => new Response("<html>", { status: 201 })],
  ])("claims no issue when GitHub gives %s, and does not retry", async (_name, answer) => {
    vi.stubEnv("GITHUB_FEATURE_TOKEN", "github-fixture");
    const fetcher = github(answer);
    await expect(fileFeatureRequest(request)).rejects.toThrow(/did not confirm/);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each(["Ping @claude", "See https://example.test", "`code`", "*bold*", "<b>bold", "first\nsecond", "x".repeat(81)])("refuses the title %j", (title) => {
    expect(featureRequest.safeParse({ ...request, title }).success).toBe(false);
  });

  it("refuses an over-long detail and any field it does not name", () => {
    expect(featureRequest.safeParse({ ...request, detail: "x".repeat(401) }).success).toBe(false);
    expect(featureRequest.safeParse({ ...request, labels: ["Ready to Fix"] }).success).toBe(false);
    expect(featureRequest.safeParse(request).success).toBe(true);
  });
});
