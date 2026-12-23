// One verified finding can earn credit once. Supporting citations to correct
// controls are expected; only a separate claim against a control is an alarm.
export function evaluate(key, findings) {
  return score(key, findings.filter(f => !f.sensitive));
}

function score(key, findings) {
  const { cases, controls = [] } = Array.isArray(key) ? { cases: key } : key;
  const verified = new Set(findings.filter(f => f.verdict === 'confirmed' && f.confidence === 'C3' && f.severity !== 'P0'));
  const results = cases.map(({ name, rule, rules = [rule], path, lines, requires = [], severity, concept }) => {
    // Select by evidence alone. Neither rating may influence which finding wins.
    let citationGap = false;
    const hit = [...verified].find(f => {
      if (!f.paths.includes(path)) return false;
      const primary = lines ? f.evidence.some(e => e.path === path && lines.includes(e.line)) : concept && f.concept === concept;
      if (!primary) return false;
      if (requires.every(site => f.evidence.some(e => e.path === site.path && site.lines.includes(e.line)))) return true;
      // Never combine evidence across claims or award partial credit.
      if (lines && requires.every(site => f.evidence.some(e => e.path === site.path))) citationGap = true;
      return false;
    });
    if (hit) verified.delete(hit);
    return { name, rule, severity, detected: Boolean(hit), citationGap: !hit && citationGap, actual: hit?.severity,
      ruleMatches: hit ? rules.includes(hit.rule) : null, severityMatches: hit?.severity === severity };
  });
  const falsePositives = [...verified].filter(f => f.paths.every(path => controls.includes(path))).length;
  return { results, detected: results.filter(r => r.detected).length, total: cases.length,
    correctRule: results.filter(r => r.ruleMatches).length, correctSeverity: results.filter(r => r.severityMatches).length,
    falsePositives, unmatched: verified.size - falsePositives };
}

// One isolated calibration sample contains either one keyed defect or a clean control.
// Only fixed-format outcomes leave the runner, never the private evidence or the key.
export function privateScore(key, head, findings) {
  if (key.head !== head || key.cases.length > 1) throw new Error('Calibration answer mismatch');
  const { results, falsePositives, unmatched } = score(key, findings.filter(f => f.sensitive));
  return { hit: results[0]?.actual ?? null, ruleMatches: results[0]?.ruleMatches ?? null, falsePositives, unmatched,
    ...(results[0]?.citationGap && { citationGap: true }) };
}

export function calibrationScore(key, findings, restricted, receipt) {
  const result = evaluate(key, findings);
  if (!receipt) return { ...result, restricted };
  const { hit, ruleMatches, falsePositives, unmatched, flagged, citationGap = false } = receipt;
  const total = Object.values(restricted).reduce((sum, n) => sum + n, 0);
  const row = result.results[0];
  if (![falsePositives, unmatched, flagged].every(n => Number.isSafeInteger(n) && n >= 0) ||
      flagged > total || falsePositives + unmatched + Number(hit !== null) > total - (restricted.P0 ?? 0) ||
      typeof citationGap !== 'boolean' ||
      (citationGap && (hit !== null || !unmatched || !key.cases[0]?.requires?.length)) ||
      (hit === null ? ruleMatches !== null : typeof ruleMatches !== 'boolean') ||
      (hit !== null && (!row || typeof hit !== 'string' || !/^P[1-4]$/.test(hit) || !restricted[hit])) ||
      (falsePositives && !key.controls.length)) throw new Error('Invalid private calibration score');
  result.falsePositives += falsePositives;
  result.unmatched += unmatched;
  const privateHit = hit !== null && !row.detected;
  if (privateHit) {
    row.detected = true;
    row.actual = hit;
    row.ruleMatches = ruleMatches;
    result.correctRule = Number(ruleMatches);
    row.severityMatches = hit === row.severity;
    result.detected = 1;
    result.correctSeverity = Number(row.severityMatches);
  }
  if (row) row.citationGap = !row.detected && (row.citationGap || citationGap);
  return { ...result, restricted, privateHit, flagged };
}
