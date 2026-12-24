import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { collect } from '../scripts/dreaming/collect.mjs';

const roots: string[] = [];
const date = '2026-12-16';
const profile = { include: [] as string[], exclude: [] as string[], critical: [] as string[],
  owners: {} as Record<string, string[]>, extensions: ['.ts', '.js'], limit: 10 };

function repository() {
  const cwd = mkdtempSync(join(tmpdir(), 'dreaming-collect-'));
  roots.push(cwd);
  const env = { ...process.env };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[key];
  const git = (...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  git('init', '-q');
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), text);
  };
  const commit = (message: string, committed = '2026-12-01') => {
    git('add', '--all');
    execFileSync('git', ['-c', 'user.name=Collector test', '-c', 'user.email=collector@example.invalid',
      '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', 'commit', '-qm', message],
    { cwd, env: { ...env, GIT_AUTHOR_DATE: `${committed}T12:00:00Z`, GIT_COMMITTER_DATE: `${committed}T12:00:00Z` }, encoding: 'utf8' });
    return git('rev-parse', 'HEAD');
  };
  return { cwd, git, put, commit, env };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('dreaming collection', () => {
  it('uses the requested Git snapshot, not dirty or untracked application data', () => {
    const repo = repository();
    repo.put('src/a.ts', 'export function amount(x) { return x + 10; }');
    repo.put('src/b.ts', 'export function amount(x) { return x + 10; }');
    const head = repo.commit('Initial implementation');
    const options = { profile, coverage: {}, records: [], date, head, cwd: repo.cwd };
    const before = collect(options);
    repo.put('src/a.ts', 'uncommitted secret application data');
    repo.put('src/private.ts', 'untracked secret application data');
    repo.commit('A later unrelated commit', '2026-12-02');
    expect(collect(options)).toEqual(before);
    expect(before.evidence.duplicates[0].functions.map((fn: { path: string }) => fn.path)).toEqual(['src/a.ts', 'src/b.ts']);
    expect(JSON.stringify(before)).not.toContain('return x');
  });

  it('scores the six dimensions with exactly 30/25/15/15/10/5 weights', () => {
    const repo = repository();
    repo.put('core/owner.ts', 'export function amount(x) { return x + 10; }');
    repo.put('consumers/use.ts', "import { amount } from '../core/owner'; export const value = amount(1);");
    repo.put('other/quiet.ts', 'export const quiet = true;');
    repo.commit('Initial implementation');
    repo.put('core/owner.ts', 'export function amount(x) { return x + 11; }');
    const head = repo.commit('fix: correct amounts', '2026-12-15');
    const plan = collect({ profile: { ...profile, critical: ['core'] }, date, head, cwd: repo.cwd,
      coverage: { 'other/quiet.ts': { date, blob: repo.git('rev-parse', 'HEAD:other/quiet.ts') } }, records: [
        { paths: ['core/owner.ts', 'core/owner.ts'], status: 'closed', severity: 'P2', rule: 'CON-001' },
        { paths: ['other/quiet.ts'], status: 'resolved', severity: 'P0', rule: 'CON-001' },
      ] });
    expect(plan.scores['core/owner.ts']).toEqual({ critical: 30, defect: 25, churn: 15, age: 15, reach: 10, observations: 5, total: 100 });
    expect(plan.scores['other/quiet.ts']).toEqual({ critical: 0, defect: 0, churn: 7.5, age: 0, reach: 0, observations: 0, total: 7.5 });
    expect(plan.highRisk).toEqual(['core/owner.ts', 'consumers/use.ts']);
  });

  it('keeps an in-window fix behind 200 newer commits and excludes older fixes', () => {
    const repo = repository();
    repo.put('old/a.ts', 'export const old = 1;');
    repo.commit('fix: outside window', '2026-09-01');
    repo.put('billing/b.ts', 'export const cost = 1;');
    const fix = repo.commit('fix: correct cost');
    const commits = Array.from({ length: 201 }, (_, i) =>
      `commit refs/heads/noise\ncommitter Bot <bot@example.invalid> 1796169600 +0000\ndata 5\nnoise\n${i ? '' : `from ${fix}\n`}\n`).join('');
    execFileSync('git', ['fast-import', '--quiet'], { cwd: repo.cwd, env: repo.env, input: commits });
    const plan = collect({ profile, date, head: 'noise', cwd: repo.cwd });
    expect(plan.scores['old/a.ts'].defect).toBe(0);
    expect(plan.scores['billing/b.ts'].defect).toBe(25);
    expect(plan.evidence.recentFixes[0].commit).toBe(fix);
  });

  it('spreads equally ranked targets across modules without demoting higher scores', () => {
    const repo = repository();
    for (const file of ['a/critical', 'a/first', 'a/second', 'b/first', 'c/first']) repo.put(`${file}.ts`, 'export const n = 1;');
    const head = repo.commit('Initial implementation');
    const options = { profile: { ...profile, limit: 4, critical: ['a/critical.ts'] }, head, date, cwd: repo.cwd };
    const plan = collect(options);
    expect(plan.targets).toEqual(['a/critical.ts', 'a/first.ts', 'b/first.ts', 'c/first.ts']);
    expect(collect(options).targets).toEqual(plan.targets);
  });

  it('spends risk slots on eligible callers and supplies the corresponding fix', () => {
    const repo = repository();
    repo.put('core/rule.ts', 'export const minimum = 1;');
    repo.put('legacy/use.ts', "import { minimum } from '../core/rule'; export const ok = x => x >= minimum;");
    repo.put('other/a.ts', 'export const a = 1;');
    repo.commit('Initial implementation');
    repo.put('core/rule.ts', 'export const minimum = 2;');
    const head = repo.commit('fix: raise minimum', date);
    const options = { profile: { ...profile, critical: ['core'], limit: 1 }, date, head, cwd: repo.cwd };
    const plan = collect(options);
    expect(plan.targets).toEqual(['legacy/use.ts']);
    expect(plan.evidence.recentFixes[0].changes).toContain('+export const minimum = 2;');
    const coverage = { 'legacy/use.ts': { date, blob: plan.blobs['legacy/use.ts'] } };
    expect(collect({ ...options, coverage }).targets).toEqual(['core/rule.ts']);
    expect(collect({ ...options, scope: 'other' }).targets).toEqual(['other/a.ts']);
  });

  it('keeps risk membership stable when the first eight callers are on cooldown', () => {
    const repo = repository();
    repo.put('core.ts', 'export const net = 1;');
    const callers = Array.from({ length: 9 }, (_, i) => `use-${i}.ts`);
    for (const path of callers) repo.put(path, "import { net } from './core'; export const cost = net;");
    repo.commit('Initial implementation');
    repo.put('core.ts', 'export const net = 2;');
    const head = repo.commit('fix: correct net', date);
    const options = { profile: { ...profile, limit: 1 }, date, head, cwd: repo.cwd };
    const first = collect(options);
    const coverage = Object.fromEntries(callers.slice(0, 8).map(path => [path, { date, blob: first.blobs[path] }]));
    const next = collect({ ...options, coverage });
    expect(next.targets).toEqual(['use-8.ts']);
    expect(next.evidence.recentFixes[0].regression).toContain('use-8.ts');
    expect(new Set(next.highRisk)).toEqual(new Set(first.highRisk));
  });

  it('reserves 50/30/20 risk, unreviewed and oldest slots without repeats', () => {
    const repo = repository();
    for (let index = 0; index < 15; index++) repo.put(`file-${String(index).padStart(2, '0')}.ts`, `export const n = ${index};`);
    const head = repo.commit('Initial implementation');
    const { blobs } = collect({ profile, date, head, cwd: repo.cwd });
    const coverage = Object.fromEntries(Object.keys(blobs).slice(0, 10).map((path, index) =>
      [path, { date: index < 5 ? '2026-12-01' : '2026-12-10', blob: blobs[path] }]));
    const plan = collect({ profile: { ...profile, critical: Array.from({ length: 5 }, (_, index) => `file-0${index}.ts`) }, date, head, coverage, cwd: repo.cwd });
    expect(plan.rotation.risk).toEqual(['file-00.ts', 'file-01.ts', 'file-02.ts', 'file-03.ts', 'file-04.ts']);
    expect(plan.rotation.unreviewed).toEqual(['file-10.ts', 'file-11.ts', 'file-12.ts']);
    expect(plan.rotation.oldest).toEqual(['file-13.ts', 'file-14.ts']);
    expect(new Set(plan.targets).size).toBe(10);
    const small = collect({ profile: { ...profile, limit: 1 }, date, head, coverage, cwd: repo.cwd });
    expect(small.rotation.risk).toHaveLength(1);
    const covered = Object.fromEntries(plan.inventory.map((path: string) => [path, { date, blob: blobs[path] }]));
    expect(collect({ profile, date, head, coverage: covered, cwd: repo.cwd }).targets).toHaveLength(10);
  });

  it('links recent fixes to sibling implementations, tests, conflicting names, rules and owners', () => {
    const repo = repository();
    repo.put('core/amount.ts', 'export function amount(x) { return x + 10; }');
    repo.put('legacy/amount.ts', 'export function amount(x) { return x + 11; }');
    repo.put('copies/amount.ts', 'export function copied(x) { return x + 11; }');
    repo.put('tests/amount.test.ts', "import { amount } from '../core/amount.js'; export const result = amount(1);");
    repo.put('unrelated/noise.ts', 'export function isolated(x) { return x * 3; }');
    repo.commit('Initial implementation');
    repo.put('core/amount.ts', 'export function amount(x) { return x + 11; }');
    repo.put('legacy/amount.ts', 'export function amount(x) { return x + 12; }');
    const head = repo.commit('fix: correct amounts', '2026-12-15');
    const plan = collect({ profile: { ...profile, owners: { 'amount-calculation': ['core', 'legacy', 'copies'] } },
      date, head, cwd: repo.cwd, scope: 'core', records: [{ paths: ['core/amount.ts'], rule: 'CON-001', status: 'open' }] });
    expect(plan.targets).toEqual(['core/amount.ts']);
    const fix = plan.evidence.recentFixes[0];
    expect(fix.siblings).toEqual(['copies/amount.ts', 'tests/amount.test.ts']);
    expect(fix.tests).toEqual(['tests/amount.test.ts']);
    expect(fix.rules).toEqual(['CON-001', 'REG-001']);
    expect(fix.owners).toEqual(['amount-calculation']);
    expect(plan.evidence.imports).toEqual([{ from: 'tests/amount.test.ts', to: 'core/amount.ts' }]);
    expect(plan.evidence.duplicates[0].functions.map((fn: { path: string }) => fn.path)).toEqual(['copies/amount.ts', 'core/amount.ts']);
    expect(plan.evidence.conflicts[0].name).toBe('amount');
    expect(JSON.stringify(plan.evidence)).not.toContain('unrelated/noise.ts');
  });

  it('keeps path scope on segment boundaries and excludes symlinks and unsafe filenames', () => {
    const repo = repository();
    repo.put('src/a.ts', 'export const a = 1;');
    repo.put('src-old/b.ts', 'export const b = 2;');
    repo.put('src/excluded/c.ts', 'export const c = 3;');
    repo.put('src/not-source.txt', 'text');
    repo.put('src/integration-tokens.ts', 'excluded by read policy');
    repo.put('src/.env.ts', 'excluded by read policy');
    repo.put('src/bad\nname.ts', 'unsafe');
    symlinkSync('/etc/passwd', join(repo.cwd, 'src/link.ts'));
    const head = repo.commit('Initial implementation');
    const plan = collect({ profile: { ...profile, exclude: ['src/excluded'] }, date, head, cwd: repo.cwd, scope: 'src/' });
    expect(plan.inventory).toEqual(['src-old/b.ts', 'src/a.ts']);
    expect(plan.targets).toEqual(['src/a.ts']);
    for (const scope of ['../src', '/src', 'src/../other', 'C:/src', 'src\\a.ts', 'src\n../other']) {
      expect(() => collect({ profile, date, head, cwd: repo.cwd, scope })).toThrow('Unsafe repository path');
    }
    expect(() => collect({ profile, date: '2026-02-30', head, cwd: repo.cwd })).toThrow('Invalid date');
    expect(collect({ profile, date, head, cwd: repo.cwd, scope: 'missing' }).targets).toEqual([]);
  });

  it('finds annotated TypeScript function and block-arrow candidates without confusing return types for bodies', () => {
    const repo = repository();
    repo.put('a.ts', 'export function amount(x: number): number { return x + 10; }');
    repo.put('b.ts', 'export const amount = (x: number): number => { return x + 10; };');
    repo.put('c.ts', 'declare function absent(x: number): { value: number };');
    const head = repo.commit('Initial implementation');
    const plan = collect({ profile, date, head, cwd: repo.cwd });
    expect(plan.evidence.duplicates).toHaveLength(1);
    expect(plan.evidence.duplicates[0].functions.map((fn: { path: string }) => fn.path)).toEqual(['a.ts', 'b.ts']);
    expect(plan.evidence.conflicts).toEqual([]);
  });

  it('finds repeated declaration pairs and literal lists without treating unrelated callers as copies', () => {
    const repo = repository();
    const pair = `const record = await store.lookup(ctx.id).single();
const number = record?.number?.trim();`;
    repo.put('a.ts', `function search() {
${pair}
return searchFor(number);
}
function details() {
${pair.replace("await", "/* saved */ await")}
return number;
}`);
    repo.put('b.ts', 'const types = ["one", "two", "three", "four"];');
    repo.put('c.ts', 'check(["one","two", /*same*/ "three","four"]);');
    repo.put('d.ts', 'check(["one","two","changed","four"]);');
    const head = repo.commit('Unrelated callers');
    const plan = collect({ profile, date, head, cwd: repo.cwd });
    type Site = { name: string; path: string; line: number };
    const groups = plan.evidence.duplicates.map(group => group.functions.map((site: Site) => [site.name, site.path, site.line]));
    expect(groups).toContainEqual([['declaration-pair', 'a.ts', 2], ['declaration-pair', 'a.ts', 7]]);
    expect(groups).toContainEqual([['literal-list', 'b.ts', 1], ['literal-list', 'c.ts', 1]]);
    expect(collect({ profile, date, head, cwd: repo.cwd, scope: 'd.ts' }).evidence.duplicates).toEqual([]);
  });

  it('supports configured root aliases and deprioritizes unchanged coverage for seven days', () => {
    const repo = repository();
    repo.put('core/a.ts', 'export function amount(x) { return x + 1; }');
    repo.put('use/b.ts', "import { amount } from '@/core/a'; export const value = amount(1);");
    repo.put('quiet/c.ts', 'export const quiet = true;');
    const head = repo.commit('Initial implementation');
    const settings = { ...profile, limit: 1, critical: ['core'], alias: '@/' };
    const coverage = { 'core/a.ts': { date, blob: repo.git('rev-parse', 'HEAD:core/a.ts') } };
    const plan = collect({ profile: settings, date, head, cwd: repo.cwd, coverage });
    expect(plan.targets).not.toContain('core/a.ts');
    const scoped = collect({ profile: settings, date, head, cwd: repo.cwd, scope: 'core' });
    expect(scoped.evidence.imports).toEqual([{ from: 'use/b.ts', to: 'core/a.ts' }]);
    repo.put('core/a.ts', 'export function amount(x) { return x + 2; }');
    const updated = repo.commit('Update calculation', date);
    expect(collect({ profile: settings, date, head: updated, cwd: repo.cwd, coverage }).targets).toEqual(['core/a.ts']);
  });

  it('prioritizes at most two fresh production routes within the normal target budget', () => {
    const repo = repository();
    for (const path of ['app/(staff)/cellar/vessels/[id]/page.tsx', 'app/api/command/route.ts', 'app/reports/page.tsx', 'core/critical.ts']) {
      repo.put(path, 'export const value = 1;');
    }
    const head = repo.commit('Initial implementation');
    const settings = { ...profile, extensions: ['.ts', '.tsx'], critical: ['core'], limit: 3 };
    const production = { date: '2026-12-15', alerts: [
      { kind: 'route', severity: 'P3', route: '/reports', count: 2 },
      { kind: 'route', severity: 'P2', route: '/cellar/vessels/[id]', count: 6 },
      { kind: 'command', severity: 'P2', route: '/api/command', count: 8 },
      { kind: 'route', severity: 'P2', route: '/api/command', count: 8 },
    ] };
    const options = { profile: settings, date, head, cwd: repo.cwd };
    const baseline = collect(options);
    const plan = collect({ ...options, production });
    expect(plan.targets).toEqual(['app/(staff)/cellar/vessels/[id]/page.tsx', 'app/api/command/route.ts', 'core/critical.ts']);
    expect(plan.rotation.production).toEqual(plan.targets.slice(0, 2));
    expect(plan.scores).toEqual(baseline.scores);
    expect(plan.highRisk).toEqual(baseline.highRisk);
    expect(new Set(plan.targets).size).toBe(settings.limit);
    expect(collect({ ...options, profile: { ...settings, limit: 1 }, production }).targets).toEqual([plan.targets[0]]);
    for (const snapshotDate of ['2026-12-14', date, '2026-12-17']) {
      expect(collect({ ...options, production: { ...production, date: snapshotDate } }).targets).toEqual(baseline.targets);
    }
  });

  it('does not bypass production target scope, profile exclusions, or unchanged-blob cooldown', () => {
    const repo = repository();
    repo.put('app/(staff)/cellar/vessels/[id]/page.tsx', 'export const value = 1;');
    repo.put('app/api/command/route.ts', 'export const value = 2;');
    repo.put('app/api/excluded/route.ts', 'export const value = 3;');
    repo.put('app/cellar-old/page.tsx', 'export const value = 4;');
    repo.put('core/a.ts', 'export const value = 5;');
    const head = repo.commit('Initial implementation');
    const settings = { ...profile, extensions: ['.ts', '.tsx'], limit: 1, critical: ['core'], exclude: ['app/api/excluded'] };
    const production = { date: '2026-12-15', alerts: [
      { kind: 'route', severity: 'P2', route: '/api/excluded', count: 8 },
      { kind: 'route', severity: 'P2', route: '/cellar/vessels/[id]', count: 6 },
      { kind: 'command', severity: 'P2', route: '/api/command', count: 8 },
    ] };
    const options = { profile: settings, date, head, cwd: repo.cwd, production };
    const path = 'app/(staff)/cellar/vessels/[id]/page.tsx';
    const coverage = { [path]: { date, blob: repo.git('rev-parse', `HEAD:${path}`) } };
    expect(collect({ ...options, coverage }).targets).toEqual(['app/api/command/route.ts']);
    expect(collect({ ...options, scope: 'core' }).targets).toEqual(['core/a.ts']);
    expect(collect({ ...options, scope: 'app/cellar' }).targets).toEqual([]);
    expect(collect({ ...options, profile: { ...settings, include: ['core'] } }).rotation.production).toEqual([]);
    expect(collect({ ...options, date: '2026-12-23', production: { ...production, date: '2026-12-22' }, coverage }).targets).toEqual([path]);
    repo.put(path, 'export const value = 6;');
    const changed = repo.commit('Update vessel view', date);
    expect(collect({ ...options, head: changed, coverage }).targets).toEqual([path]);
  });

  it('maps the root page but does not infer files from concrete or arbitrary production paths', () => {
    const repo = repository();
    repo.put('app/(staff)/page.tsx', 'export const value = 1;');
    repo.put('app/(staff)/orders/[id]/page.tsx', 'export const value = 2;');
    repo.put('core/a.ts', 'export const value = 3;');
    const head = repo.commit('Initial implementation');
    const options = { profile: { ...profile, extensions: ['.ts', '.tsx'], limit: 1, critical: ['core'] }, date, head, cwd: repo.cwd };
    const production = { date: '2026-12-15', alerts: [{ kind: 'route', severity: 'P2', route: '/', count: 2 }] };
    expect(collect({ ...options, production }).targets).toEqual(['app/(staff)/page.tsx']);
    for (const route of ['/orders/123', '/orders/[id]?secret=value', '/../../core/a.ts', null]) {
      expect(collect({ ...options, production: { ...production, alerts: [{ ...production.alerts[0], route }] } }).targets).toEqual(['core/a.ts']);
    }
  });

  it('retains changed regression test paths outside the profile and redacts sensitive fix excerpts', () => {
    const repo = repository();
    repo.put('src/a.ts', 'export const value = 1;');
    repo.put('tests/a.test.ts', 'export const expected = 1;');
    repo.commit('Initial implementation');
    repo.put('src/a.ts', 'export const value = 2;\nexport const apiKey = "private-value";');
    repo.put('tests/a.test.ts', 'export const expected = 2;');
    const head = repo.commit('fix: calculate the right result', date);
    const plan = collect({ profile: { ...profile, include: ['src'] }, date, head, cwd: repo.cwd });
    expect(plan.inventory).toEqual(['src/a.ts']);
    expect(plan.evidence.recentFixes[0].tests).toEqual(['tests/a.test.ts']);
    expect(plan.evidence.recentFixes[0].subject).toBe('fix: calculate the right result');
    expect(plan.evidence.recentFixes[0].changes).toContain('+export const value = 2;');
    expect(plan.evidence.recentFixes[0].changes).toContain('[redacted]');
    expect(JSON.stringify(plan)).not.toContain('private-value');
  });

  it('runs without installed packages and still finds duplicate functions and import links', () => {
    const repo = repository();
    repo.put('a.js', 'export function amount(x) { return x + 10; }');
    repo.put('b.js', "import { amount } from './a.js'; export function copied(x) { return x + 10; }");
    const head = repo.commit('Initial implementation');
    const portable = mkdtempSync(join(tmpdir(), 'dreaming-portable-'));
    roots.push(portable);
    for (const name of ['collect.mjs', 'catalog.mjs']) copyFileSync(resolve('scripts/dreaming', name), join(portable, name));
    const output = execFileSync(process.execPath, ['--input-type=module', '-e',
      `import { collect } from ${JSON.stringify(pathToFileURL(join(portable, 'collect.mjs')).href)}; console.log(JSON.stringify(collect(${JSON.stringify({ profile, date, head, cwd: repo.cwd })})));`],
    { encoding: 'utf8', env: { ...process.env, NODE_PATH: '' } });
    const plan = JSON.parse(output);
    expect(plan.evidence.parser).toBe('lexical');
    expect(plan.evidence.imports).toEqual([{ from: 'b.js', to: 'a.js' }]);
    expect(plan.evidence.duplicates).toHaveLength(1);
  });
});
