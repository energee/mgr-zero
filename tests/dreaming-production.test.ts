import { expect, it } from 'vitest';
import { summarizeProduction } from '../scripts/dreaming/production.mjs';

const date = '2026-12-18';
const yesterday = '2026-12-17';
const count = (n: number, day = date) => ({ timestamp: `${day}T00:00:00.000Z`, vercel_function_invocation_count_count: n });
const failure = { ...count(1), route: '/api/command', httpStatus: '503', errorCode: 'private-detail', deploymentId: 'release-b' };
const sample = {
  date, routes: new Set(['/api/command', '/orders/[id]']), starts: [{ ...count(1000, '2026-12-12'), functionStartType: 'hot' },
    { ...count(100, yesterday), functionStartType: 'hot' }, { ...count(100), functionStartType: 'hot' }],
  commands: [count(20)], failures: [], p95: 150, baselineP95: 100, deployments: [], timings: [],
};

it('groups recurring errors by template, status and code, not by request or deployment', () => {
  const previous = { ...failure, ...count(1, yesterday), deploymentId: 'release-a' };
  const failures = [previous, { ...failure, ...count(3) }, { ...failure, ...count(2), route: '/orders/[id]' },
    { ...failure, ...count(2), route: '/orders/customer-name' }];
  const result = summarizeProduction({ ...sample, failures });
  expect(result).toMatchObject({ errors: 7, requests: 100, commands: 20, commandErrors: 3 });
  expect(result.alerts).toEqual(expect.arrayContaining([
    { kind: 'route', route: '/orders/[id]', severity: 'P2', count: 2 },
    { kind: 'command', route: '/api/command', severity: 'P2', count: 3 },
    { kind: 'recurring', route: '/api/command', severity: 'P3', count: 2 },
  ]));
  expect(JSON.stringify(result)).not.toMatch(/private-detail|release-|customer-name/);
  expect(summarizeProduction({ ...sample, failures: [previous, { ...failure, httpStatus: '500' }] }).alerts)
    .not.toContainEqual(expect.objectContaining({ kind: 'recurring' }));
});

it('requires enough traffic and two sustained days of elevated cold starts', () => {
  const cold = (day: string) => ({ ...count(10, day), functionStartType: 'cold' });
  const starts = [...sample.starts, cold(date)];
  expect(summarizeProduction({ ...sample, starts }).alerts.map((a: {kind:string}) => a.kind)).toEqual(['latency']);
  expect(summarizeProduction({ ...sample, starts: [...starts, cold(yesterday)] }).alerts)
    .toContainEqual(expect.objectContaining({ kind: 'cold' }));
  expect(summarizeProduction({ ...sample, starts: [sample.starts[0], count(49)] }).alerts).toEqual([]);
  expect(summarizeProduction({ ...sample, starts: [], commands: [], p95: null }).alerts).toEqual([]);
});

it('compares new deployment samples against prior traffic without publishing identifiers', () => {
  const deployments = [{ ...count(100), deploymentId: 'release-b' }];
  const timings = [{ ...deployments[0], vercel_function_invocation_ttfb_ms_p95: 150 }];
  const signal = expect.objectContaining({ kind: 'deployment' });
  expect(summarizeProduction({ ...sample, deployments, timings }).alerts).toContainEqual(signal);
  expect(summarizeProduction({ ...sample, deployments, failures: [{ ...failure, ...count(3) }] }).alerts).toContainEqual(signal);
  expect(summarizeProduction({ ...sample, deployments: [...deployments, { ...deployments[0], ...count(1, yesterday) }], timings }).alerts)
    .not.toContainEqual(signal);
});
