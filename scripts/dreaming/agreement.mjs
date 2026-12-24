import { createHash } from 'node:crypto';

const maxScopes = 32;
const maxRows = 4096;
const digestPattern = /^[a-f0-9]{64}$/;

function hash(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function requireValue(condition, message) {
  if (!condition) throw new Error(`Dreaming agreement: ${message}`);
}

// A cohort is the entire reviewed scope, not an individual finding's affected paths.
function cohort(plan) {
  const targets = [...plan.targets].sort();
  for (const path of targets) {
    requireValue(typeof path === 'string' && typeof plan.blobs?.[path] === 'string' && plan.blobs[path].length > 0,
      'every target needs a pinned blob');
  }
  return hash([plan.rule || '', targets.map(path => [path, plan.blobs[path]])]);
}

function history(previous) {
  if (previous === undefined) return [];
  requireValue(previous?.version === 1 && Array.isArray(previous.history)
    && previous.history.length <= maxScopes, 'invalid comparison state');
  let size = 0;
  const keys = new Set();
  return previous.history.map(entry => {
    requireValue(entry && typeof entry.key === 'string' && digestPattern.test(entry.key) && !keys.has(entry.key)
      && (entry.rows === null || Array.isArray(entry.rows)), 'invalid comparison cohort');
    keys.add(entry.key);
    size += entry.rows?.length ?? 0;
    requireValue(size <= maxRows, 'comparison state exceeds its bound');
    const ids = new Set();
    const runNumber = entry.runNumber ?? 0;
    requireValue(Number.isSafeInteger(runNumber) && runNumber >= 0, 'invalid comparison run');
    const rows = entry.rows?.map(row => {
      requireValue(Array.isArray(row) && (row.length === 2 || row.length === 3)
        && typeof row[0] === 'string' && digestPattern.test(row[0])
        && typeof row[1] === 'string' && digestPattern.test(row[1]) && !ids.has(row[0]), 'invalid comparison row');
      // Older snapshots measured repeatability but did not record blind agreement per finding.
      const streak = row.length === 2 ? 0 : row[2];
      requireValue(Number.isInteger(streak) && streak >= 0 && streak <= 3 && (!streak || runNumber), 'invalid persistence count');
      ids.add(row[0]);
      return [row[0], row[1], streak];
    }) ?? null;
    // Whitelist metadata even if an older writer attached prose to its state.
    return { key: entry.key, rows, runNumber };
  });
}

function repeatability(rows, prior, old) {
  if (!prior || prior.rows === null) return { comparable: false };
  let repeated = 0;
  let unchanged = 0;
  for (const [id, assessment] of rows) {
    if (!old.has(id)) continue;
    repeated++;
    if (old.get(id)[1] === assessment) unchanged++;
  }
  return { comparable: true, previous: old.size, current: rows.length, repeated,
    added: rows.length - repeated, missing: old.size - repeated, unchanged, changed: repeated - unchanged };
}

function locationKey({ path, line }) {
  return JSON.stringify([path, line]);
}

// Compare investigator sites, not the union of source and refutation evidence.
// The first citation in each affected file must also be in the direct verifier proof.
function partitionMember(group, member) {
  if (member.rule !== group.rule || member.paths.length >= group.paths.length
      || !member.paths.length || !member.paths.every(path => group.paths.includes(path))
      || !member.duplicateProof) return false;
  const groupChecked = new Set(group.duplicateProof.checked.map(locationKey));
  const memberChecked = new Set(member.duplicateProof.checked.map(locationKey));
  for (const path of member.paths) {
    const groupSites = group.duplicateProof.sites.filter(site => site.path === path);
    const memberSites = member.duplicateProof.sites.filter(site => site.path === path);
    if (!groupSites.length || !memberSites.length
        || locationKey(groupSites[0]) !== locationKey(memberSites[0])
        || !groupChecked.has(locationKey(groupSites[0])) || !memberChecked.has(locationKey(memberSites[0]))) return false;
    const expected = new Set(groupSites.map(locationKey));
    if (expected.size !== memberSites.length || !memberSites.every(site => expected.has(locationKey(site)))) return false;
  }
  return true;
}

function checkedOwners(finding, affected) {
  const checked = new Set(finding.duplicateProof.checked.map(locationKey));
  return new Set(finding.duplicateProof.sites
    .filter(site => !affected.includes(site.path) && checked.has(locationKey(site))).map(locationKey));
}

// Only a unique, disjoint partition in this blind pair may replace a grouped report.
// An exact identity always wins, and no source or verifier citation is invented.
function reconcile(pair) {
  if (!pair.some(findings => findings.some(f => f.rule.startsWith('DUP-') && f.paths.length > 1 && f.duplicateProof))) return pair;
  const proposals = [];
  for (const [side, findings] of pair.entries()) {
    const opposite = pair[1 - side];
    const exact = new Set(opposite.map(finding => finding.id));
    const own = new Set(findings.map(finding => finding.id));
    for (const group of findings) {
      if (!group.rule.startsWith('DUP-') || group.paths.length < 2 || !group.duplicateProof || exact.has(group.id)) continue;
      const members = opposite.filter(finding => !own.has(finding.id) && partitionMember(group, finding));
      if (members.length < 2) continue;
      const covered = new Set();
      let disjoint = true;
      let owners = checkedOwners(group, group.paths);
      for (const finding of members) {
        for (const path of finding.paths) {
          if (covered.has(path)) disjoint = false;
          covered.add(path);
        }
        owners = owners.intersection(checkedOwners(finding, group.paths));
      }
      if (!disjoint || covered.size !== group.paths.length || !owners.size) continue;
      proposals.push({ group, members });
    }
  }
  const uses = new Map();
  for (const { group, members } of proposals) {
    for (const row of [group, ...members]) uses.set(row, (uses.get(row) ?? 0) + 1);
  }
  const replacements = new Map();
  for (const { group, members } of proposals) {
    if (uses.get(group) !== 1 || members.some(member => uses.get(member) !== 1)) continue;
    replacements.set(group, members.map(finding => {
      const relevant = site => !group.paths.includes(site.path) || finding.paths.includes(site.path);
      const normalized = { ...finding, verdict: group.verdict, severity: group.severity, confidence: group.confidence,
        evidence: group.evidence.filter(relevant), reconciled: true,
        duplicateProof: {
          sites: group.duplicateProof.sites.filter(relevant),
          checked: group.duplicateProof.checked.filter(relevant),
        } };
      // A member's copy check belongs to its own verifier, not this grouped review.
      delete normalized.checkedCopies;
      return normalized;
    }));
  }
  if (!replacements.size) return pair;
  return pair.map(findings => findings.flatMap(finding => replacements.get(finding) ?? finding));
}

// Count shared discoveries without combining ledger identities, decisions or filing streaks.
// A repeated site pair, an exact match or a report seen in another batch is not a unique pair.
function countEvidenceMatches(grouped, stats) {
  const pairs = new Map();
  for (const group of grouped.values()) {
    for (const finding of group.observations) {
      if (!finding.discoveryPair) continue;
      const matches = pairs.get(finding.discoveryPair) ?? [];
      matches.push(group);
      pairs.set(finding.discoveryPair, matches);
    }
  }
  for (const matches of pairs.values()) {
    if (matches.length !== 2 || matches.some(g => g.observations.length !== 1)) continue;
    const [left, right] = matches;
    if (left.sides[0].isDisjointFrom(right.sides[1]) && left.sides[1].isDisjointFrom(right.sides[0])) continue;
    const [a, b] = [left.observations[0], right.observations[0]];
    if (a.reconciled || b.reconciled || a.verdict !== 'confirmed' || b.verdict !== 'confirmed') continue;
    stats.evidenceOnly++;
    stats.both++;
    stats.total--;
    stats.aOnly--;
    stats.bOnly--;
    if (a.rule !== b.rule || a.severity !== b.severity) stats.contradictory++;
  }
}

/** Compare assessed public findings. Contradiction is a review outcome, not a new defect. */
export function compare(pairs, plan, previous) {
  const key = cohort(plan);
  const priorHistory = history(previous);
  const prior = priorHistory.find(entry => entry.key === key);
  const old = new Map(prior?.rows?.map(row => [row[0], row]));
  const runNumber = plan.runNumber ?? 0;
  requireValue(Number.isSafeInteger(runNumber) && runNumber >= 0, 'invalid audit run');
  if (runNumber) requireValue(runNumber >= (prior?.runNumber ?? 0), 'stale audit run');
  // Preserve an exact concept match (including dissent) when the two
  // independently checked sites aren't consistent across the whole audit.
  const anchors = new Map();
  for (const pair of pairs) {
    for (const findings of pair) {
      for (const { id, behaviorId, sensitive, severity } of findings) {
        requireValue(!sensitive && severity !== 'P0', 'expected assessed nonrestricted findings');
        if (!anchors.has(id)) anchors.set(id, behaviorId);
        else if (anchors.get(id) !== behaviorId) anchors.set(id, undefined);
      }
    }
  }
  const grouped = new Map();
  for (const [batch, pair] of pairs.entries()) {
    reconcile(pair).forEach((findings, side) => {
      for (const original of findings) {
        const anchor = anchors.get(original.id);
        const finding = anchor ? { ...original, id: anchor, conceptId: original.id } : original;
        let group = grouped.get(finding.id);
        if (!group) {
          group = { observations: [], sides: [new Set(), new Set()] };
          grouped.set(finding.id, group);
        }
        group.observations.push(finding);
        group.sides[side].add(batch);
      }
    });
  }
  const stats = { total: grouped.size, both: 0, evidenceOnly: 0, aOnly: 0, bOnly: 0, crossOnly: 0, contradictory: 0 };
  const findings = [];
  const rows = [];
  const historyLimited = grouped.size > maxRows;
  const persistence = [0, 0, 0];
  for (const [id, { observations, sides: [a, b] }] of grouped) {
    const agreedPair = !a.isDisjointFrom(b);
    if (!b.size) stats.aOnly++;
    else if (!a.size) stats.bOnly++;
    else if (!agreedPair) stats.crossOnly++;
    else stats.both++;
    let first = observations[0];
    let confidence = Number(first.confidence[1]);
    const judgments = new Set();
    const assessments = new Set();
    const evidence = new Map();
    for (const observation of observations) {
      judgments.add(JSON.stringify([observation.rule, observation.verdict, observation.severity]));
      const assessment = [observation.verdict, observation.severity, observation.confidence];
      // Structural and independently checked copy IDs identify sites, not rules.
      if (observation.priorId || observation.id === observation.copyId) assessment.push(observation.rule);
      assessments.add(JSON.stringify(assessment));
      // Keep the more urgent severity visible, but never automatically act on a disagreement.
      if (observation.severity < first.severity ||
          (observation.severity === first.severity && observation.rule < first.rule)) first = observation;
      confidence = Math.min(confidence, Number(observation.confidence[1]));
      for (const location of observation.evidence) evidence.set(JSON.stringify([location.path, location.line]), location);
    }
    const { severity } = first;
    const finding = { ...first, confidence: `C${confidence}`,
      ...(first.sourceIds && { sourceIds: [...new Set(observations.flatMap(f => f.sourceIds))] }),
      evidence: [...evidence.values()].sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line) };
    if (judgments.size > 1) {
      stats.contradictory++;
      finding.conflict = true;
      finding.verdict = 'uncertain';
      finding.confidence = `C${Math.min(confidence, 2)}`;
    }
    const fingerprint = hash(id);
    const assessment = hash([...assessments].sort());
    const last = old.get(fingerprint);
    let streak = 0;
    const ambiguous = observations.some(f => f.reconciled || (f.copyId && f.id !== f.copyId)
      || (f.behaviorId && f.concept !== first.concept));
    if (runNumber && !historyLimited && agreedPair && !ambiguous && finding.verdict === 'confirmed'
        && finding.confidence === 'C3' && severity !== 'P4') {
      const carried = last?.[1] === assessment ? last[2] : 0;
      // A fresh attempt of the same workflow is not independent corroboration.
      streak = runNumber === prior?.runNumber ? carried : Math.min(3, carried + 1);
      if (streak) persistence[streak - 1]++;
    }
    findings.push({ ...finding, streak });
    rows.push([fingerprint, assessment, streak]);
  }
  countEvidenceMatches(grouped, stats);
  rows.sort((a, b) => a[0].localeCompare(b[0]));
  const repeat = repeatability(rows, prior, old);
  const next = [{ key, rows: historyLimited ? null : rows, runNumber }, ...priorHistory.filter(entry => entry.key !== key)];
  let retained = 0;
  const kept = [];
  for (const entry of next) {
    const count = entry.rows?.length ?? 0;
    if (kept.length >= maxScopes || retained + count > maxRows) break;
    retained += count;
    kept.push(entry);
  }
  return { findings, stats: { ...stats, repeatability: repeat, historyLimited, persistence }, comparison: { version: 1, history: kept } };
}

// The first cohort belongs to the snapshot that wrote it. Older rows have no streak.
export function confirmationCounts(comparison, findings) {
  const rows = comparison?.history[0]?.rows;
  if (!rows) return new Map();
  const counts = new Map(rows.map(([digest, , streak]) => [digest, streak]));
  return new Map(findings.map(({ id }) => [id, counts.get(hash(id))]));
}

/** Numeric, public-only summary; never interpolate finding or repository prose. */
export function describe(stats) {
  if (stats === undefined) return 'Blind agreement: unavailable.';
  function count(value) {
    requireValue(Number.isSafeInteger(value) && value >= 0, 'invalid summary count');
    return value;
  }
  const agreement = `Blind agreement (public): ${count(stats.total)} unique; both in the same group ${count(stats.both)}, A only ${count(stats.aOnly)}, B only ${count(stats.bOnly)}, different groups only ${count(stats.crossOnly)}. Conflicting assessments across all reviews: ${count(stats.contradictory)}.`;
  const repeat = stats.repeatability;
  let detail = 'Repeatability: no comparable history.';
  if (repeat?.comparable === true) {
    detail = `Repeatability vs last comparable run: ${count(repeat.repeated)} repeated, ${count(repeat.added)} added, ${count(repeat.missing)} missing; ${count(repeat.unchanged)} unchanged assessments, ${count(repeat.changed)} changed.`;
  }
  if (stats.persistence) {
    const [one, two, three] = stats.persistence;
    detail += ` Persistence (consecutive blind confirmations): ${count(one)} at 1/3, ${count(two)} at 2/3, ${count(three)} at 3/3.`;
  }
  if (stats.historyLimited) detail += ' Current run exceeds the history bound.';
  const matched = stats.evidenceOnly ? ` Evidence-only matches: ${count(stats.evidenceOnly)} (no filing credit).` : '';
  return `${agreement}${matched} ${detail}`;
}
