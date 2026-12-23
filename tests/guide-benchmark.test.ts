import { expect, it } from "vitest";
import { promotionGate, scoreGuideCases } from "../scripts/guide-benchmark";
import { replayClaims, selectReplay } from "../scripts/guide-replay";

it("counts missed errors and false corrections separately and keeps incomplete cases in the denominator", () => {
  const score = scoreGuideCases([
    { name: "settings", expected: "incorrect", actual: "incorrect" },
    { name: "settings", expected: "accurate", actual: "incorrect" },
    { name: "menu", expected: "incorrect", actual: "accurate" },
    { name: "menu", expected: "accurate", actual: "accurate" },
    { name: "account", expected: "incorrect", actual: "unresolved" },
    { name: "account", expected: "accurate", actual: "unresolved" },
    { name: "kegs", expected: "incorrect", actual: "accurate" },
    { name: "kegs", expected: "accurate", actual: "accurate" },
  ]);
  expect(score).toEqual({ correct: 3, total: 8, caught: 1, accepted: 2, unsafe: 2, falseCorrections: 1, unresolved: 2 });
});

function comparison() {
  const results = ["settings", "kegs", "menu", "account"].flatMap(name =>
    (["incorrect", "accurate"] as const).map(expected => ({ name, expected, actual: expected as "incorrect" | "accurate" | "unresolved" })));
  const opus = { results, elapsedMs: 900, calls: 3, costUsd: 1 as number | null };
  const sonnet = structuredClone(opus);
  sonnet.results[0].actual = "unresolved";
  sonnet.elapsedMs = 1000;
  return { sonnet, opus };
}

it("requires complete paired repeats, strict improvement and no trade of safety for speed", () => {
  const pairs = [comparison(), comparison(), comparison()];
  expect(promotionGate(pairs.slice(1)).promote).toBe(false);
  expect(promotionGate(pairs)).toMatchObject({ promote: true, sonnet: { correct: 21, unresolved: 3 }, opus: { correct: 24, unsafe: 0 } });
  pairs[0].opus.results[0].actual = "accurate";
  expect(promotionGate(pairs).promote).toBe(false);
  pairs[0] = comparison();
  pairs[0].opus.results[0] = pairs[0].opus.results[1];
  expect(promotionGate(pairs).promote).toBe(false);
  expect(promotionGate(pairs.map(({ sonnet }) => ({ sonnet, opus: sonnet }))).promote).toBe(false);
});

it("does not promote with missing usage, increased cost or increased elapsed time", () => {
  for (const delta of [{ costUsd: null }, { costUsd: 1.01 }, { elapsedMs: 1300 }]) {
    const pair = comparison();
    Object.assign(pair.opus, delta);
    expect(promotionGate([pair, comparison(), comparison()]).promote).toBe(false);
  }
});

it("retains only the selected safe claim and diagnostic paths, not reviewer answers or secrets", () => {
  const change = {
    id: 12, path: "content/docs/staff-guide.mdx", diff: ["@@ -1 +2 @@ private heading", "+Only admins may retry sync."],
    missing: ["test relevance not established"], verifiedSources: ["lib/settings.ts", "../outside", "lib/tokens.ts"],
    relatedTests: [{ path: "tests/settings.test.ts", gap: "missing assessment" as const }],
    pendingDecision: { sources: [], correction: "private model correction" },
    readFirst: [{ path: "app/settings.tsx", lines: [{ ref: "C12-ui1", line: 2, text: "private source" }] }],
  };
  const claims = replayClaims([change, { ...change, id: 13, diff: ["@@ -1 +2 @@", "+Use a@b.invalid and password abc"] }]);
  const record = JSON.stringify({ version: 1, revision: "a".repeat(40), claims });
  expect(record).not.toMatch(/private|outside|tokens|password|@b/);
  expect(selectReplay(record, 12).claim).toMatchObject({
    diff: ["+Only admins may retry sync."], sources: ["lib/settings.ts", "app/settings.tsx"],
    tests: [{ path: "tests/settings.test.ts", gap: "missing assessment" }],
  });
  expect(() => selectReplay(record, 13)).toThrow("withheld");
  expect(() => selectReplay(record.replace("lib/settings.ts", "lib/../escape.ts"), 12)).toThrow("Invalid guide replay");
  expect(() => selectReplay("private malformed data", 12)).toThrow("Invalid guide replay");
});
