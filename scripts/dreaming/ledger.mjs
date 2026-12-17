const levels = ['P0', 'P1', 'P2', 'P3', 'P4'];
const restricted = f => f.sensitive || f.severity === 'P0';
const verified = f => f.verdict === 'confirmed' && ['C3', 'C4'].includes(f.confidence);

// No raw restricted evidence, even in the artifact passed to the separate publisher.
export function redact(findings, investigation, verification) {
  const totals = {};
  const kept = [];
  const verdicts = [];
  const byIndex = new Map(verification.verdicts.map(v => [v.finding, v]));
  findings.forEach((f, i) => {
    if (restricted(f)) {
      totals[f.severity] = (totals[f.severity] ?? 0) + 1;
      return;
    }
    verdicts.push({ ...byIndex.get(i), finding: kept.length });
    kept.push(investigation.findings[i]);
  });
  return { investigation: { ...investigation, findings: kept }, verification: { ...verification, verdicts }, restricted: totals };
}

export function advance(plan, findings, previous, feedback, approved) {
  const records = new Map(previous.records.map(r => [r.id, { ...r, status: feedback[r.id] ?? r.status }]));
  const rejected = new Map();
  for (const r of records.values()) {
    if (r.status === 'false-positive') rejected.set(r.rule, (rejected.get(r.rule) ?? 0) + 1);
  }
  const suspended = [...rejected.keys()].filter(rule => rejected.get(rule) >= 2);
  const eligible = [];
  const current = [];
  const added = new Set();
  const resolved = previous.records.filter(r => r.status !== 'resolved' && feedback[r.id] === 'resolved');
  for (const f of findings) {
    if (restricted(f)) continue;
    const { id, rule, concept, severity, confidence, paths } = f;
    const prior = records.get(id);
    if (!prior) added.add(id);
    const status = verified(f) ? 'verified' : 'observed';
    const record = { id, rule, concept, severity, confidence, paths, firstSeen: prior?.firstSeen ?? plan.date,
      lastSeen: plan.date, status: prior?.issue ? prior.status : status, issue: prior?.issue };
    records.set(id, record);
    current.push(record);
    if (!record.issue && verified(f) && severity !== 'P4' && approved.includes(rule) && !suspended.includes(rule)) eligible.push(f);
  }
  const coverage = { ...previous.coverage };
  if (!plan.rule) for (const path of plan.targets) coverage[path] = plan.date;
  return { eligible, current, suspended, added, resolved, state: { records: [...records.values()], coverage } };
}

export function outstanding(state) {
  const inactive = new Set(['resolved', 'closed', 'duplicate', 'false-positive', 'intentional']);
  return state.records.filter(r => !inactive.has(r.status) && (r.issue || r.status === 'verified'));
}

export function dashboard(plan, result, totals) {
  const { records, coverage } = result.state;
  const covered = paths => `${paths.filter(path => coverage[path] && coverage[path] >= (plan.changed?.[path] ?? '')).length}/${paths.length}`;
  const accepted = records.filter(r => ['confirmed', 'resolved', 'regressed'].includes(r.status)).length;
  const rejected = records.filter(r => r.status === 'false-positive').length;
  const lines = ['# Dreaming maintenance', '', `${plan.date} · \`${plan.head}\` · ${plan.rule || 'all rules'}`,
    '', `Inspected ${plan.targets.length} targets. Last full audit: ${covered(plan.inventory)} files, ${covered(plan.highRisk)} high risk.`,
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
  if (Object.values(totals).some(Boolean)) lines.push('', '**Restricted findings: review privately. No details were published.**');
  lines.push('', '## Findings by severity', '');
  for (const r of records.toSorted((a, b) => a.severity.localeCompare(b.severity))) {
    if (!result.current.includes(r) && !r.issue) continue;
    lines.push(`- ${r.severity} ${r.confidence} ${r.rule} · ${r.concept} · ${r.status}${r.issue ? ` #${r.issue}` : ''} · last seen ${r.lastSeen}`);
  }
  return lines.join('\n');
}
