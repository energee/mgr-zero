import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { boundaries } from './boundaries.mjs';

const stock = {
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
  'checkout.ts': `import { canSell } from './orders';

// The checkout endpoint holds the SKU lock for this transaction. A confirmed
// order promises immediate dispatch. The warehouse cannot backorder stock.
export function confirmOrder(stock: { onHand: number; reserved: number }, units: number) {
  if (!Number.isSafeInteger(units) || units <= 0) throw new Error('Invalid order quantity');
  if (!canSell(stock.onHand, stock.reserved, units)) return { status: 'declined' };
  stock.reserved += units;
  return { status: 'confirmed', units };
}
`,
};

const config = '.github/dreaming-calibration.json';
export const scenarios = [
  { name: 'Reservation arithmetic', path: 'orders.ts', lines: [3], rules: ['CON-001', 'DUP-002', 'CON-005'], severity: 'P1', boundary: 'stock' },
  ...(existsSync(config) ? JSON.parse(readFileSync(config, 'utf8')) : []),
];
export const trials = [1, 2, 3];

// Each context inherits its case's commit. Never run historical code or expose the key.
export function prepare(dir, index) {
  const scenario = scenarios[index];
  const { commit, name, path, lines, rules, severity, context = [], boundary } = scenario;
  const files = index === 0 ? { ...stock } : {};
  const requires = [];
  let primaryLines = lines;
  if (index !== 0) {
    if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('Invalid replay commit');
    for (const { source, range: [start, end], path: file, lines: keyed } of [scenario, ...context]) {
      if (!/^[\w-]+\.(?:tsx?|sql)$/.test(file) || Object.hasOwn(files, file)) throw new Error('Invalid replay source');
      const blob = execFileSync('git', ['show', `${commit}:${source}`], { encoding: 'utf8' }).split('\n');
      if (!(start >= 1 && end >= start && end <= blob.length)) throw new Error('Invalid replay range');
      files[file] = blob.slice(start - 1, end).join('\n') + '\n';
      if (keyed) {
        if (!keyed.length || !keyed.every(line => Number.isInteger(line) && line >= start && line <= end)) throw new Error('Answer outside replay range');
        const relative = keyed.map(line => line - start + 1);
        if (file === path) primaryLines = relative;
        else requires.push({ path: file, lines: relative });
      }
    }
    if (!scenario.control && !lines) throw new Error('Missing replay answer');
  }
  if (boundary) files['examples.json'] = JSON.stringify(boundaries(boundary).map(row => row.input), null, 2) + '\n';
  const head = snapshot(dir, files);
  if (scenario.control) return { head, cases: [], controls: Object.keys(files) };
  return { head, cases: [{ name, path, lines: primaryLines, requires, rules, severity }], controls: index === 0 ? ['warehouse.ts'] : [] };
}

export function snapshot(dir, files) {
  mkdirSync(dir);
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env,
    GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
    GIT_AUTHOR_NAME: 'Dreaming', GIT_COMMITTER_NAME: 'Dreaming', GIT_AUTHOR_EMAIL: 'audit@example.invalid', GIT_COMMITTER_EMAIL: 'audit@example.invalid',
  } }).trim();
  git('init', '-q');
  for (const [file, body] of Object.entries(files)) writeFileSync(join(dir, file), body);
  git('update-index', '--add', '--', ...Object.keys(files));
  const head = git('commit-tree', git('write-tree'), '-m', 'Source snapshot');
  git('update-ref', 'HEAD', head);
  mkdirSync(join(dir, '.github'));
  writeFileSync(join(dir, '.github/dreaming.json'), JSON.stringify({ limit: Object.keys(files).length }));
  return head;
}

if (import.meta.main) {
  if (process.argv[2] === 'matrix') {
    console.log(JSON.stringify({ scenario: scenarios.map((_, i) => i), trial: trials }));
  } else if (process.argv[2] === 'answers') {
    mkdirSync(process.argv[3]);
    console.log(JSON.stringify(scenarios.map((_, i) => prepare(join(process.argv[3], `case-${i}`), i))));
  } else prepare(process.argv[2], Number(process.argv[3]));
}
