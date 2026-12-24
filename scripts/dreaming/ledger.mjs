import { maintenanceKey } from './triage.mjs';

const levels = ['P0', 'P1', 'P2', 'P3', 'P4'];
const restricted = f => f.sensitive || f.severity === 'P0';
const verified = f => f.verdict === 'confirmed' && ['C3', 'C4'].includes(f.confidence);

// No raw restricted evidence, even in the artifact passed to the separate publisher.
export function redact(findings, investigation, verification, decisions = '') {
  const reviewed = new Set(decisions.split(/\s+/).filter(Boolean));
  if ([...reviewed].some(key => !/^[a-f0-9]{64}$/.test(key))) throw new Error('Invalid private maintenance decisions');
  const totals = {};
  const alerts = {};
  const kept = [];
  const verdicts = [];
  const byIndex = new Map(verification.verdicts.map(v => [v.finding, v]));
  findings.forEach((f, i) => {
    if (restricted(f)) {
      totals[f.severity] = (totals[f.severity] ?? 0) + 1;
      if (!verified(f)) return;
      if (reviewed.size && reviewed.has(maintenanceKey(f, investigation.findings[i], byIndex.get(i)))) return;
      alerts[f.severity] = (alerts[f.severity] ?? 0) + 1;
      return;
    }
    verdicts.push({ ...byIndex.get(i), finding: kept.length });
    kept.push(investigation.findings[i]);
  });
  return { investigation: { ...investigation, findings: kept }, verification: { ...verification, verdicts }, restricted: totals, alerts };
}

export function advance(plan, findings, previous, feedback, approved) {
  const records = new Map(previous.records.map(r => {
    const record = { ...r, status: feedback[r.id] ?? r.status };
    if (record.status !== 'resolved') delete record.resolution;
    return [r.id, record];
  }));
  // A fourth copy makes a former trio ambiguous. Retain links for each original pair.
  const trios = new Map();
  const concepts = new Map();
  for (const record of records.values()) {
    if (record.conceptId) concepts.set(record.conceptId, record);
    for (const pair of record.pairIds ?? []) trios.set(pair, record);
  }
  const rejected = new Map();
  for (const r of records.values()) {
    if (r.status === 'false-positive') rejected.set(r.rule, (rejected.get(r.rule) ?? 0) + 1);
  }
  const suspended = [...rejected.keys()].filter(rule => rejected.get(rule) >= 2);
  const eligible = [];
  const current = [];
  const added = new Set();
  const renamed = new Map();
  const resolved = previous.records.filter(r => r.status !== 'resolved' && feedback[r.id] === 'resolved');
  for (const f of findings) {
    if (restricted(f)) continue;
    const { id, rule, concept, severity, confidence, paths } = f;
    // Upgrade earlier concept keys without losing a decision or issue link.
    let prior = records.get(id) ?? trios.get(id);
    let firstSeen = prior?.firstSeen;
    // Keep linked decisions over unfiled copies. Never discard a second linked issue.
    for (const key of f.pairIds ?? f.sourceIds ?? []) {
      const copy = records.get(key);
      if (!copy) continue;
      if (!firstSeen || copy.firstSeen < firstSeen) firstSeen = copy.firstSeen;
      if (!prior || (!prior.issue && copy.issue)) prior = copy;
      if (!copy.issue) records.delete(key);
    }
    prior ??= records.get(f.priorId) ?? records.get(f.conceptId);
    // A citation edit or missing proof changes the behavior hash, not the
    // original issue. Only follow an alias while the old record still exists.
    const conceptId = f.behaviorId === id ? f.conceptId : id;
    const alias = concepts.get(conceptId);
    if (!prior && alias && records.has(alias.id)) prior = alias;
    if (prior && prior.id !== id) {
      records.delete(prior.id);
      renamed.set(prior.id, id);
    }
    if (!prior) added.add(id);
    const status = verified(f) || (prior?.status === 'verified' && !f.conflict && f.verdict !== 'refuted') ? 'verified' : 'observed';
    const record = { id, rule, concept, severity, confidence, paths, firstSeen: firstSeen ?? prior?.firstSeen ?? plan.date,
      ...(f.pairIds && { pairIds: f.pairIds }),
      ...(f.behaviorId === id && { conceptId }),
      ...(f.conflict && { conflict: true }),
      lastSeen: plan.date, status: prior?.issue ? prior.status : status, issue: prior?.issue };
    const lastVerifiedHead = verified(f) ? plan.head : prior?.lastVerifiedHead;
    if (lastVerifiedHead) record.lastVerifiedHead = lastVerifiedHead;
    if (prior?.resolution && prior.status === 'resolved') {
      if (verified(f)) record.status = prior.issue ? 'regressed' : 'verified';
      else {
        record.status = 'resolved';
        record.resolution = prior.resolution;
      }
    }
    records.set(id, record);
    current.push(record);
    if (f.streak === 3 && !record.issue && verified(f) && severity !== 'P4' && approved.includes(rule) && !suspended.includes(rule)) eligible.push(f);
  }
  if (renamed.size) {
    for (const row of records.values()) if (renamed.has(row.duplicateOf)) row.duplicateOf = renamed.get(row.duplicateOf);
  }
  const coverage = { ...previous.coverage };
  if (!plan.rule) for (const path of plan.targets) coverage[path] = { date: plan.date, blob: plan.blobs[path] };
  return { eligible, current, suspended, added, resolved, renamed, state: { records: [...records.values()], coverage,
    ...(previous.recalculated && { recalculated: previous.recalculated }) } };
}

// Never retain the private evidence. Only a human acknowledgement of this exact
// run clears the warning, and a fresh alert takes precedence over acknowledgement.
export function pendingTriage(prior, alerts, run, acknowledged) {
  const pending = prior?.run === acknowledged ? undefined : prior;
  const severity = levels.find(level => alerts[level] > 0);
  if (!severity || (pending && pending.severity <= severity)) return pending;
  return { run, severity };
}

export function outstanding(state) {
  const inactive = new Set(['resolved', 'duplicate', 'false-positive', 'intentional']);
  return state.records.filter(r => !inactive.has(r.status) && (r.issue || r.status === 'verified'));
}

export function coverageSummary(plan, coverage) {
  function count(paths) {
    let reviewed = 0, receipts = 0;
    for (const path of paths) {
      if (coverage[path]?.blob !== plan.blobs[path]) continue;
      reviewed++;
      if (coverage[path].receipts) receipts++;
    }
    return { total: paths.length, reviewed, receipts };
  }
  return { inventory: count(plan.inventory), highRisk: count(plan.highRisk) };
}

export function dashboard(plan, result, totals, coverage = coverageSummary(plan, result.state.coverage)) {
  const { records } = result.state;
  const { inventory, highRisk } = coverage;
  const accepted = records.filter(r => ['confirmed', 'resolved', 'regressed'].includes(r.status)).length;
  const rejected = records.filter(r => r.status === 'false-positive').length;
  const lines = ['# Dreaming maintenance', '', `${plan.date} · \`${plan.head}\` · ${plan.rule || 'all rules'}`,
    '', `Inspected ${plan.targets.length} targets. Last full audit: ${inventory.reviewed}/${inventory.total} files, ${highRisk.reviewed}/${highRisk.total} high risk.`,
    `Confirmed / adjudicated: ${accepted}/${accepted + rejected}. Rules suspended: ${result.suspended.join(', ') || 'none'}.`,
    '', '| Severity | This run | First seen | Verified | Restricted | Newly resolved | Outstanding issues |', '|---|---:|---:|---:|---:|---:|---:|'];
  const pending = outstanding(result.state);
  for (const level of levels) {
    const current = result.current.filter(r => r.severity === level);
    const open = pending.filter(r => r.issue && r.severity === level);
    const added = current.filter(r => result.added.has(r.id)).length;
    const resolved = result.resolved.filter(r => r.severity === level).length;
    lines.push(`| ${level} | ${current.length + (totals[level] ?? 0)} | ${added} | ${current.filter(r => ['C3', 'C4'].includes(r.confidence)).length} | ${totals[level] ?? 0} | ${resolved} | ${open.length} |`);
  }
  if (result.state.comparison) {
    lines.push('', `Full reviews with read receipts: ${inventory.receipts}/${inventory.total} current files. Older inspection counts include self-reports.`);
  }
  if (Object.values(totals).some(Boolean)) lines.push('', 'Restricted counts include unconfirmed reports. Only unambiguous, independently verified P3 duplicate pairs count once. Details are withheld.');
  if (result.state.triage) lines.push('', `Private triage pending: ${result.state.triage.severity} · run ${result.state.triage.run}.`);
  lines.push('', '## Findings by severity', '');
  for (const r of records.toSorted((a, b) => a.severity.localeCompare(b.severity))) {
    if (!result.current.includes(r) && !r.issue && !r.resolution) continue;
    const proof = r.resolution ? ` · verified ${r.resolution.date} via ${r.resolution.prs.map(n => `#${n}`).join(', ')}` : '';
    lines.push(`- ${r.severity} ${r.confidence} ${r.rule} · ${r.concept} · ${r.status}${r.issue ? ` #${r.issue}` : ''}${proof} · last seen ${r.lastSeen}`);
  }
  return lines.join('\n');
}
