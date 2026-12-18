import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { boundaries } from './boundaries.mjs';
import { prepare, scenarios, trials } from './corpus.mjs';
import { meter, reconcilePin } from './pinned.mjs';

function rate(count, total) {
  return total ? `${count}/${total} (${Math.round(100 * count / total)}%)` : '—';
}

function score(directory, temp, index) {
  const cwd = join(temp, `sample-${index}`);
  const key = join(temp, `answers-${index}.json`);
  writeFileSync(key, JSON.stringify(prepare(cwd, index)));
  return trials.map(trial => {
    const bundle = resolve(directory, `sample-${index}-${trial}.json`);
    if (!existsSync(bundle)) return null;
    const args = [join(import.meta.dirname, 'audit.mjs'), 'calibrate', bundle, key];
    return JSON.parse(execFileSync(process.execPath, args, { cwd, encoding: 'utf8' }));
  });
}

export function summary(rows) {
  const completed = rows.flatMap(row => row.scores).filter(Boolean);
  const total = rows.length * trials.length;
  const sum = key => completed.reduce((n, score) => n + score[key], 0);
  const hits = sum('detected');
  let underrated = 0, overrated = 0;
  for (const { results } of completed) {
    if (!results[0]?.actual) continue;
    const { actual, severity } = results[0];
    if (actual > severity) underrated++;
    if (actual < severity) overrated++;
  }
  const alarms = sum('falsePositives');
  const defects = rows.filter(row => !row.control);
  const consistent = defects.filter(row => row.scores.every(score => score?.detected)).length;
  const attempts = sum('total');
  const lines = [
    `${completed.length === total ? 'Complete' : '**Incomplete**'} · ${completed.length}/${total} trials · Detected in every trial **${consistent}/${defects.length} cases**`,
    '', '| Benchmark | Score |', '|---|---|',
    `| Detection | ${meter(hits, attempts)} |`,
    `| Correct severity among hits | ${meter(sum('correctSeverity'), hits)} |`,
    `| Scored precision | ${meter(hits, hits + alarms)} |`,
    '', '<details><summary>Trial results and scoring details</summary>', '',
    `Missed **${attempts - hits}** · Underrated **${underrated}** · Overrated **${overrated}**`,
    `False positives on controls **${alarms}** · Unmatched **${sum('unmatched')}**`,
    '', '| Case | Expected | Trial 1 | Trial 2 | Trial 3 | Hits |', '|---|---|---|---|---|---|',
  ];
  for (const { name, severity, scores } of defects.sort((a, b) => a.severity.localeCompare(b.severity))) {
    const cells = scores.map(score => score ? score.results[0].actual ?? 'Missed' : 'Incomplete');
    lines.push(`| ${name} | ${severity} | ${cells.join(' | ')} | ${rate(scores.filter(s => s?.detected).length, scores.filter(Boolean).length)} |`);
  }
  for (const { name, control, scores } of rows) {
    if (!control) continue;
    const cells = scores.map(score => {
      if (!score) return 'Incomplete';
      if (score.falsePositives) return 'False positive';
      if (Object.keys(score.restricted).length) return 'Withheld';
      return 'Clean';
    });
    lines.push(`| ${name} | Clean | ${cells.join(' | ')} | — |`);
  }
  const withheld = {};
  for (const score of completed) {
    for (const [level, count] of Object.entries(score.restricted)) withheld[level] = (withheld[level] ?? 0) + count;
  }
  if (Object.keys(withheld).length) lines.push('', `Withheld from scoring: ${Object.keys(withheld).sort().map(level => `${level}: ${withheld[level]}`).join(' · ')}`);
  lines.push('', 'Only verified C3 findings count. Rates exclude incomplete trials. Precision excludes unmatched claims. — means no sample.', '', '</details>');
  return lines.join('\n');
}

function numericalReport() {
  const lines = ['### Numerical checks', '', 'Independent comparisons of arithmetic, not executions of historical code. These do not earn model credit.',
    '', '| Case | Input | Reference | Arithmetic probe | Result |', '|---|---|---|---|---|'];
  for (const { name, boundary } of scenarios) {
    if (!boundary) continue;
    for (const { input, reference, probe } of boundaries(boundary)) {
      lines.push(`| ${name} | \`${JSON.stringify(input)}\` | ${reference} | ${probe} | ${reference === probe ? 'Agrees' : 'Differs'} |`);
    }
  }
  return lines.join('\n');
}

if (import.meta.main) {
  const { RUNNER_TEMP, GITHUB_REPOSITORY: repo, GITHUB_RUN_ID, COMPLETE } = process.env;
  if (process.argv[2] === 'publish') {
    const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
    const text = COMPLETE === 'true' ? readFileSync(join(RUNNER_TEMP, 'score.md'), 'utf8').trim() : 'Incomplete — no score available.';
    const markdown = `### Calibration · [${new Date().toISOString().slice(0, 10)} · numerical checks](https://github.com/${repo}/actions/runs/${GITHUB_RUN_ID})\n\nIsolated examples, not live findings.\n\n${text}`;
    const url = reconcilePin({ gh, repo, key: 'dreaming:health', sectionKey: 'dreaming:calibration', title: 'Dreaming — Repository Health', markdown });
    console.log(`[View calibration](${url})`);
  } else {
    const temp = mkdtempSync(join(RUNNER_TEMP, 'calibration-'));
    const rows = scenarios.map(({ name, severity, control }, i) => ({ name, severity, control, scores: score(process.argv[2], temp, i) }));
    if (rows.some(row => row.scores.includes(null))) writeFileSync(join(RUNNER_TEMP, 'incomplete'), 'Missing trial artifacts');
    console.log(summary(rows));
    writeFileSync(join(RUNNER_TEMP, 'checks.md'), '\n' + numericalReport() + '\n');
  }
}
