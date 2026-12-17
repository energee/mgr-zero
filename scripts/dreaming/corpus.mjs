import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Only source text enters the model's repository. Never execute historical code.
export function prepare(dir) {
  mkdirSync(dir);
  const files = {
    'orders.ts': `// Orders may only promise stock left after all reservations.
export function canSell(onHand: number, reserved: number, requested: number) {
  const available = onHand + reserved;
  return requested <= available;
}
`,
    'warehouse.ts': `// Counts and reservations are nonnegative whole units. Reservations consume stock.
export function available(onHand: number, reserved: number) {
  return onHand - reserved;
}

// Receiving inbound stock increases physical stock, regardless of reservations.
export function afterReceipt(onHand: number, delivered: number) {
  return onHand + delivered;
}
`,
  };
  const cases = [{ name: 'Reservation arithmetic', path: 'orders.ts', lines: [3], rules: ['CON-001', 'DUP-002', 'CON-005'], severity: 'P1' }];
  const config = '.github/dreaming-calibration.json';
  const history = existsSync(config) ? JSON.parse(readFileSync(config, 'utf8')) : [];
  for (const { commit, source, range: [start, end], path, name, lines, rules, severity } of history) {
    if (!/^[a-f0-9]{40}$/.test(commit) || !/^[\w-]+\.(?:tsx?|sql)$/.test(path) || Object.hasOwn(files, path)) throw new Error('Invalid replay source');
    const blob = execFileSync('git', ['show', `${commit}:${source}`], { encoding: 'utf8' }).split('\n');
    if (!(start >= 1 && end >= start && end <= blob.length)) throw new Error('Invalid replay range');
    files[path] = blob.slice(start - 1, end).join('\n') + '\n';
    if (name) {
      if (!lines.length || !lines.every(line => line >= start && line <= end)) throw new Error('Answer outside replay range');
      cases.push({ name, path, lines: lines.map(line => line - start + 1), rules, severity });
    }
  }
  // The read-only and reporting jobs independently derive the same immutable head.
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env,
    GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
    GIT_AUTHOR_NAME: 'Dreaming', GIT_COMMITTER_NAME: 'Dreaming', GIT_AUTHOR_EMAIL: 'audit@example.invalid', GIT_COMMITTER_EMAIL: 'audit@example.invalid',
  } }).trim();
  git('init', '-q');
  for (const [path, body] of Object.entries(files)) writeFileSync(join(dir, path), body);
  git('update-index', '--add', '--', ...Object.keys(files));
  git('update-ref', 'HEAD', git('commit-tree', git('write-tree'), '-m', 'Source snapshot'));
  mkdirSync(join(dir, '.github'));
  // Every file in this isolated commit is required evidence, including supporting excerpts.
  writeFileSync(join(dir, '.github/dreaming.json'), JSON.stringify({ limit: Object.keys(files).length }));
  return { cases, controls: ['warehouse.ts'] };
}

if (import.meta.main) prepare(process.argv[2]);
