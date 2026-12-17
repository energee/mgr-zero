import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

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
