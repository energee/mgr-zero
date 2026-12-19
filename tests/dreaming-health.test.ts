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

it('distinguishes grouped private findings from reports and keeps both alerts visible', () => {
  const grouped = { ...run, restricted: { P3: 1 }, observations: { P3: 2 }, alerts: { P3: 2 } };
  const text = health({ ...base, latest: { ...latest, run: grouped }, recent: [grouped] });
  expect(text).toContain('P3 | 0 | — | — | 1 (2 reports) |');
  expect(text).toContain('/runs/23/attempts/1) | 1 | 0 | — | 2 |');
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

it('warns about returned findings without treating a closed issue as resolved or a missing sample as zero', () => {
  const row = { ...finding, issue: 31, status: 'resolved', confidence: 'C3' };
  const state = { records: [row, { ...row, status: 'regressed', issue: 32 }, { ...row, status: 'closed', issue: 33 }] };
  const text = health({ ...base, latest: { state, run: { ...run, findings: [row] } }, week: undefined,
    month: { state: { records: [finding, finding] } } });
  expect(text).toContain('Recheck resolved findings seen again: #31');
  expect(text).toContain('Marked regressed: #32');
  expect(text).toContain('1 marked resolved');
  expect(text).toContain('P2 | 1 | — | ↓ 1');
  expect(() => health({ ...base, latest: { state, run: { ...run, approved: ['@everyone'] } }, week: undefined, month: undefined })).toThrow();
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
