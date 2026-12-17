import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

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
