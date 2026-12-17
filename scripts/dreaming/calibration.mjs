import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { prepare } from './corpus.mjs';
import { reconcilePin } from './pinned.mjs';

function rate(count, total) {
  return total ? `${count}/${total} (${Math.round(100 * count / total)}%)` : '—';
}

export function summary({ results, detected, total, correctSeverity, falsePositives, unmatched, restricted = {} }) {
  const lines = [
    `Detected **${rate(detected, total)}** · Missed **${total - detected}** · Correct severity among hits **${rate(correctSeverity, detected)}**`,
    '', `False positives on controls **${falsePositives}** · Scored precision **${rate(detected, detected + falsePositives)}** · Unmatched **${unmatched}**`,
    '', '| Case | Expected | Verified |', '|---|---|---|',
  ];
  for (const row of results.toSorted((a, b) => a.severity.localeCompare(b.severity))) {
    lines.push(`| ${row.name} | ${row.severity} | ${row.actual ?? 'Missed'} |`);
  }
  const withheld = Object.keys(restricted).sort().map(level => `${level}: ${restricted[level]}`);
  if (withheld.length) lines.push('', `Withheld from scoring: ${withheld.join(' · ')}`);
  return [...lines, '', 'Only verified C3 findings count. Precision excludes unmatched claims requiring review. — means no sample.'].join('\n');
}

if (import.meta.main) {
  const { RUNNER_TEMP, GITHUB_REPOSITORY: repo, GITHUB_RUN_ID, COMPLETE } = process.env;
  if (process.argv[2] === 'publish') {
    const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
    const score = COMPLETE === 'true' ? readFileSync(join(RUNNER_TEMP, 'score.md'), 'utf8').trim() : 'Incomplete — no score available.';
    const markdown = `### Calibration · [${new Date().toISOString().slice(0, 10)}](https://github.com/${repo}/actions/runs/${GITHUB_RUN_ID})\n\nIsolated examples, not live findings.\n\n${score}`;
    const url = reconcilePin({ gh, repo, key: 'dreaming:health', sectionKey: 'dreaming:calibration', title: 'Dreaming — Repository Health', markdown });
    console.log(`[View calibration](${url})`);
  } else {
    const temp = mkdtempSync(join(RUNNER_TEMP, 'calibration-'));
    const cwd = join(temp, 'sample');
    const key = join(temp, 'answers.json');
    writeFileSync(key, JSON.stringify(prepare(cwd)));
    const args = [join(import.meta.dirname, 'audit.mjs'), 'calibrate', resolve(process.argv[2]), key];
    const score = execFileSync(process.execPath, args, { cwd, encoding: 'utf8' });
    console.log(summary(JSON.parse(score)));
  }
}
