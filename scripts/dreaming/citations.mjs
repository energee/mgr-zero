import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { outcomes } from './gates.mjs';

// Calibration samples are small and completely enumerated. Give reviewers a
// short opaque reference for each line instead of asking them to copy source.
export function citations({ head, targets }, cwd = process.cwd()) {
  const index = new Map();
  for (const path of targets) {
    const source = execFileSync('git', ['show', `${head}:${path}`], { cwd, encoding: 'utf8' });
    source.split(/\r?\n/).forEach((quote, i) => {
      if (!quote.trim()) return;
      const entry = { path, line: i + 1, quote };
      const id = createHash('sha256').update(JSON.stringify([head, entry])).digest('hex').slice(0, 10);
      if (index.has(id)) throw new Error('Calibration citation collision');
      index.set(id, entry);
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
