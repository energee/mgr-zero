import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rules } from "../scripts/dreaming/catalog.mjs";
import { compare } from "../scripts/dreaming/agreement.mjs";
import { snapshot } from "../scripts/dreaming/corpus.mjs";
import { advance } from "../scripts/dreaming/ledger.mjs";
import { assess } from "../scripts/dreaming/gates.mjs";
import { citations, expand } from "../scripts/dreaming/citations.mjs";
import { collect } from "../scripts/dreaming/collect.mjs";

let cwd: string;
let head: string;
const source = "export const total = rows.reduce(add, 0);";
const guard = "export const bounded = false;";
const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (key.startsWith("GIT_")) delete env[key];
}

function git(...args: string[]) {
  return execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
}

function fixture() {
  const evidence = [{ path: "source.js", line: 1, quote: source }];
  return {
    plan: { head, date: "2026-12-16", targets: ["source.js"], inventory: ["source.js"], rule: "" },
    investigation: {
      version: 1, head, inspected: ["source.js"],
      findings: [{
        rule: "PER-001", concept: "repeated-total", paths: ["source.js"],
        title: "Total recalculated for each row", impact: "Rendering n rows repeats the same n-row sum n times.",
        expected: "Compute the aggregate once for the same row set.", evidence,
        fix: "Move the aggregate outside the row loop.", risk: "The aggregate must retain the same filter.",
        acceptance: "All rows retain their total and only one aggregate is evaluated.", sensitive: false,
      }],
    },
    verification: {
      version: 1, head, inspected: ["source.js"],
      verdicts: [{
        finding: 0, verdict: "confirmed", severity: "P3", confidence: "C3", sensitive: false,
        evidence: structuredClone(evidence),
        refutation: {
          attempt: "Check whether the caller bounds or caches the repeated aggregation.",
          outcome: "survives", reason: "The caller's bounded flag is false and the aggregate is not cached.",
          evidence: [{ path: "caller.js", line: 1, quote: guard }],
        },
      }],
    },
  };
}

function partitionFixture() {
  const grouped = fixture();
  const targets = ["source.js", "options.js"];
  const index = citations({ head, targets: [...targets, "caller.js"] }, cwd);
  const first = index.get("source.js:1");
  const second = index.get("options.js:1");
  const owner = index.get("caller.js:1");
  const context = index.get("source.js:2");
  const independent = index.get("options.js:2");
  const plan = { ...grouped.plan, targets, inventory: targets, blobs: {
    "source.js": head, "options.js": head,
  } };
  grouped.investigation.inspected = grouped.verification.inspected = targets;
  const candidate = grouped.investigation.findings[0];
  Object.assign(candidate, { rule: "DUP-005", paths: targets, evidence: [first, second, owner, context] });
  const review = grouped.verification.verdicts[0];
  review.evidence = [first, second, owner];
  review.refutation.evidence = [context, independent];
  const split = structuredClone(grouped);
  split.investigation.findings = [
    { ...candidate, paths: [first.path], evidence: [first, context, owner] },
    { ...candidate, paths: [second.path], evidence: [second, owner] },
  ];
  split.verification.verdicts = split.investigation.findings.map((finding, i) => ({
    ...structuredClone(review), finding: i, evidence: finding.evidence,
    refutation: { ...structuredClone(review.refutation), evidence: [independent] },
  }));
  return { plan, grouped, split, first, second, owner, context };
}

beforeAll(() => {
  cwd = mkdtempSync(join(tmpdir(), "dreaming-gates-"));
  git("init", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "core.hooksPath", "/dev/null");
  writeFileSync(join(cwd, "source.js"), `${source}\nexport const second = total;\n`);
  writeFileSync(join(cwd, "caller.js"), `${guard}\n`);
  const lists = ['const sizes = ["s","m","l","xl"];', 'const colors = ["red","blue","pink","green"];'];
  const lookup = 'const row = await db.from("stores").select("code").eq("id", id).single();\nconst code = row?.code?.trim();';
  writeFileSync(join(cwd, "options.js"), `${lists.join("\n")}\n`);
  writeFileSync(join(cwd, "sizes.js"), lists[0]);
  writeFileSync(join(cwd, "colors.js"), lists[1]);
  writeFileSync(join(cwd, "lookup.js"), `async function get(id) {\n${lookup}\nreturn code;\n}\nasync function search(id) {\n${lookup}\nreturn find(code);\n}`);
  symlinkSync("source.js", join(cwd, "link.js"));
  git("add", ".");
  git("commit", "-m", "fixture");
  head = git("rev-parse", "HEAD");
  writeFileSync(join(cwd, "source.js"), "changed worktree, not pinned source\n");
});

afterAll(() => rmSync(cwd, { recursive: true, force: true }));

describe("dreaming evidence gates", () => {
  it("resolves selected lines from Git, without granting C3 for repeated evidence", () => {
    const { plan, investigation, verification } = fixture();
    const index = citations({ head, targets: ["source.js", "caller.js"] }, cwd);
    const first = "source.js:1";
    const caller = "caller.js:1";
    const row = verification.verdicts[0];
    for (const [id, confidence] of [[first, "C2"], [caller, "C3"]]) {
      const primary = { ...investigation, findings: [{ ...investigation.findings[0], evidence: [first] }] };
      const review = { ...verification, verdicts: [{ ...row, evidence: [first], refutation: {
        attempt: row.refutation.attempt, reason: row.refutation.reason, evidence: [id],
      } }] };
      expand(index, primary, review);
      expect(assess(plan, primary, review, { cwd })[0].confidence).toBe(confidence);
    }
    expect(() => expand(index, { findings: [{ evidence: ["not-in-index"] }] }, verification)).toThrow(/Unknown calibration citation/);
    expect(() => expand(index, { findings: [] }, { verdicts: [{ ...row, evidence: [first],
      refutation: { ...row.refutation, outcome: "refuted", evidence: [caller] } }] })).toThrow(/second verdict/);
  });

  it("uses pinned source and accepts supporting caller evidence outside the inventory", () => {
    const input = fixture();
    const [finding] = assess(input.plan, input.investigation, input.verification, { cwd });
    expect(finding).toMatchObject({ rule: "PER-001", confidence: "C3", verdict: "confirmed", sensitive: false });
    expect(finding.id).toMatch(/^[a-f0-9]{64}$/);
    expect(finding.evidence).toEqual([{ path: "caller.js", line: 1 }, { path: "source.js", line: 1 }]);
    expect(finding.evidence.some((item: object) => "quote" in item)).toBe(false);
  });

  it("keeps identity stable across prose changes and evidence movement", () => {
    const input = fixture();
    const [first] = assess(input.plan, input.investigation, input.verification, { cwd });
    input.investigation.findings[0].title = "Different wording";
    input.investigation.findings[0].evidence = [{ path: "source.js", line: 2, quote: "export const second = total;" }];
    const [second] = assess(input.plan, input.investigation, input.verification, { cwd });
    expect(second.id).toBe(first.id);
    input.investigation.findings[0].concept = "different-domain-concept";
    expect(assess(input.plan, input.investigation, input.verification, { cwd })[0].id).not.toBe(first.id);
  });

  it("counts independently checked sites across rules without combining decisions or earning confirmations", () => {
    const input = fixture();
    const plan = { ...input.plan, blobs: { "source.js": head }, runNumber: 1 };
    const candidate = input.investigation.findings[0];
    const proof = input.verification.verdicts[0];
    const effect = { path: "source.js", line: 2, quote: "export const second = total;" };
    candidate.evidence.push(effect);
    proof.evidence.push(effect);
    const review = () => assess(plan, input.investigation, input.verification, { cwd });
    const left = review();
    candidate.rule = "CON-002";
    candidate.concept = "rounding";
    const right = review();
    const result = compare([[left, right]], plan);
    expect(result.stats).toMatchObject({ total: 1, both: 1, evidenceOnly: 1, aOnly: 0, bOnly: 0, contradictory: 1 });
    expect(result.findings.map(f => f.streak)).toEqual([0, 0]);
    expect(new Set(result.findings.map(f => f.id)).size).toBe(2);
    expect(compare([[left, []], [[], right]], plan).stats.both).toBe(0);
    expect(compare([[left, [...right, ...right]]], plan).stats.both).toBe(0);
    const refuted = { ...right[0], verdict: "refuted", confidence: "C0" };
    expect(compare([[left, [refuted]]], plan).stats.both).toBe(0);
    expect(compare([[[refuted], left]], plan).stats.both).toBe(0);
    expect(compare([[left, [...right, { ...refuted, id: "other", behaviorId: "other", rule: "CON-005" }]]], plan).stats.both).toBe(0);
    candidate.evidence.reverse();
    expect(compare([[left, review()]], plan).stats.both).toBe(0);
    candidate.evidence.reverse();
    proof.evidence.pop();
    proof.refutation.evidence.push(effect);
    expect(compare([[left, review()]], plan).stats.both).toBe(0);
  });

  it("matches renamed operations only with direct proof of the same operation and consequence", () => {
    const input = fixture();
    const plan = { ...input.plan, blobs: { "source.js": head }, runNumber: 1 };
    const candidate = input.investigation.findings[0];
    const proof = input.verification.verdicts[0];
    const effect = { path: "source.js", line: 2, quote: "export const second = total;" };
    candidate.evidence.push(effect);
    proof.evidence.push(effect);
    const review = () => assess(plan, input.investigation, input.verification, { cwd });
    const left = review();
    candidate.concept = "row-cost";
    candidate.evidence.push(...proof.refutation.evidence);
    const right = review();
    const result = compare([[left, right]], plan);
    expect(result.stats).toMatchObject({ total: 1, both: 1 });
    expect(result.findings[0].streak).toBe(0);
    expect(compare([[right, []]], { ...plan, runNumber: 2 }, result.comparison).stats.repeatability.repeated).toBe(1);
    proof.evidence.pop();
    proof.refutation.evidence.push(effect);
    expect(compare([[left, review()]], plan).stats.both).toBe(0);
    proof.evidence.push(effect);
    candidate.evidence.reverse();
    expect(compare([[left, review()]], plan).stats.both).toBe(0);
    candidate.evidence.reverse();
    input.investigation.findings.push({ ...candidate, concept: "another-cost" });
    input.verification.verdicts.push({ ...proof, finding: 1 });
    expect(compare([[left, review()]], plan).stats).toMatchObject({ both: 0, total: 3 });
  });
  it.each(["investigation", "verification"] as const)("rejects incomplete target inspection in %s", (artifact) => {
    const input = fixture();
    input[artifact].inspected = [];
    expect(() => assess(input.plan, input.investigation, input.verification, { cwd })).toThrow("did not inspect every target");
  });

  it.each(["investigation", "verification"] as const)("rejects missing or unknown %s fields", (artifact) => {
    const input = fixture();
    Object.assign(input[artifact], { extra: "untrusted" });
    expect(() => assess(input.plan, input.investigation, input.verification, { cwd })).toThrow("missing or unknown fields");
  });

  it.each(["candidate", "verdict", "refutation"])("independently checks %s evidence against Git", (which) => {
    const input = fixture();
    let evidence = input.investigation.findings[0].evidence;
    if (which === "verdict") evidence = input.verification.verdicts[0].evidence;
    if (which === "refutation") evidence = input.verification.verdicts[0].refutation.evidence;
    evidence[0].quote = "invented source";
    expect(() => assess(input.plan, input.investigation, input.verification, { cwd })).toThrow("does not match pinned source");
  });

  it.each(["../outside.js", "untracked.js", "link.js"])("rejects evidence in nonregular or unpinned path %s", (path) => {
    const input = fixture();
    input.verification.verdicts[0].evidence[0].path = path;
    expect(() => assess(input.plan, input.investigation, input.verification, { cwd })).toThrow("unpinned path");
  });

  it("rejects missing and duplicate verification rather than silently dropping candidates", () => {
    const input = fixture();
    input.verification.verdicts = [];
    expect(() => assess(input.plan, input.investigation, input.verification, { cwd })).toThrow("cover every finding");
    const duplicate = fixture();
    duplicate.investigation.findings.push({ ...duplicate.investigation.findings[0], concept: "another-total" });
    duplicate.verification.verdicts.push(structuredClone(duplicate.verification.verdicts[0]));
    expect(() => assess(duplicate.plan, duplicate.investigation, duplicate.verification, { cwd })).toThrow("duplicate verification");
  });

  it("rejects duplicate candidate identities", () => {
    const input = fixture();
    input.investigation.findings.push(structuredClone(input.investigation.findings[0]));
    expect(() => assess(input.plan, input.investigation, input.verification, { cwd })).toThrow("duplicate finding identity");
  });

  it("does not accept a decisive verdict without source-backed refutation", () => {
    const input = fixture();
    input.verification.verdicts[0].refutation.evidence = [];
    expect(() => assess(input.plan, input.investigation, input.verification, { cwd })).toThrow("refutation evidence");
  });

  it("rejects a verdict that conflicts with its refutation outcome", () => {
    const input = fixture();
    input.verification.verdicts[0].refutation.outcome = "refuted";
    expect(() => assess(input.plan, input.investigation, input.verification, { cwd })).toThrow("conflicts with refutation");
  });

  it.each([
    ["confirmed", "survives", "C3"], ["uncertain", "inconclusive", "C2"], ["refuted", "refuted", "C0"],
  ])("returns %s candidates but caps unsupported confidence", (verdict, outcome, expected) => {
    const input = fixture();
    Object.assign(input.verification.verdicts[0], { verdict, confidence: "C4" });
    input.verification.verdicts[0].refutation.outcome = outcome;
    expect(assess(input.plan, input.investigation, input.verification, { cwd })[0].confidence).toBe(expected);
  });

  it("caps repeated primary evidence at C2 despite a confident verifier", () => {
    const input = fixture();
    input.verification.verdicts[0].confidence = "C4";
    input.verification.verdicts[0].refutation.evidence = structuredClone(input.investigation.findings[0].evidence);
    expect(assess(input.plan, input.investigation, input.verification, { cwd })[0].confidence).toBe("C2");
  });

  it("allows an explicitly uncertain candidate without invented verifier evidence", () => {
    const input = fixture();
    Object.assign(input.verification.verdicts[0], { verdict: "uncertain", evidence: [] });
    Object.assign(input.verification.verdicts[0].refutation, { outcome: "inconclusive", evidence: [] });
    expect(assess(input.plan, input.investigation, input.verification, { cwd })[0].confidence).toBe("C2");
  });

  it.each([
    ["typed", 'const READ_ROLES: readonly Role[] = ["owner", "editor"];', "C2"],
    ["inline", 'if (!hasAnyRole(ctx.roles, ["owner", "editor"])) return;', "C2"],
    ["exclusion", 'if (onlyRoles(ctx.roles, ["guest"])) return;', "C2"],
    ["sql", "perform private.assert_staff(p_brewery, array['owner','editor']::public.staff_role[]);", "C2"],
    ["read", "perform private.assert_staff_read(p_brewery, ARRAY['owner','editor']);", "C2"],
    ["cast", "array['owner','editor']::public.staff_role[]", "C2"],
    ["unrelated default", "function f(roles: Role[], extra = []) {", "C3"],
  ])("distinguishes %s declarations when both copies and an independent caller are cited", (name, quote, confidence) => {
    const { plan, investigation, verification } = fixture();
    const dir = join(cwd, name);
    const targets = ["view", "export"];
    const commit = snapshot(dir, { view: `${quote}\n${guard}`, export: quote });
    const copies = targets.map(path => ({ path, line: 1, quote }));
    const envelope = { head: commit, inspected: targets };
    const candidate = { ...investigation.findings[0], rule: "DUP-002", paths: targets, evidence: copies };
    const verdict = verification.verdicts[0];
    verdict.evidence = copies;
    verdict.refutation.evidence = [{ path: "view", line: 2, quote: guard }];
    const [result] = assess({ ...plan, head: commit, targets, inventory: targets },
      { ...investigation, ...envelope, findings: [candidate] }, { ...verification, ...envelope }, { cwd: dir });
    expect(result.confidence).toBe(confidence);
  });

  it("requires both reviewers to cite a shared policy, not just matching access lists", () => {
    const input = fixture();
    const files = {
      "view.js": 'export const view = { roles: ["editor", "owner"] };',
      "export.js": 'export const exportRoles = ["editor", "owner"];\nexport const canExport = user => exportRoles.includes(user.role);',
      "other.js": 'export const READ_ROLES = ["editor", "owner"];',
      "policy.md": "Only viewers may export and all viewers may export.\nExports use the same record as the view.",
    };
    const dir = join(cwd, "access");
    const commit = snapshot(dir, files);
    const targets = Object.keys(files);
    const plan = { ...input.plan, head: commit, targets, inventory: targets };
    const lines = citations(plan, dir);
    const copies = [lines.get("view.js:1"), lines.get("export.js:1")];
    const policy = lines.get("policy.md:1");
    const extra = lines.get("policy.md:2");
    const thirdList = lines.get("other.js:1");
    const candidate = { ...input.investigation.findings[0], rule: "DUP-002", paths: ["view.js", "export.js"] };
    const verdict = input.verification.verdicts[0];
    const envelope = { version: 1, head: commit, inspected: targets };
    const rate = (evidence: typeof copies, checked: typeof copies) => assess(plan,
      { ...envelope, findings: [{ ...candidate, evidence }] },
      { ...envelope, verdicts: [{ ...verdict, evidence: checked, refutation: { ...verdict.refutation, evidence: [extra] } }] },
      { cwd: dir })[0].confidence;
    expect(rate(copies, copies)).toBe("C2");
    expect(rate([...copies, thirdList], [...copies, thirdList])).toBe("C2");
    expect(rate([...copies, policy], copies)).toBe("C2");
    expect(rate([...copies, policy], [copies[0], policy, lines.get("export.js:2")])).toBe("C2");
    expect(rate([...copies, policy], [...copies, policy])).toBe("C3");
  });

  it("rejects a combined verdict but accepts the two independently verified lists with different owners", () => {
    const input = fixture();
    const targets = ["options.js"];
    const plan = { ...collect({ profile: { extensions: [".js"], limit: 5 }, date: input.plan.date, head, cwd }), targets };
    input.investigation.inspected = input.verification.inspected = targets;
    const lines = citations({ head, targets: [...targets, "sizes.js", "colors.js"] }, cwd);
    const sizes = [lines.get("options.js:1"), lines.get("sizes.js:1")];
    const colors = [lines.get("options.js:2"), lines.get("colors.js:1")];
    const candidate = input.investigation.findings[0];
    const verdict = input.verification.verdicts[0];
    candidate.rule = "DUP-002";
    candidate.paths = ["options.js", "sizes.js", "colors.js"];
    candidate.evidence = verdict.evidence = [...sizes, ...colors];
    const check = () => assess(plan, input.investigation, input.verification, { cwd });
    expect(check).toThrow("DUP_COMBINED");
    candidate.paths = ["options.js", "sizes.js"];
    candidate.evidence = verdict.evidence = sizes;
    input.investigation.findings.push({ ...candidate, paths: ["options.js", "colors.js"], evidence: colors });
    input.verification.verdicts.push({ ...verdict, finding: 1, evidence: colors, severity: "P4" });
    const [first, second] = check();
    expect(first.id).not.toBe(second.id);
    expect([first.severity, second.severity]).toEqual(["P3", "P4"]);
  });

  it("matches overlapping list reports without inventing evidence or collapsing disjoint pairs", () => {
    const input = fixture();
    const candidate = input.investigation.findings[0];
    candidate.rule = "DUP-002";
    const paths = ["options.js", "sizes.js", "colors.js", "caller.js"];
    const lines = citations({ head, targets: paths }, cwd);
    const sites = paths.map(path => ({ path, line: 1, name: "literal-list" }));
    const group = { hash: "shared-list", functions: sites.slice(0, 2) };
    const plan = { ...input.plan, inventory: paths, targets: paths, evidence: { duplicates: [group] } };
    input.investigation.inspected = input.verification.inspected = paths;
    const check = (copies: string[]) => {
      candidate.paths = copies;
      candidate.evidence = input.verification.verdicts[0].evidence = copies.map(path => lines.get(`${path}:1`));
      return assess(plan, input.investigation, input.verification, { cwd })[0];
    };
    const pair = paths.slice(0, 2);
    const old = check(pair);
    group.functions = sites.slice(0, 3);
    const partial = check(pair);
    expect(partial.id).toBe(check(paths.slice(0, 3)).id);
    expect(partial.pairIds).toContain(old.id);
    expect(partial.paths).toEqual(pair);
    expect(partial.evidence.some((e: {path: string}) => e.path === "colors.js")).toBe(false);
    group.functions = sites;
    expect(check(pair).id).not.toBe(check(paths.slice(2)).id);
  });

  it("requires the query classification for repeated projections without changing a scoped review", () => {
    const input = fixture();
    const targets = ["lookup.js"];
    const plan = { ...collect({ profile: { extensions: [".js"], limit: 5 }, date: input.plan.date, head, cwd }), targets, rule: "" };
    const lines = citations({ head, targets }, cwd);
    input.investigation.inspected = input.verification.inspected = targets;
    const candidate = input.investigation.findings[0];
    candidate.paths = targets;
    candidate.evidence = input.verification.verdicts[0].evidence = [lines.get("lookup.js:2"), lines.get("lookup.js:7")];
    const check = () => assess(plan, input.investigation, input.verification, { cwd })[0];
    candidate.rule = "DUP-003";
    expect(check).toThrow("DUP_QUERY");
    plan.rule = "DUP-003";
    const scoped = check();
    expect(scoped.rule).toBe("DUP-003");
    plan.rule = "";
    candidate.rule = "DUP-004";
    expect(check()).toMatchObject({ id: scoped.id, rule: "DUP-004" });
  });

  it("matches renamed copies on pinned structure despite extra context and distinguishes different code", () => {
    const input = fixture();
    const candidate = input.investigation.findings[0];
    candidate.rule = "DUP-003";
    candidate.evidence.push({ path: "source.js", line: 2, quote: "export const second = total;" });
    const group = { hash: "original", functions: [{ path: "source.js", line: 1 }, { path: "source.js", line: 2 }] };
    const plan = { ...input.plan, evidence: { duplicates: [group] } };
    const id = () => assess(plan, input.investigation, input.verification, { cwd })[0].id;
    const first = id();
    candidate.rule = "DUP-004";
    candidate.concept = "alternate-name";
    candidate.evidence.reverse();
    candidate.evidence.push({ path: "caller.js", line: 1, quote: guard });
    expect(id()).toBe(first);
    group.hash = "different";
    expect(id()).not.toBe(first);
    plan.evidence.duplicates = [];
    const fallback = id();
    candidate.concept = "third-name";
    candidate.evidence.reverse();
    expect(id()).toBe(fallback);
  });

  it("matches only independently checked primary copies and does not credit an archived pair", () => {
    const input = fixture();
    const plan = { ...input.plan, blobs: { "source.js": head } };
    const c = input.investigation.findings[0];
    c.rule = "DUP-005";
    c.evidence.push({ path: "source.js", line: 2, quote: "export const second = total;" });
    input.verification.verdicts[0].evidence = [...c.evidence];
    const check = () => assess(plan, input.investigation, input.verification, { cwd });
    const a = check();
    c.concept = "other-name";
    c.evidence.reverse();
    const b = check();
    const historical = compare([[a, b]], plan);
    expect(historical.stats).toMatchObject({ total: 1, both: 1, persistence: [0, 0, 0] });
    const first = compare([[a, b]], { ...plan, runNumber: 1 }, historical.comparison);
    expect(first.findings[0].streak).toBe(1);
    const previous = { records: [{ id: a[0].sourceIds[0], status: "intentional", issue: 42, firstSeen: "2026-10-15" }], coverage: {} };
    const upgraded = advance(plan, first.findings, previous, {}, ["DUP-005"]);
    expect(upgraded.current).toMatchObject([{ issue: 42, status: "intentional", firstSeen: "2026-10-15" }]);
    expect(upgraded.eligible).toEqual([]);
    input.verification.verdicts[0].severity = "P2";
    expect(compare([[a, check()]], { ...plan, runNumber: 2 }).findings[0]).toMatchObject({ verdict: "uncertain", streak: 0 });
  });

  it("counts a shared discovery across duplicate rules but resets filing credit on classification changes", () => {
    const input = fixture();
    const plan = { ...input.plan, blobs: { "source.js": head } };
    const candidate = input.investigation.findings[0];
    candidate.evidence.push({ path: "source.js", line: 2, quote: "export const second = total;" });
    const verdict = input.verification.verdicts[0];
    verdict.evidence = [...candidate.evidence];
    const review = (rule: string, severity: string) => {
      candidate.rule = rule;
      verdict.severity = severity;
      return assess(plan, input.investigation, input.verification, { cwd });
    };
    const a = review("DUP-003", "P4");
    candidate.evidence.reverse();
    const b = review("DUP-005", "P3");
    const sameSeverity = review("DUP-003", "P3");
    // Pre-migration marker for DUP-003 on these two source.js lines.
    const legacyId = "db3f4c77547a0dd81705761a303a2ffb0479b323f83bc79af0fa407c371097c2";
    const previous = { records: [{ id: legacyId, issue: 37, status: "intentional" }], coverage: {} };
    const upgraded = advance(plan, [{ ...b[0], streak: 3 }], previous, {}, ["DUP-005"]);
    expect(upgraded.state.records).toMatchObject([{ id: b[0].id, issue: 37, status: "intentional" }]);
    expect(upgraded.eligible).toEqual([]);
    const first = compare([[b, b]], { ...plan, runNumber: 1 });
    const second = compare([[b, b]], { ...plan, runNumber: 2 }, first.comparison);
    expect(second.findings[0].streak).toBe(2);
    const third = { ...plan, runNumber: 3 };
    for (const pair of [[a, b], [b, a], [sameSeverity, b]]) {
      const result = compare([pair], third, second.comparison);
      expect(result.stats).toMatchObject({ total: 1, both: 1, contradictory: 1, persistence: [0, 0, 0] });
      expect(result.findings).toMatchObject([{ verdict: "uncertain", severity: "P3", confidence: "C2", streak: 0 }]);
      const prior = { records: [{ id: b[0].id, status: "verified" }], coverage: {} };
      const ledger = advance(plan, result.findings, prior, {}, ["DUP-003", "DUP-005"]);
      expect(ledger.eligible).toEqual([]);
      expect(ledger.current).toMatchObject([{ status: "observed", conflict: true }]);
      expect(compare([[b, b]], { ...plan, runNumber: 4 }, result.comparison).findings[0].streak).toBe(1);
    }
    expect(compare([[sameSeverity, sameSeverity]], third, second.comparison).findings[0].streak).toBe(1);
    verdict.evidence.pop();
    expect(compare([[a, review("DUP-005", "P3")]], third).stats).toMatchObject({ total: 2, both: 0 });
  });

  it("reconciles source-pinned grouped and split findings without inventing direct verifier proof", () => {
    const { plan, grouped, split, first, second, owner, context } = partitionFixture();
    const a = assess(plan, grouped.investigation, grouped.verification, { cwd });
    const b = assess(plan, split.investigation, split.verification, { cwd });
    const location = ({ path, line }: { path: string; line: number }) => ({ path, line });
    expect(a[0].duplicateProof).toEqual({
      sites: [first, second, owner, context].map(location),
      checked: [first, second, owner].map(location),
    });
    expect(JSON.stringify(a[0].duplicateProof)).not.toContain("quote");
    const result = compare([[a, b]], { ...plan, runNumber: 50 });
    expect(result.stats).toMatchObject({ total: 2, both: 2, contradictory: 0, persistence: [0, 0, 0] });
    expect(result.findings.map(f => f.id)).toEqual(b.map((f: { id: string }) => f.id));
    expect(result.findings).toMatchObject([
      { paths: ["source.js"], verdict: "confirmed", confidence: "C3", streak: 0 },
      { paths: ["options.js"], verdict: "confirmed", confidence: "C3", streak: 0 },
    ]);
    expect(result.findings[0].duplicateProof.checked).not.toContainEqual(location(context));
    expect(b[0].checkedCopies).toBe(true);
    expect(result.findings[0]).not.toHaveProperty("checkedCopies");
    expect(result.findings[1].evidence).not.toContainEqual(expect.objectContaining({ path: "source.js" }));
    expect(result.findings.flatMap(f => f.sourceIds ?? [])).not.toContain(a[0].id);
  });

  it.each(["owner", "affected site"])("does not use refutation-only %s citations to reconcile a partition", which => {
    const { plan, grouped, split, first, owner, context } = partitionFixture();
    const omitted = which === "owner" ? owner : first;
    const review = grouped.verification.verdicts[0];
    review.evidence = review.evidence.filter(e => e.path !== omitted.path || e.line !== omitted.line);
    review.refutation.evidence.push(omitted);
    // Decisive verification can inspect another line in an affected file, but
    // that context is not independent proof of the primary repeated site.
    if (which === "affected site") review.evidence.push(context);
    const a = assess(plan, grouped.investigation, grouped.verification, { cwd });
    const b = assess(plan, split.investigation, split.verification, { cwd });
    expect(a[0].evidence).toContainEqual({ path: omitted.path, line: omitted.line });
    expect(compare([[a, b]], plan).stats).toMatchObject({ total: 3, both: 0 });
  });

  it("rejects model-supplied partition provenance instead of trusting it", () => {
    const { plan, grouped } = partitionFixture();
    Object.assign(grouped.investigation.findings[0], { duplicateProof: { sites: [], checked: [] } });
    expect(() => assess(plan, grouped.investigation, grouped.verification, { cwd })).toThrow("missing or unknown fields");
  });

  it("preserves issue decisions across line shifts but distinguishes repeated identical sites", () => {
    const check = (dir: string, offset: number, pair: number) => {
      const input = fixture();
      const text = `${source}\nexport const second = total;\n`;
      const revision = snapshot(dir, { "source.js": "\n".repeat(offset) + text.repeat(2), "caller.js": guard });
      input.plan.head = input.investigation.head = input.verification.head = revision;
      const candidate = input.investigation.findings[0];
      candidate.rule = "DUP-003";
      candidate.evidence = input.verification.verdicts[0].evidence = text.trim().split("\n")
        .map((quote, i) => ({ path: "source.js", line: offset + 2 * pair + i + 1, quote }));
      return assess(input.plan, input.investigation, input.verification, { cwd: dir })[0];
    };
    const original = check(join(cwd, "original"), 0, 0);
    const shifted = check(join(cwd, "shifted"), 3, 0);
    const other = check(join(cwd, "other"), 0, 1);
    expect(other.id).not.toBe(original.id);
    const previous = { records: [{ id: original.id, status: "intentional", issue: 31 }], coverage: {} };
    const plan = { ...fixture().plan, blobs: { "source.js": head } };
    const next = advance(plan, [{ ...shifted, streak: 3 }], previous, {}, ["DUP-003"]);
    expect(next.eligible).toEqual([]);
    expect(next.current).toMatchObject([{ status: "intentional", issue: 31 }]);
  });

  it("refuses ambiguous duplicate matches and keeps a sensitive sibling private", () => {
    const input = fixture();
    const paths = ["lookup.js"];
    const plan = { ...input.plan, targets: paths, inventory: paths, blobs: { "lookup.js": head } };
    input.investigation.inspected = input.verification.inspected = paths;
    const lines = citations({ head, targets: paths }, cwd);
    const at = (n: number) => lines.get(`lookup.js:${n}`);
    const candidate = input.investigation.findings[0];
    candidate.rule = "DUP-003";
    candidate.paths = paths;
    candidate.evidence = [at(2), at(7)];
    const verdict = input.verification.verdicts[0];
    verdict.evidence = [...candidate.evidence];
    const check = () => assess(plan, input.investigation, input.verification, { cwd });
    const single = check();
    candidate.evidence = [at(2), at(7), at(1)];
    input.investigation.findings.push({ ...candidate, concept: "second", evidence: [at(2), at(7), at(6)] });
    input.verification.verdicts.push({ ...verdict, finding: 1 });
    expect(compare([[single, check()]], plan).stats).toMatchObject({ total: 3, both: 0 });
    verdict.sensitive = true;
    expect(check().map((f: { sensitive: boolean }) => f.sensitive)).toEqual([true, true]);
  });

  it("keeps both in-pass classifications for agreement and withholds a sensitive sibling", () => {
    const input = fixture();
    const candidate = input.investigation.findings[0];
    candidate.rule = "DUP-002";
    candidate.evidence.push({ path: "source.js", line: 2, quote: "export const second = total;" });
    input.investigation.findings.push({ ...candidate, rule: "DUP-004", concept: "other-name" });
    input.verification.verdicts.push({ ...input.verification.verdicts[0], finding: 1 });
    const group = { hash: "source", functions: [{ path: "source.js", line: 1 }, { path: "source.js", line: 2 }] };
    const plan = { ...input.plan, evidence: { duplicates: [group] } };
    const read = () => assess(plan, input.investigation, input.verification, { cwd });
    const [first, second] = read();
    expect(first.id).toBe(second.id);
    expect([first.rule, second.rule]).toEqual(["DUP-002", "DUP-004"]);
    input.verification.verdicts[1].sensitive = true;
    expect(read()).toMatchObject([{ sensitive: true }, { sensitive: true }]);
  });

  it("allows neutral duplicate-review comparisons without weakening sensitive claims or evidence", () => {
    const input = fixture();
    const candidate = input.investigation.findings[0];
    candidate.rule = "DUP-003";
    candidate.evidence.push({ path: "source.js", line: 2, quote: "export const second = total;" });
    const review = input.verification.verdicts[0];
    const privateReview = () => assess(input.plan, input.investigation, input.verification, { cwd })[0].sensitive;
    review.refutation.attempt = "Check different normalization, different authorization, or a different contract.";
    for (const reason of ["There is no authorization difference.", "RLS applies either way.", "Tenant scoping comes from RLS."]) {
      review.refutation.reason = reason;
      expect(privateReview()).toBe(false);
    }
    for (const reason of ["RLS is off.", "Same authorization but leaks records.", "RLS applies to both but is bypassed.",
      "Tenant scoping comes from RLS in a.ts, but b.ts runs as the admin client so other breweries' rows are returned.",
      "Authorization is incomplete.", "Same authorization; private key exposed."]) {
      review.refutation.reason = reason;
      expect(privateReview()).toBe(true);
    }
    review.refutation.reason = "RLS applies equally.";
    review.sensitive = true;
    expect(privateReview()).toBe(true);
    review.sensitive = false;
    candidate.impact = "Missing authorization exposes customer records.";
    expect(privateReview()).toBe(true);
  });

  it("flags security candidates even if both models say nonsensitive", () => {
    const input = fixture();
    input.investigation.findings[0].impact = "The authorization boundary exposes another tenant's records.";
    expect(assess(input.plan, input.investigation, input.verification, { cwd })[0].sensitive).toBe(true);
  });

  it("does not treat author or authoritative as authorization concerns", () => {
    const input = fixture();
    input.investigation.findings[0].expected = "Use the author's authoritative total.";
    expect(assess(input.plan, input.investigation, input.verification, { cwd })[0].sensitive).toBe(false);
  });

  it("rejects oversized prose and non-string rule IDs", () => {
    const input = fixture();
    input.investigation.findings[0].title = "x".repeat(8001);
    expect(() => assess(input.plan, input.investigation, input.verification, { cwd })).toThrow("8000");
    const invalidRule = fixture();
    Object.assign(invalidRule.investigation.findings[0], { rule: ["PER-001"] });
    expect(() => assess(invalidRule.plan, invalidRule.investigation, invalidRule.verification, { cwd })).toThrow("rule is unknown");
  });

  it("enforces a requested rule and distinct duplication evidence", () => {
    const input = fixture();
    input.plan.rule = "CON-001";
    expect(() => assess(input.plan, input.investigation, input.verification, { cwd })).toThrow("outside the requested rule");
    input.plan.rule = "";
    input.investigation.findings[0].rule = "DUP-003";
    expect(() => assess(input.plan, input.investigation, input.verification, { cwd })).toThrow("sufficient source evidence");
    input.investigation.findings[0].evidence.push({ path: "source.js", line: 2, quote: "export const second = total;" });
    expect(assess(input.plan, input.investigation, input.verification, { cwd })[0].rule).toBe("DUP-003");
  });

  it("accepts a complete clean inspection", () => {
    const input = fixture();
    input.investigation.findings = [];
    input.verification.verdicts = [];
    expect(assess(input.plan, input.investigation, input.verification, { cwd })).toEqual([]);
  });

  it("exposes individually versioned rules with fixed catalog identity", () => {
    expect(rules["DUP-008"]).toMatchObject({ id: "DUP-008", version: 1 });
    expect(rules["CON-009"]).toMatchObject({ id: "CON-009", version: 1 });
    expect(rules["ARC-008"]).toMatchObject({ id: "ARC-008", version: 1 });
  });
});
