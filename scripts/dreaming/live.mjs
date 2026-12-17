import { join } from 'node:path';
import { assess } from './gates.mjs';
import { compare } from './agreement.mjs';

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
  const restricted = {}, alerts = {};
  const pairs = groups(plan.targets).map((targets, group) => [1, 2].map(trial => {
    const name = `sample-${group}-${trial}.json`;
    const bundle = read(join(directory, name));
    const { receipts } = bundle;
    if (receipts.name !== name || receipts.date !== plan.date || receipts.rule !== plan.rule ||
        [receipts.discovery, receipts.verification].some(paths => JSON.stringify(paths) !== JSON.stringify(targets))) {
      throw new Error(`Incomplete or mismatched read receipts for ${name}`);
    }
    const result = checked({ ...plan, targets }, bundle);
    // These are observations, not unique defects. Never export restricted identities for matching.
    for (const [severity, count] of Object.entries(result.restricted)) restricted[severity] = (restricted[severity] ?? 0) + count;
    for (const [severity, count] of Object.entries(result.alerts)) alerts[severity] = (alerts[severity] ?? 0) + count;
    return result.findings;
  }));
  return { ...compare(pairs, plan, previous), restricted, alerts };
}
