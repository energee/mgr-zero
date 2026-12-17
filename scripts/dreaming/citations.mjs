import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { outcomes } from './gates.mjs';

// The response envelope pins the commit. Within it, path:line is unique.
export function citations({ head, targets }, cwd = process.cwd()) {
  const index = new Map();
  for (const path of targets) {
    const source = execFileSync('git', ['show', `${head}:${path}`], { cwd, encoding: 'utf8' });
    source.split(/\r?\n/).forEach((quote, i) => {
      if (!quote.trim()) return;
      const line = i + 1;
      index.set(`${path}:${line}`, { path, line, quote });
    });
  }
  return index;
}

export function expand(index, investigation, verification) {
  function resolve(ids) {
    return ids.map(id => {
      if (!index.has(id)) throw new Error('Unknown calibration citation');
      return index.get(id);
    });
  }
  for (const finding of investigation.findings) finding.evidence = resolve(finding.evidence);
  for (const row of verification.verdicts) {
    row.evidence = resolve(row.evidence);
    row.refutation.evidence = resolve(row.refutation.evidence);
    if (Object.hasOwn(row.refutation, 'outcome')) throw new Error('Unexpected second verdict');
    row.refutation.outcome = outcomes[row.verdict];
  }
}

if (import.meta.main) {
  const read = path => JSON.parse(readFileSync(path, 'utf8'));
  const index = citations(read('plan.json'));
  const investigation = read('investigation.json');
  const verification = read('verification.json');
  expand(index, investigation, verification);
  writeFileSync('investigation.json', JSON.stringify(investigation));
  writeFileSync('verification.json', JSON.stringify(verification));
}
