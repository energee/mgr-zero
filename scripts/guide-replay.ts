import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { z } from "zod";
import { excerpt } from "./dreaming/collect.mjs";
import { seal } from "./dreaming/triage.mjs";
import type { reviewGuide } from "./guide-accuracy";

const safePath = z.string().max(240).regex(/^(?:app|components|lib|tests|supabase\/migrations)\/[\w@./()[\]-]+\.(?:tsx?|sql)$/)
  .refine(path => !/\/\.|secret|token|credential|\/env[./]/i.test(path));
/** A changed guide line that is safe to retain or show before anyone has confirmed it. */
export const safeLine = z.string().max(2000).regex(/^[+-][^\p{Cc}]*$/u).refine(line => {
  // Apply Dreaming's sensitivity check without truncating a long guide sentence.
  if (/@|https?:\/\/|\b\d{3}[-. ]\d{3}[-. ]\d{4}\b/i.test(line)) return false;
  for (let i = 0; i < line.length; i += 180) {
    const part = line.slice(i, i + 240);
    if (excerpt(part) !== part) return false;
  }
  return true;
});
const claimSchema = z.object({
  id: z.number().int().positive(), path: z.enum(["content/docs/staff-guide.mdx", "content/docs/portal-guide.mdx"]),
  anchor: z.string().regex(/^[\w-]+$/).max(96).optional(), diff: z.array(safeLine).min(1).max(40).nullable(),
  checks: z.array(z.enum(["navigation", "behavior"])),
  risks: z.array(z.enum(["missing_data", "permissions", "configuration", "exception"])),
  missing: z.array(z.string().regex(/^[a-z _:]+$/).max(90)), sources: z.array(safePath),
  tests: z.array(z.object({ path: safePath, gap: z.string().regex(/^[a-z ]+$/).optional() })),
});
const replaySchema = z.object({ version: z.literal(1), revision: z.string().regex(/^[a-f0-9]{40}$/), claims: z.array(claimSchema).max(100) });
export type ReplayClaim = z.infer<typeof claimSchema>;

export function replayClaims(remaining: ReturnType<typeof reviewGuide>) {
  return remaining.flatMap(change => {
    if (!/^content\/docs\/(staff|portal)-guide\.mdx$/.test(change.path)) return [];
    const diff = change.diff.slice(1).filter(line => /^[+-]/.test(line));
    const sources = new Set([
      ...change.verifiedSources ?? [], ...change.rendererHints ?? [],
      ...(change.commandHints ?? []).flatMap(hint => hint.rpc ? [hint.path, hint.rpc.path] : [hint.path]),
      ...(change.readFirst ?? []).map(file => file.path),
    ]);
    // Never retain reviewer prose, answers, quotes, test contents or request data.
    const result = claimSchema.safeParse({
      id: change.id, path: change.path, anchor: change.anchor,
      diff: diff.length && diff.length <= 40 && diff.every(line => safeLine.safeParse(line).success) ? diff : null,
      checks: change.checks ?? [], risks: change.risks ?? [], missing: change.missing,
      sources: [...sources].filter(path => !path.startsWith("tests/") && safePath.safeParse(path).success),
      tests: change.relatedTests.filter(test => safePath.safeParse(test.path).success).map(({ path, gap }) => ({ path, gap })),
    });
    if (!result.success) throw new Error("Cannot sanitize guide replay metadata");
    return [result.data];
  });
}

export function saveReplay(remaining: ReturnType<typeof reviewGuide>, attempt: string, recipient: string) {
  const claims = replayClaims(remaining);
  if (!claims.length) return;
  const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const round = Number(attempt) + 1;
  seal({ version: 1, revision, claims }, recipient, join(process.env.RUNNER_TEMP!, `guide-replay-${round}.gpg`));
  console.log(`Guide replay round ${round}: ${claims.length} encrypted records, ${claims.filter(c => !c.diff).length} claims withheld.`);
}

export function selectReplay(input: string, id: number) {
  let record;
  try {
    record = replaySchema.safeParse(JSON.parse(input));
  } catch {
    throw new Error("Invalid guide replay");
  }
  if (!record.success) throw new Error("Invalid guide replay");
  const matches = record.data.claims.filter(claim => claim.id === id);
  if (matches.length !== 1 || !matches[0].diff) throw new Error("Claim missing, ambiguous or withheld");
  return { revision: record.data.revision, claim: { ...matches[0], diff: matches[0].diff } };
}
