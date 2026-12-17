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
    const rows = entry.rows?.map(row => {
      requireValue(Array.isArray(row) && row.length === 2 && row.every(value => typeof value === 'string' && digestPattern.test(value))
        && !ids.has(row[0]), 'invalid comparison row');
      ids.add(row[0]);
      return [row[0], row[1]];
    }) ?? null;
    // Whitelist metadata even if an older writer attached prose to its state.
    return { key: entry.key, rows };
  });
}

function repeatability(rows, prior) {
  if (!prior || prior.rows === null) return { comparable: false };
  const old = new Map(prior.rows);
  let repeated = 0;
  let unchanged = 0;
  for (const [id, assessment] of rows) {
    if (!old.has(id)) continue;
    repeated++;
    if (old.get(id) === assessment) unchanged++;
  }
  return { comparable: true, previous: old.size, current: rows.length, repeated,
    added: rows.length - repeated, missing: old.size - repeated, unchanged, changed: repeated - unchanged };
}

/** Compare assessed public findings. Contradiction is a review outcome, not a new defect. */
export function compare(pairs, plan, previous) {
  const key = cohort(plan);
  const priorHistory = history(previous);
  const grouped = new Map();
  for (const [batch, pair] of pairs.entries()) {
    pair.forEach((findings, side) => {
      for (const finding of findings) {
        requireValue(!finding.sensitive && finding.severity !== 'P0', 'expected assessed nonrestricted findings');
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
  const stats = { total: grouped.size, both: 0, aOnly: 0, bOnly: 0, crossOnly: 0, contradictory: 0 };
  const findings = [];
  const rows = [];
  for (const [id, { observations, sides: [a, b] }] of grouped) {
    if (!b.size) stats.aOnly++;
    else if (!a.size) stats.bOnly++;
    else if (a.isDisjointFrom(b)) stats.crossOnly++;
    else stats.both++;
    const first = observations[0];
    let severity = first.severity;
    let confidence = Number(first.confidence[1]);
    const judgments = new Set();
    const assessments = new Set();
    const evidence = new Map();
    for (const observation of observations) {
      judgments.add(JSON.stringify([observation.rule, observation.verdict, observation.severity]));
      const assessment = [observation.verdict, observation.severity, observation.confidence];
      if (observation.priorId) assessment.push(observation.rule);
      assessments.add(JSON.stringify(assessment));
      // Keep the more urgent severity visible, but never automatically act on a disagreement.
      if (observation.severity < severity) severity = observation.severity;
      confidence = Math.min(confidence, Number(observation.confidence[1]));
      for (const location of observation.evidence) evidence.set(JSON.stringify([location.path, location.line]), location);
    }
    const finding = { ...first, severity, confidence: `C${confidence}`,
      evidence: [...evidence.values()].sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line) };
    if (judgments.size > 1) {
      stats.contradictory++;
      finding.verdict = 'uncertain';
      finding.confidence = `C${Math.min(confidence, 2)}`;
    }
    findings.push(finding);
    rows.push([hash(id), hash([...assessments].sort())]);
  }
  rows.sort((a, b) => a[0].localeCompare(b[0]));
  const repeat = repeatability(rows, priorHistory.find(entry => entry.key === key));
  const historyLimited = rows.length > maxRows;
  const next = [{ key, rows: historyLimited ? null : rows }, ...priorHistory.filter(entry => entry.key !== key)];
  let retained = 0;
  const kept = [];
  for (const entry of next) {
    const count = entry.rows?.length ?? 0;
    if (kept.length >= maxScopes || retained + count > maxRows) break;
    retained += count;
    kept.push(entry);
  }
  return { findings, stats: { ...stats, repeatability: repeat, historyLimited }, comparison: { version: 1, history: kept } };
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
  if (stats.historyLimited) detail += ' Current run exceeds the history bound.';
  return `${agreement} ${detail}`;
}
