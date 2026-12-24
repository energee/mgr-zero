import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { rules } from "./catalog.mjs";

// Earlier ledgers and issue markers keyed each verified pair by its duplicate rule.
const copyRules = Object.keys(rules).filter(id => id.startsWith("DUP-") && rules[id].minimumEvidence === 2);

function requireValue(condition, message) {
  if (!condition) throw new Error(`Dreaming gate: ${message}`);
}

function object(value, keys, label) {
  requireValue(value !== null && typeof value === "object" && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype, `${label} must be a JSON object`);
  requireValue(Object.keys(value).length === keys.length
    && keys.every((key) => Object.hasOwn(value, key)), `${label} has missing or unknown fields`);
}

function text(value, label) {
  requireValue(typeof value === "string" && value.trim().length > 0 && value.length <= 8000, `${label} must be nonempty text of at most 8000 characters`);
}

function list(value, label) {
  requireValue(Array.isArray(value), `${label} must be an array`);
}

function paths(value, allowed, label) {
  list(value, label);
  requireValue(new Set(value).size === value.length, `${label} contains duplicates`);
  for (const path of value) {
    requireValue(typeof path === "string" && allowed.has(path), `${label} contains an unpinned path`);
  }
}

const sensitivePattern = /(?:\b(?:auth|authentication|authorization|permissions?|credentials?|secrets?|tokens?|passwords?|security|privacy|injection|vulnerabilit(?:y|ies)|RLS)\b|(?:^|[\/_-])(?:auth|credentials?|secrets?|tokens?|passwords?)(?=[\/_.-])|(?:private|api|service)[-_ ]?key|row[- ]level|(?:cross[- ]tenant|tenant[- ](?:isolation|escape)|personal[- ]data|privilege[- ]escalation)|BEGIN [A-Z ]*PRIVATE KEY|\b(?:gh[pousr]_[A-Za-z0-9]{20,}|AKIA[A-Z0-9]{16})\b)/i;

const harmPattern = /\b(?:bypass\w*|leak\w*|expos\w*|unauthori[sz]\w*|escala\w*|missing|disabled?|denied|unsafe|breach\w*|broken|weaken\w*|fail\w*|vulnerab\w*|circumvent\w*)\b/i;

export function riskClaims(candidate, review) {
  const { attempt, reason } = review.refutation;
  return [candidate.concept, candidate.title, candidate.impact, candidate.expected, candidate.fix,
    candidate.risk, candidate.acceptance, attempt, reason].map(text =>
    sensitivePattern.test(text) || harmPattern.test(text) ? text : null);
}

// A verifier may explain why two implementations have equivalent access rules.
// Keep the full screen for claims, paths, source quotes and any indication of harm.
function restrictedContent(finding, verdict) {
  if (!finding.rule.startsWith("DUP-")) return sensitivePattern.test(JSON.stringify([finding, verdict]));
  const { attempt, reason, ...proof } = verdict.refutation;
  const explanation = `${attempt} ${reason}`;
  if (/\b(?:authorization|RLS)\b/i.test(explanation) && harmPattern.test(explanation)) return true;
  // Require a complete equivalence clause. A prefix before a qualification
  // ("RLS in A, but B ...") is not an assertion of equivalence.
  const neutral = /\b(?:(?:same|identical|equivalent) authorization|no authorization difference|RLS applies (?:equally|either way|to both)(?:, and the lookup is identical)?|(?:scoping|isolation) comes from RLS(?: rather than a per-caller filter)?)(?=\.(?:\s|$)|$)/gi;
  return sensitivePattern.test(JSON.stringify([finding, { ...verdict, refutation: proof },
    attempt.replace(/\bdifferent authorization(?=,| or )/gi, "").replace(neutral, ""), reason.replace(neutral, "")]));
}

// Recognize the declaration or guard, not particular role names.
function permissionList(quote) {
  return /(?:roles?|permissions?)["']?\s*(?::\s*\[|(?::[^=;{}(),]+)?=\s*\[)/i.test(quote)
    || /\b(?:hasAnyRole|onlyRoles|hasAnyPermission|hasPermission)\s*\([^;]*,\s*\[/i.test(quote)
    || /\b(?:assert_staff(?:_read)?|lock_staff_permission|has_staff_role)\s*\([^;]*\barray\s*\[/i.test(quote)
    || /\barray\s*\[.*\]\s*::\s*[\w.]*(?:role|permission)\s*\[\]/i.test(quote);
}

// Prefer the actual repeated implementation. A reviewer may cite extra guards or
// call sites, or give the same source a different name on the next run.
function duplicateAnchor(finding, plan) {
  const matches = [];
  const lists = [];
  for (const group of plan.evidence?.duplicates ?? []) {
    // The publisher has the whole matrix; use only this review's leads.
    if (!group.functions.some(site => plan.targets.includes(site.path))) continue;
    const hits = finding.evidence.filter(e => group.functions.some(site =>
      e.path === site.path && e.line === site.line));
    if (hits.length < 2) continue;
    // Check before requiring a complete path match: combined lists often have
    // different owners. Lists starting on the same line cannot be distinguished.
    if (group.functions[0].name === "literal-list") {
      requireValue(lists.every(other => other.some(site => hits.includes(site))),
        "DUP_COMBINED: report each repeated list separately");
      lists.push(hits);
    }
    if (!plan.rule && group.functions[0].rule === "DUP-004") {
      requireValue(!["DUP-001", "DUP-003"].includes(finding.rule),
        "DUP_QUERY: classify repeated projections as DUP-004");
    }
    if (finding.paths.every(path => hits.some(e => e.path === path))) {
      // Any two pairs from three sites share a copy. Four sites can describe
      // disjoint obligations, so keep the cited paths in that case.
      const trio = group.functions.length === 3 && group.functions[0].name === "literal-list";
      const sites = trio ? group.functions : hits;
      matches.push({ hash: group.hash, paths: [...new Set(sites.map(site => site.path))].sort(), trio });
    }
  }
  if (matches.length === 1) return matches[0];
  const sites = finding.evidence.filter(e => finding.paths.includes(e.path) && e.quote.trim().length >= 12);
  if (sites.length < Math.min(2, rules[finding.rule].minimumEvidence)) return finding.concept;
  return { sites, legacy: ["source", sites.map(e => JSON.stringify([e.path, e.quote.trim()])).sort()] };
}

export const outcomes = Object.freeze({ confirmed: "survives", refuted: "refuted", uncertain: "inconclusive" });

export function trackedFiles(head, cwd) {
  const tree = execFileSync("git", ["--no-replace-objects", "ls-tree", "-rz", head], {
    cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
  });
  return new Set(tree.split("\0").filter((entry) => /^100(?:644|755) blob /.test(entry))
    .map((entry) => entry.slice(entry.indexOf("\t") + 1)));
}

/** Validate both untrusted model artifacts against immutable source, then rate every candidate. */
export function assess(plan, investigation, verification, { cwd = process.cwd(), onMissingProof } = {}) {
  requireValue(plan && typeof plan === "object", "plan must be an object");
  requireValue(typeof plan.head === "string" && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(plan.head), "plan.head must be a full commit hash");
  const git = (...args) => execFileSync("git", ["--no-replace-objects", ...args], {
    cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
  });
  requireValue(git("rev-parse", "--verify", `${plan.head}^{commit}`).trim() === plan.head, "plan.head is not a commit");
  const tracked = trackedFiles(plan.head, cwd);
  paths(plan.inventory, tracked, "plan.inventory");
  const inventory = new Set(plan.inventory);
  paths(plan.targets, inventory, "plan.targets");
  requireValue(plan.rule === undefined || (typeof plan.rule === "string" && (plan.rule === "" || Object.hasOwn(rules, plan.rule))), "plan.rule is unknown");
  const blobs = new Map();
  function evidence(value, label) {
    list(value, label);
    const seen = new Set();
    for (const item of value) {
      object(item, ["path", "line", "quote"], label);
      requireValue(tracked.has(item.path), `${label} contains an unpinned path`);
      requireValue(Number.isSafeInteger(item.line) && item.line > 0, `${label} has an invalid line`);
      text(item.quote, `${label}.quote`);
      requireValue(!item.quote.includes("\n") && !item.quote.includes("\r"), `${label}.quote must be one exact source line`);
      if (!blobs.has(item.path)) blobs.set(item.path, git("show", `${plan.head}:${item.path}`).split(/\r?\n/));
      requireValue(blobs.get(item.path)[item.line - 1] === item.quote, `${label} does not match pinned source`);
      const key = `${item.path}\0${item.line}`;
      requireValue(!seen.has(key), `${label} contains duplicate evidence`);
      seen.add(key);
    }
  }
  for (const [artifact, label, field] of [[investigation, "investigation", "findings"], [verification, "verification", "verdicts"]]) {
    object(artifact, ["version", "head", "inspected", field], label);
    requireValue(artifact.version === 1 && artifact.head === plan.head, `${label} version or head mismatch`);
    paths(artifact.inspected, tracked, `${label}.inspected`);
    const inspected = new Set(artifact.inspected);
    requireValue(plan.targets.every((path) => inspected.has(path)), `${label} did not inspect every target`);
    list(artifact[field], `${label}.${field}`);
  }
  function sourceSite({ path, line, quote }) {
    const text = quote.trim();
    const lines = blobs.get(path);
    let ordinal = 0;
    for (let i = 0; i < line - 1; i++) if (lines[i].trim() === text) ordinal++;
    return JSON.stringify([path, text, ordinal]);
  }
  const ids = new Set();
  const candidates = investigation.findings.map((finding) => {
    object(finding, ["rule", "concept", "paths", "title", "impact", "expected", "evidence", "fix", "risk", "acceptance", "sensitive"], "finding");
    requireValue(typeof finding.rule === "string" && Object.hasOwn(rules, finding.rule) && (!plan.rule || finding.rule === plan.rule), "finding rule is unknown or outside the requested rule");
    requireValue(typeof finding.concept === "string" && finding.concept.length <= 160 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(finding.concept), "finding.concept must be kebab-case of at most 160 characters");
    for (const key of ["title", "impact", "expected", "fix", "risk", "acceptance"]) text(finding[key], `finding.${key}`);
    requireValue(typeof finding.sensitive === "boolean", "finding.sensitive must be boolean");
    paths(finding.paths, tracked, "finding.paths");
    requireValue(finding.paths.length > 0, "finding needs affected paths");
    evidence(finding.evidence, "finding.evidence");
    requireValue(finding.evidence.length >= rules[finding.rule].minimumEvidence, "finding needs sufficient source evidence for its rule");
    const evidenced = new Set(finding.evidence.map((item) => item.path));
    requireValue(finding.paths.every((path) => evidenced.has(path)), "finding paths lack evidence");
    requireValue(finding.paths.some((path) => plan.targets.includes(path)), "finding is unrelated to selected targets");
    const sortedPaths = [...finding.paths].sort();
    const anchor = finding.rule.startsWith("DUP-") ? duplicateAnchor(finding, plan) : finding.concept;
    const identity = (key, rule = finding.rule, sites = sortedPaths) =>
      createHash("sha256").update(JSON.stringify([rule, key, sites])).digest("hex");
    // Classifications can disagree even when both investigators cite the same copies.
    const sourceId = anchor.sites && identity(anchor.legacy);
    // The ordinal of identical lines distinguishes separate sites in a pinned
    // file without orphaning issue links when unrelated lines move above them.
    const sites = anchor.sites?.map(sourceSite);
    const primary = finding.evidence.slice(0, 2);
    const copies = sites && rules[finding.rule].minimumEvidence === 2 &&
      primary.every(site => anchor.sites.includes(site)) && sortedPaths.every(path => primary.some(site => site.path === path))
      ? ["copies", sites.slice(0, 2).sort()] : undefined;
    const id = anchor.hash ? identity(anchor.hash, "DUP", anchor.paths)
      : sites ? identity(["sites", sites.sort()]) : identity(anchor);
    // Recognize historical two-copy markers without inventing evidence for the third site.
    const pairIds = anchor.trio && anchor.paths.length === 3
      ? anchor.paths.map(omit => identity(anchor.hash, "DUP", anchor.paths.filter(path => path !== omit))) : [];
    // Keep independent verdicts for different classifications of the same copies.
    // The agreement pass compares them before allowing publication.
    const classification = `${finding.rule}:${id}`;
    requireValue(!ids.has(classification), "duplicate finding identity");
    ids.add(classification);
    return { ...finding, id, paths: sortedPaths, ...(pairIds.length && { pairIds }),
      ...(sourceId && { sourceIds: [sourceId] }),
      ...(copies && { copyId: identity(copies, "DUP"), priorCopyIds: copyRules.map(rule => identity(copies, rule)) }),
      ...(anchor !== finding.concept && { conceptId: identity(finding.concept) }),
      ...(anchor.hash && { priorId: identity(["structure", anchor.hash]) }) };
  });
  requireValue(verification.verdicts.length === candidates.length, "verification must cover every finding exactly once");
  const verdicts = new Map();
  const missingProof = new Map();
  let missingRefutation = false;
  for (const verdict of verification.verdicts) {
    object(verdict, ["finding", "verdict", "severity", "confidence", "sensitive", "evidence", "refutation"], "verdict");
    requireValue(Number.isSafeInteger(verdict.finding) && verdict.finding >= 0 && verdict.finding < candidates.length, "verdict has an unknown finding index");
    requireValue(!verdicts.has(verdict.finding), "duplicate verification");
    requireValue(["confirmed", "refuted", "uncertain"].includes(verdict.verdict), "unknown verdict");
    requireValue(typeof verdict.severity === "string" && /^P[0-4]$/.test(verdict.severity), "invalid severity");
    requireValue(typeof verdict.confidence === "string" && /^C[0-4]$/.test(verdict.confidence), "invalid confidence");
    requireValue(typeof verdict.sensitive === "boolean", "verdict.sensitive must be boolean");
    evidence(verdict.evidence, "verdict.evidence");
    object(verdict.refutation, ["attempt", "outcome", "reason", "evidence"], "refutation");
    text(verdict.refutation.attempt, "refutation.attempt");
    text(verdict.refutation.reason, "refutation.reason");
    requireValue(["survives", "refuted", "inconclusive"].includes(verdict.refutation.outcome), "invalid refutation outcome");
    evidence(verdict.refutation.evidence, "refutation.evidence");
    requireValue(verdict.refutation.outcome === outcomes[verdict.verdict], "verdict conflicts with refutation");
    if (verdict.verdict !== "uncertain") {
      if (!verdict.refutation.evidence.length) missingRefutation = true;
      const candidate = candidates[verdict.finding];
      const missing = new Set(candidate.paths);
      for (const site of verdict.evidence) missing.delete(site.path);
      // Every affected path has a pinned investigation citation. Keep one lead
      // per missed path, never a substitute for the verifier's own evidence.
      if (missing.size) {
        for (const site of candidate.evidence) {
          if (missing.delete(site.path)) missingProof.set(`${site.path}\0${site.line}`, site);
        }
      }
    }
    verdicts.set(verdict.finding, verdict);
  }
  if (missingProof.size) {
    onMissingProof?.([...missingProof.values()]);
    throw new Error("Dreaming gate: verification did not independently check every finding path");
  }
  requireValue(!missingRefutation, "decisive verdict needs refutation evidence");
  const assessed = candidates.map((finding, index) => {
    const verdict = verdicts.get(index);
    let confidence = Math.min(Number(verdict.confidence[1]), 3);
    const primaryLocations = new Set(finding.evidence.map(({ path, line }) => `${path}\0${line}`));
    const independentEvidence = [...verdict.evidence, ...verdict.refutation.evidence]
      .some(({ path, line }) => !primaryLocations.has(`${path}\0${line}`));
    if (!independentEvidence || verdict.verdict === "uncertain") confidence = Math.min(confidence, 2);
    if (verdict.verdict === "refuted") confidence = 0;
    // Context cannot stand in for a missing implementation in the verifier's proof.
    const checked = site => verdict.evidence.some(e => e.path === site.path && e.line === site.line);
    const checkedCopies = finding.copyId && finding.evidence.slice(0, 2).every(checked);
    const [first, second, policy] = finding.evidence;
    // Ordered, unlike copies: the faulty operation and the result it produces.
    // Refutation and supporting context cannot substitute for either site.
    const checkedPair = second && finding.paths.includes(first.path)
      && [first, second].every(site => site.quote.trim().length >= 12 && checked(site));
    const behavior = checkedPair && !finding.rule.startsWith("DUP-");
    if (confidence === 3 && finding.rule.startsWith("DUP-") && second
        && (permissionList(first.quote) || permissionList(second.quote))) {
      // A third matching list cannot establish a shared policy.
      const sharedPolicy = policy && !permissionList(policy.quote) && checked(policy);
      if (!sharedPolicy || !checked(first) || !checked(second)) confidence = 2;
    }
    const allEvidence = [...finding.evidence, ...verdict.evidence, ...verdict.refutation.evidence];
    const locations = new Map(allEvidence.map(({ path, line }) => [`${path}\0${line}`, { path, line }]));
    return {
      ...finding,
      // Only compare these locations within this pinned audit, never across revisions.
      ...(checkedPair && { discoveryPair: JSON.stringify([first.path, first.line, second.path, second.line]) }),
      ...(behavior && { behaviorId: createHash("sha256").update(JSON.stringify([
        "behavior", finding.rule, finding.paths, sourceSite(first), sourceSite(second),
      ])).digest("hex") }),
      ...(finding.copyId && { checkedCopies }),
      ...(finding.rule.startsWith("DUP-") && { duplicateProof: {
        sites: finding.evidence.map(({ path, line }) => ({ path, line })),
        checked: verdict.evidence.map(({ path, line }) => ({ path, line })),
      } }),
      severity: verdict.severity,
      confidence: `C${confidence}`,
      verdict: verdict.verdict,
      sensitive: finding.sensitive || verdict.sensitive || finding.rule === "CON-006"
        || restrictedContent(finding, verdict),
      evidence: [...locations.values()].sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line),
    };
  });
  // Never choose among competing reports of the same sites within a pass.
  const counts = new Map();
  const withheld = new Set();
  for (const f of assessed) {
    const key = f.copyId ?? f.behaviorId;
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
    if (f.sensitive || f.severity === "P0") {
      withheld.add(f.id);
      if (key) withheld.add(key);
    }
  }
  for (const f of assessed) {
    if (withheld.has(f.id) || withheld.has(f.copyId ?? f.behaviorId)) f.sensitive = true;
    if (f.behaviorId && counts.get(f.behaviorId) > 1) delete f.behaviorId;
    if (f.checkedCopies && counts.get(f.copyId) === 1) {
      f.id = f.copyId;
      f.sourceIds.push(...f.priorCopyIds);
    }
    delete f.priorCopyIds;
  }
  return assessed;
}
