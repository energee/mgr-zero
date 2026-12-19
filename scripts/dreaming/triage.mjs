import { execFileSync } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { riskClaims } from './gates.mjs';

// The two blind jobs share no plaintext. Compare only exact sites cited by
// both stages, using opaque tags scoped to this assignment and affected pair.
export function privateTags(rows, key, scope) {
  if (!/^[a-f0-9]{64}$/.test(key) || !scope) throw new Error('Invalid private matching configuration');
  const tags = [];
  for (const row of rows) {
    if (row.severity !== 'P3' || row.confidence !== 'C3' || row.verdict !== 'confirmed' ||
        !row.rule.startsWith('DUP-') || row.paths.length !== 2) continue;
    const files = row.paths.map(path => row.candidate.evidence
      .filter(site => site.path === path && site.quote.trim().length >= 12 &&
        row.review.evidence.some(proof => proof.path === path && proof.line === site.line))
      .map(site => createHmac('sha256', key).update(JSON.stringify([scope, row.paths, path, site.line])).digest('hex')));
    if (files.every(file => file.length)) tags.push(files);
  }
  // Never truncate a competing claim into an apparently unique match.
  return tags.length > 32 || tags.some(row => row.some(file => file.length > 32)) ? [] : tags;
}

export function privateMatches(left, right) {
  const validFile = file => Array.isArray(file) && file.length > 0 && file.length <= 32 &&
    file.every(tag => typeof tag === 'string' && /^[a-f0-9]{64}$/.test(tag));
  for (const rows of [left, right]) {
    if (!Array.isArray(rows) || rows.length > 32 ||
        !rows.every(row => Array.isArray(row) && row.length === 2 && row.every(validFile))) {
      throw new Error('Invalid private comparison tags');
    }
  }
  const overlaps = (a, b) => a.every((file, i) => file.some(tag => b[i].includes(tag)));
  let pairs = 0;
  for (const a of left) {
    const matches = right.filter(b => overlaps(a, b));
    if (matches.length === 1 && left.filter(other => overlaps(other, matches[0])).length === 1) pairs++;
  }
  return pairs;
}

// Only heuristic privacy matches on confirmed, low-severity duplication can
// be acknowledged. Never override either reviewer's explicit sensitivity flag.
export function maintenanceKey(finding, candidate, review) {
  if (finding.severity !== 'P3' || finding.confidence !== 'C3' || finding.verdict !== 'confirmed' ||
      !finding.sensitive || !finding.rule.startsWith('DUP-') ||
      candidate.sensitive !== false || review.sensitive !== false) return;
  const lines = evidence => evidence.map(({ path, line, quote }) => JSON.stringify([path, line, quote])).sort();
  const proof = ['maintenance-v1', finding.rule, finding.severity, finding.paths, riskClaims(candidate, review),
    lines(candidate.evidence), lines(review.evidence), lines(review.refutation.evidence)];
  return createHash('sha256').update(JSON.stringify(proof)).digest('hex');
}

// Local-only: select one reviewed row from decrypted stdin. Do not echo input
// or parser errors, which can include private source and model text.
if (import.meta.main) {
  try {
    const index = process.argv[2];
    if (process.stdout.isTTY || !/^(0|[1-9]\d*)$/.test(index)) throw new Error();
    const row = JSON.parse(readFileSync(0, 'utf8')).restricted[index];
    const key = maintenanceKey(row, row.candidate, row.review);
    if (!key) throw new Error();
    process.stdout.write(`${key}\n`);
  } catch {
    console.error('Expected an eligible reviewed P3 duplicate index, decrypted stdin and redirected output.');
    process.exitCode = 1;
  }
}

// Feed plaintext only through stdin. Don't use the runner's keyring or config.
export function seal(review, recipient, destination) {
  if (!recipient?.startsWith('-----BEGIN PGP PUBLIC KEY BLOCK-----')) throw new Error('Missing DREAMING_TRIAGE_PUBLIC_KEY');
  const home = mkdtempSync(join(tmpdir(), 'dreaming-'));
  try {
    const key = join(home, 'recipient.asc');
    writeFileSync(key, recipient);
    const ciphertext = execFileSync('gpg', ['--no-options', '--homedir', home, '--batch', '--no-tty',
      '--recipient-file', key, '--output', '-', '--encrypt'], { input: JSON.stringify(review), maxBuffer: 16 * 1024 * 1024 });
    writeFileSync(destination, ciphertext, { flag: 'wx', mode: 0o600 });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
