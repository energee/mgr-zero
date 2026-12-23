import { describe, expect, it } from 'vitest';
import { compare, describe as summarize } from '../scripts/dreaming/agreement.mjs';
import { advance } from '../scripts/dreaming/ledger.mjs';

const plan = { targets: ['src/total.js'], blobs: { 'src/total.js': 'a'.repeat(40) }, rule: '' };

function finding(id = 'a', overrides = {}) {
  return { id, rule: 'CON-002', concept: 'total', paths: ['src/total.js'],
    title: 'Total differs', impact: 'Wrong total', expected: 'Same total', fix: 'Use the shared total',
    risk: 'Low', acceptance: 'Totals agree', sensitive: false, verdict: 'confirmed', severity: 'P2',
    confidence: 'C3', evidence: [{ path: 'src/total.js', line: 1 }], ...overrides };
}

function assessedPairs(a = [finding()], b = [finding()]) {
  return [[a, b]];
}

function partitionFixture() {
  const vessel = { path: 'lib/mgr/vessel-detail-view.ts', line: 43 };
  const water = { path: 'lib/mgr/water-profiles-view.ts', line: 100 };
  const context = { path: water.path, line: 39 };
  const owner = { path: 'lib/mgr/quantity-input.ts', line: 18 };
  const duplicate = (id: string, paths: string[], sites: typeof vessel[], checked = sites) => ({
    ...finding(id, { rule: 'DUP-005', paths, evidence: sites }), duplicateProof: { sites, checked },
  });
  const group = duplicate('grouped', [vessel.path, water.path],
    [vessel, water, owner, context], [vessel, water, owner]);
  const members = [
    duplicate('vessel', [vessel.path], [vessel, owner]),
    duplicate('water', [water.path], [water, context, owner]),
  ];
  const scope = { ...plan, targets: group.paths, blobs: {
    [vessel.path]: 'vessel-blob', [water.path]: 'water-blob',
  } };
  return { group, members, scope, vessel, water, owner, context };
}

describe('blind audit agreement', () => {
  it('retains the issue and decision when a verified site changes or disappears', () => {
    const linked = { ...finding(), issue: 12, status: 'intentional', firstSeen: '2026-01-01' };
    let state = { records: [linked], coverage: {} };
    for (const behaviorId of ['first', 'edited', undefined, 'restored']) {
      const row = finding('a', { behaviorId });
      const result = compare(assessedPairs([row], [row]), plan);
      const next = advance({ ...plan, date: '2026-12-22' }, result.findings, state, {}, ['CON-002']);
      expect(next.state.records).toMatchObject([{ issue: 12, status: 'intentional', firstSeen: '2026-01-01' }]);
      expect(next.added.size).toBe(0);
      state = next.state;
    }
  });

  it('requires three distinct comparable blind confirmations before offering an issue', () => {
    const run = (runNumber: number, previous?: unknown, rule = '') =>
      compare(assessedPairs(), { ...plan, runNumber, rule }, previous);
    const eligible = (result: { findings: unknown[] }, approved = ['CON-002']) =>
      advance({ ...plan, date: '2026-12-17' }, result.findings, { records: [], coverage: {} }, {}, approved).eligible;
    const first = run(11);
    const retry = run(11, first.comparison);
    const other = run(12, retry.comparison, 'CON-002');
    const second = run(13, other.comparison);
    const third = run(14, second.comparison);
    for (const result of [first, retry, other, second]) expect(eligible(result)).toEqual([]);
    expect(eligible(third)).toMatchObject([{ id: 'a', streak: 3 }]);
    expect(eligible(third, [])).toEqual([]);
    expect(summarize(third.stats)).toContain('1 at 3/3');
    expect(run(15, third.comparison).stats.persistence).toEqual([0, 0, 1]);
    expect(() => run(12, third.comparison)).toThrow('stale audit run');
    const legacy = { version: 1, history: third.comparison.history.map(entry =>
      ({ key: entry.key, rows: entry.rows?.map((row: unknown[]) => row.slice(0, 2)) })) };
    expect(run(15, legacy).stats.persistence).toEqual([1, 0, 0]);
  });

  it('breaks persistence on a miss, conflicting or weak review, changed severity or changed source', () => {
    const first = compare(assessedPairs(), { ...plan, runNumber: 1 });
    const second = compare(assessedPairs(), { ...plan, runNumber: 2 }, first.comparison);
    const weak = finding('a', { confidence: 'C2' });
    const changed = finding('a', { severity: 'P1' });
    for (const pairs of [[], assessedPairs([finding()], []), assessedPairs([weak]), assessedPairs([changed]),
      assessedPairs([changed], [changed]), [[[finding()], []], [[], [finding()]]]]) {
      const interrupted = compare(pairs, { ...plan, runNumber: 3 }, second.comparison);
      expect(interrupted.stats.persistence[2]).toBe(0);
      expect(compare(assessedPairs(), { ...plan, runNumber: 4 }, interrupted.comparison).stats.persistence).toEqual([1, 0, 0]);
    }
    const changedSource = { ...plan, runNumber: 3, blobs: { 'src/total.js': 'new' } };
    expect(compare(assessedPairs(), changedSource, second.comparison).stats.persistence).toEqual([1, 0, 0]);
  });

  it('deduplicates across shards and reviewers, unions evidence and retains every distinct discovery', () => {
    const a = finding('shared');
    const another = finding('shared', { evidence: [{ path: 'src/caller.js', line: 8 }] });
    const pairs = [
      [[a, finding('a-only')], []],
      [[a], [another, finding('b-only', { verdict: 'refuted', confidence: 'C0' })]],
    ];
    const before = structuredClone(pairs);
    const result = compare(pairs, plan);
    expect(result.stats).toMatchObject({ total: 3, both: 1, aOnly: 1, bOnly: 1, contradictory: 0 });
    expect(result.findings.map(f => f.id)).toEqual(['shared', 'a-only', 'b-only']);
    expect(result.findings[0].evidence).toEqual([
      { path: 'src/caller.js', line: 8 }, { path: 'src/total.js', line: 1 },
    ]);
    expect(result.findings[1]).toMatchObject({ verdict: 'confirmed', confidence: 'C3' });
    expect(result.findings[2]).toMatchObject({ verdict: 'refuted', confidence: 'C0' });
    expect(pairs).toEqual(before);
  });

  it('reconciles a grouped duplicate into its exact independently checked owner-backed partition', () => {
    const { group, members, scope, vessel, water, owner, context } = partitionFixture();
    const pairs = [[[group, finding('normal')], [...members, finding('normal'), finding('b-only')]]];
    const before = structuredClone(pairs);
    const result = compare(pairs, { ...scope, runNumber: 50 });
    expect(result.stats).toMatchObject({ total: 4, both: 3, aOnly: 0, bOnly: 1, contradictory: 0,
      persistence: [1, 0, 0] });
    expect(result.findings.map(f => f.id)).toEqual(['vessel', 'water', 'normal', 'b-only']);
    expect(result.findings[0]).toMatchObject({ paths: [vessel.path], evidence: [owner, vessel], streak: 0 });
    expect(result.findings[1]).toMatchObject({ paths: [water.path], evidence: [owner, context, water], streak: 0 });
    expect(result.findings[0].duplicateProof.checked).not.toContainEqual(context);
    expect(result.findings[1].duplicateProof.checked).not.toContainEqual(context);
    expect(pairs).toEqual(before);
    const reversed = compare([[members.toReversed(), [group]]], scope);
    expect(reversed.stats).toMatchObject({ total: 2, both: 2, contradictory: 0 });
    expect(reversed.findings.map(f => f.id).sort()).toEqual(['vessel', 'water']);
    expect(reversed.comparison.history[0].rows).toEqual(compare([[[group], members]], scope).comparison.history[0].rows);
  });

  it('retains grouped contradictions and minimum confidence without carrying or inventing streaks', () => {
    const { group, members, scope } = partitionFixture();
    const exact = compare([[members, members]], { ...scope, runNumber: 48 });
    const prior = compare([[members, members]], { ...scope, runNumber: 49 }, exact.comparison);
    expect(prior.stats.persistence).toEqual([0, 2, 0]);
    const normalized = compare([[[group], members]], { ...scope, runNumber: 50 }, prior.comparison);
    expect(normalized.findings.map(f => f.streak)).toEqual([0, 0]);
    expect(compare([[members, members]], { ...scope, runNumber: 51 }, normalized.comparison).stats.persistence).toEqual([2, 0, 0]);
    const contradicted = compare([[[{ ...group, severity: 'P1' }], members]], scope);
    expect(contradicted.stats).toMatchObject({ both: 2, contradictory: 2 });
    expect(contradicted.findings).toMatchObject([
      { verdict: 'uncertain', severity: 'P1', confidence: 'C2', streak: 0 },
      { verdict: 'uncertain', severity: 'P1', confidence: 'C2', streak: 0 },
    ]);
    for (const verdict of ['refuted', 'uncertain']) {
      expect(compare([[[{ ...group, verdict }], members]], scope).stats.contradictory).toBe(2);
    }
    const weaker = compare([[[{ ...group, confidence: 'C1' }], members]], scope);
    expect(weaker.stats.contradictory).toBe(0);
    expect(weaker.findings.map(f => f.confidence)).toEqual(['C1', 'C1']);
  });

  it('leaves exact identities alone even when an owner-backed partition is also present', () => {
    const { group, members, scope } = partitionFixture();
    const exact = compare([[[group], [group, ...members]]], { ...scope, runNumber: 1 });
    expect(exact.stats).toMatchObject({ total: 3, both: 1, bOnly: 2 });
    expect(exact.findings[0]).toMatchObject({ id: 'grouped', streak: 1 });
    expect(exact.findings[0]).not.toHaveProperty('reconciled');
    const exactMember = compare([[[group, members[0]], members]], scope);
    expect(exactMember.stats).toMatchObject({ total: 3, both: 1, aOnly: 1, bOnly: 1 });
  });

  it.each([
    'partial partition', 'overlapping partition', 'competing groups', 'different rule', 'different affected site',
    'shared supporting line only', 'different owner', 'owner not directly checked', 'affected site not directly checked',
    'no provenance', 'no external owner',
  ])('refuses grouped reconciliation for %s', scenario => {
    const { group, members, scope, water, owner, context } = partitionFixture();
    const a = [group];
    let b = members;
    if (scenario === 'partial partition') b = members.slice(0, 1);
    if (scenario === 'overlapping partition') b = [...members, { ...members[0], id: 'alternative' }];
    if (scenario === 'competing groups') a.push({ ...group, id: 'alternative' });
    if (scenario === 'different rule') b = [members[0], { ...members[1], rule: 'DUP-003' }];
    if (scenario === 'different affected site') {
      const other = { ...water, line: 101 };
      b[1] = { ...b[1], duplicateProof: { sites: [other, context, owner], checked: [other, context, owner] } };
    }
    if (scenario === 'shared supporting line only') {
      const other = { ...water, line: 101 };
      b[1] = { ...b[1], duplicateProof: { sites: [other, water, context, owner], checked: [other, water, context, owner] } };
    }
    if (scenario === 'different owner') {
      b[1] = { ...b[1], duplicateProof: { sites: [water, context, { ...owner, line: 19 }],
        checked: [water, context, { ...owner, line: 19 }] } };
    }
    if (scenario === 'owner not directly checked') group.duplicateProof.checked = group.duplicateProof.checked.filter(e => e.path !== owner.path);
    if (scenario === 'affected site not directly checked') group.duplicateProof.checked = group.duplicateProof.checked.filter(e => e.line !== water.line);
    if (scenario === 'no provenance') Reflect.deleteProperty(group, 'duplicateProof');
    if (scenario === 'no external owner') {
      for (const f of [group, ...members]) {
        f.duplicateProof.sites = f.duplicateProof.sites.filter(e => e.path !== owner.path);
        f.duplicateProof.checked = f.duplicateProof.checked.filter(e => e.path !== owner.path);
      }
    }
    const result = compare([[a, b]], { ...scope, runNumber: 50 });
    expect(result.stats.both).toBe(0);
    expect(result.findings.every(f => !f.reconciled && f.streak === 0)).toBe(true);
    expect(result.findings.some(f => f.id === group.id)).toBe(true);
  });

  it('never reconciles across groups or accepts restricted partition members', () => {
    const { group, members, scope } = partitionFixture();
    expect(compare([[[group], []], [[], members]], scope).stats).toMatchObject({ total: 3, both: 0 });
    for (const restricted of [{ sensitive: true }, { severity: 'P0' }]) {
      expect(() => compare([[[group], [{ ...members[0], ...restricted }, members[1]]]], scope))
        .toThrow('expected assessed nonrestricted findings');
    }
  });

  it.each([
    { rule: 'DUP-004' },
    { verdict: 'refuted', confidence: 'C0' },
    { verdict: 'uncertain', confidence: 'C2' },
    { severity: 'P1' },
    { severity: 'P4' },
  ])('does not allow a contradictory assessment to file automatically: %j', alternative => {
    const a = finding();
    const b = finding('a', { ...alternative, title: 'Different account', evidence: [{ path: 'src/total.js', line: 9 }] });
    const result = compare(assessedPairs([a], [b]), plan);
    expect(result.stats).toMatchObject({ total: 1, both: 1, contradictory: 1 });
    const merged = result.findings[0];
    expect(merged.verdict).toBe('uncertain');
    expect(Number(merged.confidence[1])).toBeLessThanOrEqual(2);
    expect(merged.evidence).toEqual([{ path: 'src/total.js', line: 1 }, { path: 'src/total.js', line: 9 }]);
    expect(merged.severity).toBe(alternative.severity === 'P1' ? 'P1' : 'P2');
  });

  it('does not count opposite reviewers of different assignments as a matching blind pair', () => {
    const cross = finding('cross', { paths: ['src/total.js', 'src/caller.js'] });
    const result = compare([[[cross], []], [[], [cross]]], plan);
    expect(result.stats).toMatchObject({ total: 1, both: 0, crossOnly: 1, aOnly: 0, bOnly: 0 });
    expect(summarize(result.stats)).toContain('different groups only 1');
  });

  it('caps contradictions within repeated shards even when the other reviewer did not discover the finding', () => {
    const result = compare([
      [[finding()], []],
      [[finding('a', { severity: 'P1' })], []],
    ], plan);
    expect(result.stats).toMatchObject({ total: 1, both: 0, aOnly: 1, bOnly: 0, contradictory: 1 });
    expect(result.findings[0]).toMatchObject({ verdict: 'uncertain', severity: 'P1', confidence: 'C2' });
  });

  it('uses the lower assessed confidence without treating a confidence difference as a contradictory verdict', () => {
    const result = compare(assessedPairs([finding()], [finding('a', { confidence: 'C1' })]), plan);
    expect(result.findings[0]).toMatchObject({ verdict: 'confirmed', confidence: 'C1' });
    expect(result.stats.contradictory).toBe(0);
  });

  it('measures repeated identities and changed assessments against the last comparable run', () => {
    const first = compare(assessedPairs([finding('a'), finding('b'), finding('missing')], []), plan);
    const second = compare(assessedPairs([], [finding('a'), finding('b', { severity: 'P1' }), finding('new')]), plan, first.comparison);
    expect(first.stats.repeatability).toEqual({ comparable: false });
    expect(second.stats.repeatability).toEqual({ comparable: true, previous: 3, current: 3,
      repeated: 2, added: 1, missing: 1, unchanged: 1, changed: 1 });
    // A third run compares with the second, not a union of everything ever seen.
    const third = compare(assessedPairs([finding('missing')], []), plan, second.comparison);
    expect(third.stats.repeatability).toMatchObject({ comparable: true, previous: 3, repeated: 0, added: 1, missing: 3 });
    expect(third.comparison.history).toHaveLength(1);
  });

  it('does not qualify a partial scope, changed target blob or different rule as comparable', () => {
    const broad = { targets: ['src/total.js', 'src/caller.js'],
      blobs: { ...plan.blobs, 'src/caller.js': 'b'.repeat(40) }, rule: '' };
    const first = compare(assessedPairs(), broad);
    expect(compare(assessedPairs(), plan, first.comparison).stats.repeatability).toEqual({ comparable: false });
    const changed = { ...broad, blobs: { ...broad.blobs, 'src/caller.js': 'c'.repeat(40) } };
    expect(compare(assessedPairs(), changed, first.comparison).stats.repeatability).toEqual({ comparable: false });
    expect(compare(assessedPairs(), { ...broad, rule: 'CON-002' }, first.comparison).stats.repeatability).toEqual({ comparable: false });
    const reordered = { ...broad, targets: [...broad.targets].reverse(), rule: undefined };
    expect(compare(assessedPairs(), reordered, first.comparison).stats.repeatability).toMatchObject({ comparable: true, repeated: 1 });
  });

  it('retains the last comparable cohort across intervening scopes', () => {
    const first = compare(assessedPairs(), plan);
    const other = compare(assessedPairs(), { ...plan, rule: 'CON-002' }, first.comparison);
    const last = compare(assessedPairs(), plan, other.comparison);
    expect(last.stats.repeatability).toMatchObject({ comparable: true, repeated: 1, unchanged: 1 });
    expect(last.comparison.history).toHaveLength(2);
  });

  it('detects changed contradictory accounts and changed confidence, not just the capped merged verdict', () => {
    const first = compare(assessedPairs([finding()], [finding('a', { verdict: 'uncertain', confidence: 'C2' })]), plan);
    const second = compare(assessedPairs([finding()], [finding('a', { severity: 'P3' })]), plan, first.comparison);
    expect(first.findings[0]).toMatchObject({ verdict: 'uncertain', severity: 'P2', confidence: 'C2' });
    expect(second.findings[0]).toMatchObject({ verdict: 'uncertain', severity: 'P2', confidence: 'C2' });
    expect(second.stats.repeatability).toMatchObject({ repeated: 1, unchanged: 0, changed: 1 });
    const confidence = compare(assessedPairs([finding('a', { confidence: 'C1' })], []), plan);
    expect(compare(assessedPairs(), plan, confidence.comparison).stats.repeatability).toMatchObject({ changed: 1, unchanged: 0 });
  });

  it('is insensitive to shard order, duplicate observations and prose changes', () => {
    const pairs = [assessedPairs([finding('a')], [finding('b')])[0], assessedPairs([finding('b')], [finding('a')])[0]];
    const first = compare(pairs, plan);
    const reordered = compare([[[], [finding('b', { title: 'Rephrased' }), finding('a'), finding('a')]]], plan, first.comparison);
    expect(reordered.stats.repeatability).toMatchObject({ repeated: 2, unchanged: 2, changed: 0 });
  });

  it('distinguishes missing comparable history from a comparable empty audit and reports disappearance', () => {
    const first = compare([[[], []]], plan);
    const second = compare([], plan, first.comparison);
    expect(summarize(first.stats)).toContain('no comparable history');
    expect(second.stats.repeatability).toEqual({ comparable: true, previous: 0, current: 0,
      repeated: 0, added: 0, missing: 0, unchanged: 0, changed: 0 });
    expect(summarize(second.stats)).toContain('0 repeated');
    expect(summarize(second.stats)).not.toContain('no comparable history');
    const populated = compare(assessedPairs(), plan);
    expect(compare([], plan, populated.comparison).stats.repeatability).toMatchObject({ previous: 1, current: 0, missing: 1 });
  });

  it('persists only digests and numeric metadata, never paths, prose or extra prior-state fields', () => {
    const privateWords = 'Untrusted dashboard <img src=x> prose';
    const scoped = { targets: ['sensitive-owner.js'], blobs: { 'sensitive-owner.js': 'pinned-blob' }, rule: 'CON-002' };
    const first = compare(assessedPairs([finding(privateWords, { title: privateWords })], []), scoped);
    const contaminated = { ...first.comparison, title: privateWords,
      history: first.comparison.history.map(entry => ({ ...entry, evidence: privateWords })) };
    const next = compare(assessedPairs([finding(privateWords)], []), scoped, contaminated);
    expect(next.stats.repeatability).toMatchObject({ comparable: true, repeated: 1 });
    const saved = JSON.stringify(next.comparison);
    expect(saved).not.toContain(privateWords);
    expect(saved).not.toContain('sensitive-owner');
    expect(saved).not.toContain('pinned-blob');
    expect(saved).not.toContain('CON-002');
    expect(summarize({ ...next.stats, title: privateWords })).not.toContain(privateWords);
    expect(summarize(undefined)).toBe('Blind agreement: unavailable.');
    expect(() => summarize({ ...next.stats, total: privateWords })).toThrow('invalid summary count');
  });

  it('bounds retained cohorts and forgets old scopes rather than mixing their findings', () => {
    let previous = compare(assessedPairs(), { ...plan, blobs: { 'src/total.js': '0' } }).comparison;
    for (let i = 1; i < 40; i++) {
      previous = compare(assessedPairs(), { ...plan, blobs: { 'src/total.js': String(i) } }, previous).comparison;
    }
    expect(previous.history).toHaveLength(32);
    expect(compare(assessedPairs(), { ...plan, blobs: { 'src/total.js': '0' } }, previous).stats.repeatability.comparable).toBe(false);
    expect(compare(assessedPairs(), { ...plan, blobs: { 'src/total.js': '39' } }, previous).stats.repeatability.comparable).toBe(true);
  });

  it('bounds total retained rows and never truncates a large audit into a misleading comparable sample', () => {
    const many = Array.from({ length: 4097 }, (_, i) => finding(String(i)));
    const first = compare(assessedPairs(), plan);
    const large = compare(assessedPairs(many, []), plan, first.comparison);
    expect(large.findings).toHaveLength(4097);
    expect(large.stats).toMatchObject({ total: 4097, historyLimited: true });
    expect(large.comparison.history).toHaveLength(1);
    expect(large.comparison.history[0].rows).toBeNull();
    expect(summarize(large.stats)).toContain('exceeds the history bound');
    expect(compare(assessedPairs(), plan, large.comparison).stats.repeatability.comparable).toBe(false);
    const left = compare(assessedPairs(many.slice(0, 2050), []), plan);
    const right = compare(assessedPairs(many.slice(0, 2050), []), { ...plan, rule: 'CON-002' }, left.comparison);
    expect(right.comparison.history).toHaveLength(1);
    expect(compare(assessedPairs(), plan, right.comparison).stats.repeatability.comparable).toBe(false);
  });

  it('fails closed when a reviewed target has no blob, state is malformed, or restricted findings reach the public comparator', () => {
    expect(() => compare(assessedPairs(), { ...plan, blobs: {} })).toThrow('every target needs a pinned blob');
    expect(() => compare(assessedPairs(), plan, { version: 1, history: [{ key: 'bad', rows: [] }] })).toThrow('invalid comparison cohort');
    for (const restricted of [finding('a', { sensitive: true }), finding('a', { severity: 'P0' })]) {
      expect(() => compare(assessedPairs([restricted], []), plan)).toThrow('expected assessed nonrestricted findings');
    }
  });
});
