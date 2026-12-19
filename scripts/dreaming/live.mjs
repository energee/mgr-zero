import { join } from 'node:path';
import { assess } from './gates.mjs';
import { compare } from './agreement.mjs';
import { privateMatches } from './triage.mjs';

export function groups(targets) {
  const batches = [];
  for (let i = 0; i < targets.length; i += 5) batches.push(targets.slice(i, i + 5));
  return batches;
}

export function checked(plan, bundle) {
  const { restricted, alerts, investigation, verification } = bundle;
  for (const counts of [restricted, alerts]) {
    if (Object.entries(counts).some(([k, v]) => !/^P[0-4]$/.test(k) || !Number.isSafeInteger(v) || v < 0 || v > (restricted[k] ?? 0))) {
      throw new Error('Invalid restricted counts');
    }
  }
  const findings = assess(plan, investigation, verification);
  if (findings.some(f => f.sensitive || f.severity === 'P0')) throw new Error('Unredacted review');
  return { findings, restricted, alerts };
}

// Rebuild the expected grid from Git, not from whichever artifacts arrived.
export function combined(plan, directory, read, previous) {
  const observations = {}, alerts = {};
  let matched = 0;
  const pairs = groups(plan.targets).map((targets, group) => {
    const tags = [];
    const pair = [1, 2].map(trial => {
      const name = `sample-${group}-${trial}.json`;
      const bundle = read(join(directory, name));
      const { receipts, privateTags = [] } = bundle;
      if (receipts.name !== name || receipts.date !== plan.date || receipts.rule !== plan.rule ||
          [receipts.discovery, receipts.verification].some(paths => JSON.stringify(paths) !== JSON.stringify(targets))) {
        throw new Error(`Incomplete or mismatched read receipts for ${name}`);
      }
      const result = checked({ ...plan, targets }, bundle);
      if (privateTags?.length > (result.restricted.P3 ?? 0)) throw new Error('Excess private comparison tags');
      tags.push(privateTags);
      for (const [severity, n] of Object.entries(result.restricted)) observations[severity] = (observations[severity] ?? 0) + n;
      for (const [severity, n] of Object.entries(result.alerts)) alerts[severity] = (alerts[severity] ?? 0) + n;
      return result.findings;
    });
    matched += privateMatches(tags[0], tags[1]);
    return pair;
  });
  const restricted = { ...observations };
  if (matched) restricted.P3 -= matched;
  return { ...compare(pairs, plan, previous), restricted, observations, alerts };
}
