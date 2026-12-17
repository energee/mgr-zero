// One verified finding can earn credit once. Supporting citations to correct
// controls are expected; only a separate claim against a control is an alarm.
export function evaluate(key, findings) {
  const { cases, controls = [] } = Array.isArray(key) ? { cases: key } : key;
  const verified = new Set(findings.filter(f => f.confidence === 'C3' && !f.sensitive && f.severity !== 'P0'));
  const results = cases.map(({ name, rule, rules = [rule], path, lines, requires = [], severity, concept }) => {
    const locations = lines ? [{ path, lines }, ...requires] : requires;
    const hit = [...verified].find(f => rules.includes(f.rule) && f.paths.includes(path) &&
      (lines || f.concept === concept) &&
      locations.every(location => f.evidence.some(e => e.path === location.path && location.lines.includes(e.line))));
    if (hit) verified.delete(hit);
    return { name, rule, severity, detected: Boolean(hit), actual: hit?.severity, severityMatches: hit?.severity === severity };
  });
  const falsePositives = [...verified].filter(f => f.paths.every(path => controls.includes(path))).length;
  return { results, detected: results.filter(r => r.detected).length, total: cases.length,
    correctSeverity: results.filter(r => r.severityMatches).length, falsePositives, unmatched: verified.size - falsePositives };
}
