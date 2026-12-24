import { expect, it } from 'vitest';
import { health } from '../scripts/dreaming/health.mjs';
import { coverageSummary, pendingTriage } from '../scripts/dreaming/ledger.mjs';
import { compare } from '../scripts/dreaming/agreement.mjs';
import { reconcilePin } from '../scripts/dreaming/pinned.mjs';

const repo = 'example/demo';
const key = 'dreaming:health';
const title = 'Dreaming — Repository Health';
const base = { repo, complete: true, attempt: '23-1' };
const run = { run: '23-1', head: 'a'.repeat(40), date: '2026-12-10', targets: ['src/order.ts'], findings: [], approved: [], restricted: {}, alerts: {} };
const finding = { severity: 'P2', status: 'verified', rule: 'CON-002', concept: 'order-price', firstSeen: '2026-12-01' };
const latest = { run, state: { records: [finding, { ...finding, severity: 'P1', issue: 13, status: 'reported' }] } };

it('orders by severity, counts verified shadow findings and distinguishes missing history from zero', () => {
  const text = health({ ...base, latest, week: { state: { records: [{ ...finding, status: 'resolved', issue: 9 }] } }, month: undefined });
  expect(text).toContain('Needs attention');
  expect(text).toContain('P2 | 1 | ↑ 1 | — | 0 |');
  expect(text.indexOf('#13')).toBeLessThan(text.indexOf('not filed'));
  expect(text).not.toContain('#9');
});

it('counts only genuinely empty audits and distinguishes missing lead data from zero', () => {
  const current = { ...run, leads: { duplicates: 0, conflicts: 3, recentFixes: 2 } };
  const text = health({ ...base, latest: { ...latest, run: current }, recent: [
    current, { ...run, run: '22-1', restricted: { P3: 1 } }, { ...run, run: '21-1', findings: [finding] },
  ] });
  expect(text).toContain('No public or private findings: **1/3**');
  expect(text).toContain('| 0 / 3 / 2 |');
  expect(text).toContain('/runs/22/attempts/1) | 1 | 0 | — | 0 | — |');
});

it('distinguishes grouped private findings from reports and keeps both alerts visible', () => {
  const grouped = { ...run, restricted: { P3: 1 }, observations: { P3: 2 }, alerts: { P3: 2 } };
  const text = health({ ...base, latest: { ...latest, run: grouped }, recent: [grouped] });
  expect(text).toContain('P3 | 0 | — | — | 1 (2 reports) |');
  expect(text).toContain('/runs/23/attempts/1) | 1 | 0 | — | 2 |');
});

it('counts an evidence-only pair once in both agreement views without promising filing credit', () => {
  const row = { ...finding, confidence: 'C3' };
  const paired = { ...run, findings: [row, { ...row, rule: 'CON-005' }],
    stats: { total: 1, both: 1, evidenceOnly: 1, contradictory: 1 } };
  const text = health({ ...base, latest: { ...latest, run: paired }, recent: [paired] });
  expect(text).toContain('Evidence-only matches: **1**');
  expect(text).toContain('earn no filing credit');
  expect(text).toContain('/runs/23/attempts/1) | 1 | 1 | 1 | 0 |');
});

it('distinguishes a shared discovery from permission to file a disputed classification', () => {
  const conflict = { ...finding, confidence: 'C2', status: 'observed', conflict: true };
  const recalculated = [{ run: '22-1', originalTotal: 2, originalBoth: 0, total: 1, both: 1, contradictory: 1 }];
  const text = health({ ...base, latest: { state: { records: [conflict], recalculated },
    run: { ...run, findings: [conflict], stats: { total: 1, both: 1, contradictory: 1 } } }, recent: [run] });
  expect(text).toContain('Conflict · filing blocked');
  expect(text).toContain('1/1 · conflicts: 1');
  expect(text).toContain('Conflicts: **1**');
});
it('shows replayed discovery counts without changing the live review or its confirmation history', () => {
  const recalculated = [{ run: '22-1', originalTotal: 2, originalBoth: 0, total: 1, both: 1 }];
  const old = { ...run, run: '22-1', findings: [finding, finding], stats: { both: 0 } };
  const text = health({ ...base, latest: { state: { records: [], recalculated }, run }, recent: [run, old] });
  expect(text).toContain('/runs/22/attempts/1) | 1 | 1 | 1 | 0 |');
  expect(text).toContain('/runs/22/attempts/1) | 0/2 | 1/1 |');
  expect(text).toContain('No public findings in this snapshot');
  expect(text).not.toContain('3/3 |');
});

it('does not call a missing, failed, scoped or stale snapshot healthy', () => {
  const clean = { state: { records: [] }, run };
  const options = { ...base, latest: clean, week: undefined, month: undefined };
  expect(health(options)).toContain('Healthy');
  expect(health({ ...options, latest: undefined })).toContain('Unknown');
  expect(health({ ...options, complete: false })).toContain('Unknown');
  expect(health({ ...options, attempt: '24-1' })).toContain('Unknown');
  expect(health({ ...options, attempt: '23-2' })).toContain('Healthy');
  expect(health({ ...options, latest: { ...clean, run: { ...run, rule: 'REG-001' } } })).not.toContain('Healthy');
  expect(health({ ...options, latest: { ...clean, run: { ...run, restricted: { P0: 1 } } } })).not.toContain('Critical — private triage required');
  const triage = pendingTriage(undefined, { P0: 1 }, '23-1', undefined);
  const restricted = health({ ...options, complete: false, latest: { state: { ...clean.state, triage }, run: { ...run, restricted: { P0: 1 } } } });
  expect(pendingTriage(triage, {}, '24-1', '22-1')).toEqual(triage);
  expect(pendingTriage(triage, {}, '24-1', '23-1')).toBeUndefined();
  expect(pendingTriage(triage, { P1: 1 }, '24-1', '23-1')).toEqual({ run: '24-1', severity: 'P1' });
  expect(restricted).toContain('Critical — private triage required');
  expect(restricted).toContain('P0 | 0 | — | — | 1 |');
});

it('separates current-blob coverage, paired confirmations, linked issues and scoped history', () => {
  const plan = { inventory: ['a', 'b', 'c'], highRisk: ['a', 'b'], targets: ['a'], blobs: { a: '1', b: '2', c: '3' } };
  const coverage = coverageSummary(plan, { a: { blob: '1', receipts: true }, b: { blob: 'old', receipts: true }, c: { blob: '3' } });
  const row = { ...finding, id: 'price', confidence: 'C3', verdict: 'confirmed', evidence: [], issue: 42, status: 'reported' };
  const shadow = { ...row, id: 'fee', concept: 'order-fee', rule: 'CON-001', issue: undefined, status: 'verified' };
  const result = compare([[[row, shadow], [row]]], { ...plan, runNumber: 1 });
  const snapshot = { ...run, findings: [row, shadow], scoped: true, approved: ['CON-002'], stats: result.stats, coverage };
  const options = { ...base, latest: { run: snapshot, state: { records: snapshot.findings, comparison: result.comparison } },
    recent: [snapshot], previous: { records: [{ ...row, status: 'closed' }] },
    botIssues: [{ number: 42, body: '<!-- dreaming:finding:abc -->' }], week: undefined, month: undefined };
  const text = health(options);
  expect(text).toContain('**67%** · 2/3');
  expect(text).toContain('**33%** · 1/3');
  expect(text).toMatch(/High risk in scope.*50%.*1\/2/);
  expect(text).toContain('●○○ 1/3 | #42');
  expect(text).toContain('○○○ 0/3 | Shadow');
  expect(text).toContain('1 bot-created');
  expect(text).toContain('1 reopened');
  expect(text).toContain('/actions/runs/23/attempts/1');
  expect(text).not.toContain('NaN');
});

it('distinguishes verified records from distinct fixing PRs and label-only decisions', () => {
  const resolution = { head: run.head, date: run.date, prs: [72] };
  const row = { ...finding, status: 'resolved', resolution };
  const records = [row, { ...row, issue: 7 }, { ...finding, issue: 8, status: 'resolved' }];
  const text = health({ ...base, latest: { state: { records }, run } });
  expect(text).toContain('Verified resolutions: 2 findings across 1 merged PR');
  expect(text).toContain('#7 · [#72](https://github.com/example/demo/pull/72)');
  expect(text).toContain(`/commit/${run.head}`);
  expect(text).toContain('Outstanding across all audits (0)');
});

it('warns about returned findings without treating a closed issue as resolved or a missing sample as zero', () => {
  const row = { ...finding, issue: 31, status: 'resolved', confidence: 'C3' };
  const state = { records: [row, { ...row, status: 'regressed', issue: 32 }, { ...row, status: 'closed', issue: 33 }] };
  const text = health({ ...base, latest: { state, run: { ...run, findings: [row] } }, week: undefined,
    month: { state: { records: [finding, finding] } } });
  expect(text).toContain('Recheck resolved findings seen again: #31');
  expect(text).toContain('Marked regressed: #32');
  expect(text).toContain('1 marked resolved');
  expect(text).toContain('P2 | 2 | — | → 0');
  expect(text).toContain('#33 · closed, awaiting verification');
  expect(() => health({ ...base, latest: { state, run: { ...run, approved: ['@everyone'] } }, week: undefined, month: undefined })).toThrow();
});

const production = {
  date: '2026-12-09', requests: 1200, errors: 12, commands: 800, commandErrors: 4,
  p95: 450, baselineP95: 200, cold: 3, alerts: [],
};

it('shows daily production metrics and severity-sorted signals without granting finding credit', () => {
  const alerts = [
    { kind: 'cold', severity: 'P3', route: null, count: 0 },
    { kind: 'recurring', severity: 'P2', route: '/cellar/vessels/[id]', count: 3 },
    { kind: 'route', severity: 'P2', route: '/api/command', count: 12 },
    { kind: 'command', severity: 'P2', route: '/api/command', count: 4 },
    { kind: 'latency', severity: 'P3', route: null, count: 0 },
    { kind: 'deployment', severity: 'P3', route: null, count: 0 },
  ];
  const text = health({ ...base, latest: { run, state: { records: [], production: { ...production, alerts } } } });
  expect(text).toContain('Needs attention — production signals');
  expect(text).toContain('2026-12-09 UTC · last complete day');
  expect(text).toContain('1200 requests');
  expect(text).toContain('800 commands');
  expect(text).toContain('450 ms');
  expect(text).toContain('200 ms');
  expect(text).toContain('3 starts');
  expect(text).toContain('12 occurrences');
  expect(text).toContain('4 occurrences');
  expect(text).toContain('3 affected days');
  expect(text).not.toContain('0 occurrences');
  expect(text.indexOf('| P2 |')).toBeLessThan(text.indexOf('| P3 |'));
  expect(text).toContain('not verified defects');
  expect(text).toContain('no confirmation or filing credit');
  expect(text).toContain('No public findings in this snapshot.');
  expect(text).toContain('P2 | 0 | — | — | 0 |');
});

it('marks stale or future production days visibly and omits absent production data', () => {
  const render = (snapshot: object | undefined) => health({ ...base, latest: { run, state: { records: [], production: snapshot } } });
  expect(render(undefined)).not.toContain('### Production health');
  expect(render(production)).toContain('Healthy');
  expect(render(production)).toContain('No production alerts for this day.');
  expect(render({ ...production, p95: null, baselineP95: null })).toContain('Function TTFB p95 | —');
  for (const date of ['2026-12-08', '2026-12-10', '2026-12-11']) {
    const text = render({ ...production, date });
    expect(text).toContain('Needs attention');
    expect(text).toContain('Stale snapshot');
    expect(text).toContain('expected 2026-12-09 UTC');
    expect(text).not.toContain('Healthy');
  }
});

it('uses the previous complete UTC day across year boundaries', () => {
  const text = health({ ...base, latest: {
    run: { ...run, date: '2027-01-01' },
    state: { records: [], production: { ...production, date: '2026-12-31' } },
  } });
  expect(text).toContain('2026-12-31 UTC · last complete day');
  expect(text).toContain('Healthy');
});

it('rejects arbitrary production alert output and invalid measurements', () => {
  const render = (snapshot: object) => health({ ...base, latest: { run, state: { records: [], production: snapshot } } });
  for (const snapshot of [
    { ...production, date: '2026-02-30' },
    { ...production, p95: -1 },
    { ...production, commands: 0.5 },
    { ...production, alerts: [{ kind: 'raw error text', severity: 'P2', route: null, count: 0 }] },
    { ...production, alerts: [{ kind: 'route', severity: 'P2', route: '/orders?secret=value', count: 1 }] },
    { ...production, alerts: [{ kind: 'route', severity: 'P2', route: '/orders/../admin', count: 1 }] },
  ]) expect(() => render(snapshot)).toThrow();
});

const section = '<!-- dreaming:health:begin -->\nold\n<!-- dreaming:health:end -->';
const original = { number: 7, title, user: { login: 'github-actions[bot]' }, body: `before\n${section}\nnotes`, state: 'open' };
function fixture(issues: typeof original[], pins: number[], current = issues[0]) {
  const writes: string[][] = [];
  const gh = (...args: string[]) => {
    if (args[1] === 'graphql') return JSON.stringify({ data: { repository: { pinnedIssues: { nodes: pins.map(number => ({ issue: { number } })) } } } });
    if (args[1] === 'list') return JSON.stringify(issues);
    if (args[1] === '--paginate') return JSON.stringify([issues]);
    if (args[0] === 'api') return JSON.stringify(current);
    writes.push(args);
    return 'https://github.com/example/demo/issues/8';
  };
  return { refresh: (markdown = 'new', sectionKey = key) => reconcilePin({ gh, key, title, repo, markdown, sectionKey }), writes };
}

it('keeps calibration separate from health and never creates an issue for a benchmark', () => {
  const calibration = 'dreaming:calibration';
  const absent = fixture([], []);
  expect(() => absent.refresh('first', calibration)).toThrow(/maintenance audit/);
  expect(absent.writes).toEqual([]);
  const first = fixture([original], [7]);
  first.refresh('first', calibration);
  const body = first.writes[0][4];
  expect(body).toContain(section);
  const daily = fixture([{ ...original, body }], [7]);
  daily.refresh('healthy');
  const refreshed = daily.writes[0][4];
  expect(refreshed).toContain('first');
  const next = fixture([{ ...original, body: refreshed }], [7]);
  next.refresh('incomplete', calibration);
  expect(next.writes[0][4]).toBe(refreshed.replace('first', 'incomplete'));
  expect(next.writes[0][4]).toContain('healthy');
  expect(next.writes[0][4]).toContain('notes');
  const damaged = fixture([{ ...original, body: body.replace('dreaming:calibration:end', 'wrong') }], [7]);
  expect(() => damaged.refresh('new', calibration)).toThrow(/Damaged/);
});

it('creates one dashboard, pins it and never evicts other pins', () => {
  const first = fixture([], [1]);
  expect(first.refresh()).toContain('/issues/8');
  expect(first.writes.map(args => args[1])).toEqual(['create', 'pin']);
  const full = fixture([], [1, 2, 3]);
  expect(() => full.refresh()).toThrow(/No available/);
  expect(full.writes).toEqual([]);
});

it('preserves notes on renamed dashboards, does nothing on replay and recovers a missing pin', () => {
  const renamed = fixture([{ ...original, title: 'Renamed' }], [7]);
  renamed.refresh();
  expect(renamed.writes).toHaveLength(1);
  expect(renamed.writes[0]).toContain(original.body.replace('old', 'new'));
  const same = fixture([original], [7]);
  same.refresh('old');
  expect(same.writes).toEqual([]);
  const unpinned = fixture([original], []);
  unpinned.refresh('old');
  expect(unpinned.writes.map(args => args[1])).toEqual(['pin']);
});

it('ignores contributor title and marker collisions during both creation and update', () => {
  const foreign = { ...original, number: 9, user: { login: 'contributor' } };
  const first = fixture([foreign], []);
  first.refresh();
  expect(first.writes.map(args => args[1])).toEqual(['create', 'pin']);
  const existing = fixture([original, foreign], [7]);
  existing.refresh();
  expect(existing.writes[0].slice(0, 3)).toEqual(['issue', 'edit', '7']);
});

it('refuses ambiguous, edited, closed or damaged dashboards', () => {
  for (const client of [fixture([original, { ...original, number: 9 }], []),
    fixture([original], [], { ...original, body: 'concurrent edit' }),
    fixture([{ ...original, state: 'closed' }], []),
    fixture([{ ...original, body: '<!-- dreaming:health:begin -->\nnotes' }], [])]) {
    expect(() => client.refresh()).toThrow();
    expect(client.writes).toEqual([]);
  }
});
