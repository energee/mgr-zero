import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { parse } from 'yaml';
import { privateMatches, privateTags } from '../scripts/dreaming/triage.mjs';

const script = join(process.cwd(), 'scripts/dreaming/audit.mjs');

function fixture(count: number) {
  const cwd = mkdtempSync(join(tmpdir(), 'dreaming-live-'));
  const env = { ...process.env, RUNNER_TEMP: cwd, AUDIT_DATE: '2026-04-02', AUDIT_SCOPE: '', AUDIT_RULE: '', DREAMING_TRIAGE_PUBLIC_KEY: '' };
  const run = (bin: string, ...args: string[]) => execFileSync(bin, args, { cwd, env, encoding: 'utf8', stdio: 'pipe' });
  const audit = (...args: string[]) => run('node', script, ...args);
  const save = (name: string, value: unknown) => writeFileSync(join(cwd, name), JSON.stringify(value));
  run('git', 'init', '-q');
  run('git', 'config', 'core.hooksPath', '/dev/null');
  mkdirSync(join(cwd, '.github'));
  save('.github/dreaming.json', { limit: 20, extensions: ['.ts'] });
  for (let i = 0; i < count; i++) writeFileSync(join(cwd, `${i}.ts`), `// round at checkout only\nreturn round(price) * ${i + 1};\n`);
  run('git', 'add', '.');
  run('git', '-c', 'user.email=a@example.invalid', '-c', 'user.name=Fixture', 'commit', '-qm', 'snapshot');
  return { cwd, env, run, audit, save, clean: () => rmSync(cwd, { recursive: true, force: true }) };
}

it('keeps the original assignment after metrics rotate, including an initially empty ledger', () => {
  const { run, audit, env, save, clean } = fixture(12);
  try {
    const targets = () => JSON.parse(audit('plan', '0')).targets;
    const original = targets();
    const rotate = (path: string) => {
      save('state.json', { runNumber: 42, coverage: {}, records: [{ rule: 'DUP-002', paths: [path], severity: 'P2', status: 'verified' }] });
      run('git', 'add', 'state.json');
      const tree = run('git', 'write-tree').trim();
      const sha = run('git', '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit-tree', tree, '-m', path).trim();
      run('git', 'update-ref', 'refs/remotes/origin/dreaming/metrics', sha);
      return sha;
    };
    const pin = rotate('9.ts');
    const pinned = targets();
    expect(pinned).not.toEqual(original);
    rotate('8.ts');
    expect(targets()).not.toEqual(pinned);
    Object.assign(env, { AUDIT_METRICS: pin });
    expect(targets()).toEqual(pinned);
    Object.assign(env, { GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'fixture/repo', GITHUB_RUN_NUMBER: '41',
      GITHUB_SHA: run('git', 'rev-parse', 'HEAD').trim() });
    expect(() => audit('publish', 'reviews')).toThrow(/newer audit already published/);
    Object.assign(env, { AUDIT_METRICS: '' });
    expect(targets()).toEqual(original);
  } finally { clean(); }
});

function liveReview({ cwd, env, run }: ReturnType<typeof fixture>) {
  symlinkSync(join(process.cwd(), 'scripts'), join(cwd, 'scripts'), 'dir');
  const runner = mkdtempSync(join(cwd, 'runner-'));
  const outputs = join(runner, 'outputs');
  Object.assign(env, { CALIBRATION: 'false', RUNNER_TEMP: runner, GITHUB_OUTPUT: outputs, EXECUTION_FILE: 'transcript.json' });
  const action = parse(readFileSync('scripts/dreaming/review/action.yml', 'utf8'));
  const step = (name: string) => run('bash', '-eo', 'pipefail', '-c',
    action.runs.steps.find((s: { name: string }) => s.name === name).run);
  return { step, outputs };
}

it('retries unread and out-of-range citations privately, without sharing proof across passes', () => {
  const repo = fixture(3);
  const { cwd, audit, save, clean } = repo;
  try {
    const { step, outputs } = liveReview(repo);
    save('plan.json', { ...JSON.parse(audit('plan', '0')), targets: ['0.ts'] });
    const hints = () => JSON.parse(readFileSync(join(cwd, 'plan.json'), 'utf8')).readAgain;
    const read = (path: string, limit = 2) => [
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', id: path, input: { file_path: path, limit } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: path,
        content: readFileSync(join(cwd, path), 'utf8').split('\n').slice(0, limit).join('\n') }] } },
    ];
    const result = (structured_output: object) => ({ type: 'result', subtype: 'success', is_error: false, structured_output });
    step('Start a fresh review');
    save('transcript.json', [...read('0.ts'), ...read('1.ts', 1), result({ findings: [
      { evidence: ['0.ts:1', '1.ts:2', '2.ts:1', 'untracked.ts:1', '0.ts:99'], title: 'Private candidate' },
    ] })]);
    expect(() => step('Save investigation result')).toThrow(/CITE_OUTSIDE_READ/);
    step('Start a fresh review');
    expect(hints()).toEqual([{ path: '1.ts', line: 2 }, { path: '2.ts', line: 1 }]);
    const finding = result({ findings: [{ evidence: ['0.ts:1', '1.ts:2', '2.ts:1'] }] });
    save('transcript.json', [...read('0.ts'), finding]);
    expect(() => step('Save investigation result')).toThrow(/CITE_UNREAD/);
    step('Start a fresh review');
    save('transcript.json', [...read('0.ts'), ...read('1.ts'), ...read('2.ts'), finding]);
    step('Save investigation result');
    expect(hints()).toEqual([]);
    save('transcript.json', [...read('0.ts'), result({ verdicts: [{ verdict: 'confirmed', evidence: ['0.ts:2'],
      refutation: { evidence: ['2.ts:2'] } }] })]);
    expect(() => step('Save verification result')).toThrow(/CITE_UNREAD/);
    step('Start a fresh review');
    expect(hints()).toEqual([]);
    save('transcript.json', [...read('0.ts'), ...read('1.ts'), ...read('2.ts'), finding]);
    step('Save investigation result');
    expect(hints()).toEqual([{ path: '2.ts', line: 2 }]);
    expect(readFileSync(outputs, 'utf8')).not.toContain('2.ts');
  } finally { clean(); }
});

it.each(['confirmed', 'refuted'])('retries a %s verdict missing direct evidence without sharing private proof', verdict => {
  const repo = fixture(2);
  const { cwd, audit, save, clean } = repo;
  try {
    const { step, outputs } = liveReview(repo);
    const plan = { ...JSON.parse(audit('plan', '0')), targets: ['0.ts'] };
    save('plan.json', plan);
    const base = { version: 1, head: plan.head, inspected: plan.targets };
    const first = { path: '0.ts', line: 2, quote: 'return round(price) * 1;' };
    const other = { path: '1.ts', line: 2, quote: 'return round(price) * 2;' };
    const finding = { rule: 'CON-002', concept: 'rounding', paths: ['0.ts', '1.ts'], title: 'Private rounding claim',
      impact: 'Wrong total', expected: 'Round at checkout', evidence: [first, other], fix: 'Round later',
      risk: 'Check credits', acceptance: 'Checkout matches', sensitive: true };
    const review = { finding: 0, verdict, severity: 'P2', confidence: 'C3', sensitive: true,
      evidence: verdict === 'confirmed' ? [first] : [],
      refutation: { attempt: 'Check both paths', reason: 'Private counterexample',
        evidence: verdict === 'confirmed' ? [other] : [],
        outcome: verdict === 'confirmed' ? 'survives' : 'refuted' } };
    save('investigation.json', { ...base, findings: [finding] });
    save('verification.json', { ...base, verdicts: [review] });
    expect(() => audit('validate')).toThrow(/independently check every finding path/);
    const hints = () => JSON.parse(readFileSync(join(cwd, 'plan.json'), 'utf8')).readAgain;
    step('Start a fresh review');
    expect(hints()).toEqual([]);
    const receipts = join(process.cwd(), 'scripts/dreaming/receipts.mjs');
    repo.run('node', receipts, '--prepare', 'verification.json');
    expect(hints()).toEqual(verdict === 'confirmed'
      ? [{ path: '1.ts', line: 2 }]
      : [{ path: '0.ts', line: 2 }, { path: '1.ts', line: 2 }]);
    expect(readFileSync(outputs, 'utf8')).not.toContain('1.ts');
    save('investigation.json', { ...base, findings: [finding] });
    save('verification.json', { ...base, verdicts: [{
      ...review, evidence: [first, other], refutation: { ...review.refutation, evidence: [other] },
    }] });
    audit('validate');
    repo.run('node', receipts, '--prepare', 'verification.json');
    expect(hints()).toEqual([]);
  } finally { clean(); }
});

it('discards incomplete review data and publishes Git-checked citations from the replacement pair', () => {
  const repo = fixture(1);
  const { cwd, audit, save, clean } = repo;
  try {
    const { step } = liveReview(repo);
    const plan = JSON.parse(audit('plan', '0'));
    save('plan.json', plan);
    const response = (payload: object, content = readFileSync(join(cwd, '0.ts'), 'utf8')) => save('transcript.json', [
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'r', name: 'Read', input: { file_path: '0.ts' } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'r', content }] } },
      { type: 'result', subtype: 'success', is_error: false, structured_output: { version: 1, head: plan.head, ...payload } },
    ]);
    const candidate = { rule: 'CON-002', concept: 'rounding', paths: ['0.ts'], title: 'Rounding before multiplication',
      impact: 'Incorrect total', expected: 'Round at checkout', evidence: ['0.ts:2'], fix: 'Round later',
      risk: 'Check credits', acceptance: 'Checkout matches', sensitive: false };
    step('Start a fresh review');
    response({ findings: [candidate] }, 'Permission denied');
    expect(() => step('Save investigation result')).toThrow(/Missing Read coverage/);
    step('Start a fresh review');
    expect(() => readFileSync(join(cwd, 'investigation.json'))).toThrow(/ENOENT/);
    response({ findings: [candidate] });
    step('Save investigation result');
    response({ verdicts: [{ finding: 0, verdict: 'confirmed', severity: 'P2', confidence: 'C3', sensitive: false,
      evidence: ['0.ts:2'], refutation: { attempt: 'Check contract', reason: 'Checkout rounding required', evidence: ['0.ts:1'] } }] });
    step('Save verification result');
    step('Validate the review before encryption and publication');
    const bundle = JSON.parse(audit('bundle', 'sample-0-1.json'));
    expect(bundle.investigation.findings[0].evidence).toEqual([{ path: '0.ts', line: 2, quote: 'return round(price) * 1;' }]);
    expect(bundle.verification.verdicts[0].refutation.outcome).toBe('survives');
    expect(bundle.receipts).toMatchObject({ discovery: ['0.ts'], verification: ['0.ts'] });
  } finally { clean(); }
});

it('requires two complete assignments per group, including a short last group', () => {
  const { audit, save, clean } = fixture(6);
  try {
    expect(JSON.parse(audit('matrix'))).toEqual({ scenario: [0, 1], trial: [1, 2] });
    const seen = new Set<string>();
    for (const group of [0, 1]) {
      const { targets, head, date, rule } = JSON.parse(audit('plan', String(group)));
      expect(targets).toHaveLength(group ? 1 : 5);
      for (const target of targets) seen.add(target);
      const base = { version: 1, inspected: targets, head };
      for (const trial of [1, 2]) {
        const name = `sample-${group}-${trial}.json`;
        const bundle = { investigation: { ...base, findings: [] }, verification: { ...base, verdicts: [] },
          restricted: {}, alerts: {}, receipts: { date, rule, name, discovery: targets, verification: targets } };
        if (group === 1 && trial === 2) {
          expect(() => audit('report', '.')).toThrow(/sample-1-2/);
          save(name, { ...bundle, receipts: { ...bundle.receipts, verification: [] } });
          expect(() => audit('report', '.')).toThrow(/mismatched read receipts/);
        }
        save(name, bundle);
      }
    }
    expect(seen.size).toBe(6);
    expect(audit('report', '.')).toContain('Full reviews with read receipts: 6/6');
  } finally { clean(); }
});

it('pairs only unambiguous independently verified P3 copies within one private scope', () => {
  const paths = ['a.ts', 'b.ts'];
  const sites = paths.map(path => ({ path, line: 24, quote: 'if (!allowed) refuse();' }));
  const context = paths.map(path => ({ path, line: 22, quote: 'const label = lookup();' }));
  const row = { paths, rule: 'DUP-001', severity: 'P3', confidence: 'C3', verdict: 'confirmed',
    candidate: { evidence: [...context, ...sites] }, review: { evidence: sites } };
  const tags = (change = {}, scope = 'run-1') => privateTags([{ ...row, ...change }], 'a'.repeat(64), scope);
  const left = tags();
  const right = tags({ rule: 'DUP-002', candidate: { evidence: [...sites].reverse() } });
  expect(privateMatches(left, right)).toBe(1);
  expect(privateMatches([...left, ...left], right)).toBe(0);
  expect(privateMatches(left, [...right, ...right])).toBe(0);
  expect(privateMatches(left, tags({}, 'run-2'))).toBe(0);
  expect(() => privateMatches(left, [[]])).toThrow('Invalid private comparison tags');
  expect(() => privateMatches(left, [[['untrusted'], ['untrusted']]])).toThrow('Invalid private comparison tags');
  expect(privateMatches(left, tags({ review: { evidence: [sites[0], context[1]] } }))).toBe(0);
  for (const change of [{ severity: 'P2' }, { rule: 'CON-001' }, { confidence: 'C2' }, { verdict: 'refuted' }]) {
    expect(tags(change)).toEqual([]);
  }
  expect(JSON.stringify(left)).not.toMatch(/a\.ts|allowed|DUP-|P3|run-1/);
});

it('remembers only an exact privately reviewed maintenance decision and keeps encrypting matches', () => {
  const { audit, cwd, env, run, save, clean } = fixture(2);
  try {
    const plan = JSON.parse(audit('plan', '0'));
    save('plan.json', plan);
    const base = { version: 1, head: plan.head, inspected: plan.targets };
    const evidence = [0, 1].map(i => ({ path: `${i}.ts`, line: 2, quote: `return round(price) * ${i + 1};` }));
    const candidate = { rule: 'DUP-003', concept: 'rounding', paths: plan.targets, title: 'Private password example',
      impact: 'Independent edits', expected: 'One rule', evidence, fix: 'Share it', risk: 'Credits', acceptance: 'Totals agree', sensitive: false };
    const review = { finding: 0, verdict: 'confirmed', severity: 'P3', confidence: 'C3', sensitive: false,
      evidence, refutation: { attempt: 'Check ordering', outcome: 'survives', reason: 'Same contract',
        evidence: [{ path: '0.ts', line: 1, quote: '// round at checkout only' }] } };
    const gpg = (...args: string[]) => run('gpg', '--no-options', '--batch', '--homedir', cwd, ...args);
    gpg('--pinentry-mode', 'loopback', '--passphrase', '', '--quick-generate-key', 'Test <test@example.invalid>', 'rsa2048', 'cert,encrypt', '0');
    env.DREAMING_TRIAGE_PUBLIC_KEY = gpg('--armor', '--export', 'test@example.invalid');
    const bundle = (change = {}, verdict = {}) => {
      save('investigation.json', { ...base, findings: [{ ...candidate, ...change }] });
      save('verification.json', { ...base, verdicts: [{ ...review, ...verdict }] });
      env.RUNNER_TEMP = mkdtempSync(join(cwd, 'runner-'));
      for (const pass of ['discovery', 'verification']) writeFileSync(join(env.RUNNER_TEMP, `${pass}.json`), JSON.stringify(plan.targets));
      return JSON.parse(audit('bundle', 'sample-0-1.json'));
    };
    const decrypt = () => gpg('--decrypt', join(env.RUNNER_TEMP, 'triage.gpg'));
    const decision = (input: string) => spawnSync('node', [join(process.cwd(), 'scripts/dreaming/triage.mjs'), '0'],
      { input, cwd, encoding: 'utf8' });
    expect(bundle().alerts).toEqual({ P3: 1 });
    const key = decision(decrypt());
    Object.assign(env, { DREAMING_PRIVATE_MATCH_KEY: 'b'.repeat(64), GITHUB_RUN_ID: '123' });
    const first = bundle({ sensitive: true });
    const second = bundle({ sensitive: true, rule: 'DUP-002' });
    second.receipts.name = 'sample-0-2.json';
    save(first.receipts.name, first);
    save(second.receipts.name, second);
    const report = spawnSync('node', [script, 'report', '.'], { cwd, env, encoding: 'utf8' });
    expect(report.status).toBe(1);
    expect(report.stderr).toContain('private triage');
    expect(report.stdout).toContain('| P3 | 1 | 0 | 0 | 1 |');
    expect(report.stdout).toContain('2 private reports');
    expect(report.stdout).not.toContain(first.privateTags[0][0][0]);
    expect(JSON.parse(decrypt()).restricted[0].candidate.rule).toBe('DUP-002');
    expect(key.status).toBe(0);
    expect(key.stdout).toMatch(/^[a-f0-9]{64}\n$/);
    Object.assign(env, { DREAMING_PRIVATE_DECISIONS: key.stdout });
    const repeated = bundle({ evidence: [...evidence].reverse(), concept: 'renamed' });
    expect(repeated).toMatchObject({ alerts: {}, restricted: { P3: 1 }, investigation: { findings: [] }, verification: { verdicts: [] } });
    expect(JSON.stringify(repeated)).not.toContain(key.stdout.trim());
    expect(JSON.parse(decrypt()).restricted[0].candidate.concept).toBe('renamed');
    expect(bundle({}, { severity: 'P2' }).alerts).toEqual({ P2: 1 });
    expect(bundle({}, { severity: 'P0' }).alerts).toEqual({ P0: 1 });
    expect(bundle({}, { refutation: { ...review.refutation, evidence: [{ ...review.refutation.evidence[0], path: '1.ts' }] } }).alerts).toEqual({ P3: 1 });
    expect(bundle({ rule: 'DUP-002' }).alerts).toEqual({ P3: 1 });
    expect(bundle({ impact: 'Missing authorization exposes customer records.' }).alerts).toEqual({ P3: 1 });
    expect(bundle({}, { refutation: { ...review.refutation, reason: 'One caller bypasses RLS.' } }).alerts).toEqual({ P3: 1 });
    expect(bundle({ sensitive: true }).alerts).toEqual({ P3: 1 });
    expect(bundle({}, { sensitive: true }).alerts).toEqual({ P3: 1 });
    for (const input of [decrypt(), 'PRIVATE INVALID JSON']) {
      const refused = decision(input);
      expect(refused.status).toBe(1);
      expect(refused.stdout).toBe('');
      expect(refused.stderr).not.toMatch(/private invalid|password example/i);
    }
    Object.assign(env, { DREAMING_PRIVATE_DECISIONS: '' });
    expect(bundle().alerts).toEqual({ P3: 1 });
  } finally { clean(); }
});

it('keeps restricted evidence out of the review and recoverable only with the triage key', () => {
  const { audit, cwd, env, run, save, clean } = fixture(1);
  try {
    const plan = JSON.parse(audit('plan', '0'));
    save('plan.json', plan);
    const base = { version: 1, head: plan.head, inspected: plan.targets };
    const evidence = [{ path: '0.ts', line: 2, quote: 'return round(price) * 1;' }];
    const candidate = { rule: 'CON-002', concept: 'price', paths: plan.targets, title: 'Private rounding example',
      impact: 'Totals differ', expected: 'Round once', evidence, fix: 'Round last', risk: 'Credits', acceptance: 'Totals agree', sensitive: true };
    save('investigation.json', { ...base, findings: [candidate] });
    save('verification.json', { ...base, verdicts: [{ finding: 0, verdict: 'confirmed', severity: 'P2', confidence: 'C3', sensitive: true,
      evidence, refutation: { attempt: 'Check ordering', outcome: 'survives', reason: 'Contract requires final rounding',
        evidence: [{ path: '0.ts', line: 1, quote: '// round at checkout only' }] } }] });
    expect(() => audit('bundle', 'sample-0-1.json')).toThrow(/DREAMING_TRIAGE_PUBLIC_KEY/);
    const gpg = (...args: string[]) => run('gpg', '--no-options', '--batch', '--homedir', cwd, ...args);
    gpg('--pinentry-mode', 'loopback', '--passphrase', '', '--quick-generate-key', 'Test <test@example.invalid>', 'rsa2048', 'cert,encrypt', '0');
    env.DREAMING_TRIAGE_PUBLIC_KEY = gpg('--armor', '--export', 'test@example.invalid');
    const receipts = mkdtempSync(join(cwd, 'runner-'));
    env.RUNNER_TEMP = receipts;
    for (const pass of ['discovery', 'verification']) writeFileSync(join(receipts, `${pass}.json`), JSON.stringify(plan.targets));
    const bundle = audit('bundle', 'sample-0-1.json');
    expect(JSON.parse(bundle).alerts).toEqual({ P2: 1 });
    expect(bundle).not.toContain(candidate.title);
    const encrypted = join(receipts, 'triage.gpg');
    expect(readFileSync(encrypted).includes(candidate.title)).toBe(false);
    expect(JSON.parse(gpg('--decrypt', encrypted)).restricted[0].candidate).toEqual(candidate);
  } finally { clean(); }
});
