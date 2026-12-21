import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { boundaries } from './boundaries.mjs';
import { prepare, scenarios, snapshot, trials } from './corpus.mjs';
import { compare } from './agreement.mjs';
import { assess } from './gates.mjs';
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
  const gaps = completed.filter(score => score.results[0]?.citationGap).length;
  const lines = [
    `${completed.length === total ? 'Complete' : '**Incomplete**'} · ${completed.length}/${total} trials · Detected in every trial **${consistent}/${defects.length} cases**`,
    '', '| Benchmark | Score |', '|---|---|',
    `| Benchmark recall | ${meter(hits, attempts)} |`,
    `| Correct classification among hits | ${meter(sum('correctRule'), hits)} |`,
    `| Correct severity among hits | ${meter(sum('correctSeverity'), hits)} |`,
    `| Scored precision | ${meter(hits, hits + alarms)} |`,
    '', '<details><summary>Trial results and scoring details</summary>', '',
    `Missed **${attempts - hits - gaps}** · Citation gaps **${gaps}** · Underrated **${underrated}** · Overrated **${overrated}**`,
    `False positives on controls **${alarms}** · Unmatched **${sum('unmatched')}**`,
    '', '| Case | Expected | Trial 1 | Trial 2 | Trial 3 | Hits |', '|---|---|---|---|---|---|',
  ];
  for (const { name, severity, scores } of defects.sort((a, b) => a.severity.localeCompare(b.severity))) {
    const cells = scores.map(score => {
      if (!score) return 'Incomplete';
      const result = score.results[0];
      if (result.citationGap) return 'Citation gap';
      if (!result.detected) return 'Missed';
      return result.ruleMatches ? result.actual : `${result.actual} (rule mismatch)`;
    });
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
  if (Object.keys(withheld).length) {
    const total = Object.values(withheld).reduce((sum, n) => sum + n, 0);
    const flagged = completed.reduce((sum, score) => sum + (score.flagged ?? 0), 0);
    lines.push('', `Restricted reports: ${Object.keys(withheld).sort().map(level => `${level}: ${withheld[level]}`).join(' · ')}`,
      `Extra verified hits from private scoring: **${completed.filter(s => s.privateHit).length}**`);
    if (completed.every(s => s.flagged !== undefined)) {
      lines.push(`Flagged by reviewers: **${flagged}** · Restricted by policy alone: **${total - flagged}**`);
    }
  }
  if (gaps) lines.push('', 'Citation gap: a confirmed C3 claim cited the primary line and all required files, but missed a keyed supporting line. It stays unmatched and earns no credit.');
  lines.push('', 'Only confirmed C3 findings with the required citations count. Rule and severity are graded separately on those hits. Rates exclude incomplete trials. Precision excludes unmatched claims. — means no sample.', '', '</details>');
  return lines.join('\n');
}

// The pre-history pin already has a scored table. Seed only a complete batch
// with the same named cases, severities and number of trials.
function previousBatch(section, cases, id) {
  if (!id || !section.includes('\nComplete · ')) return [];
  const rows = section.split('\n');
  const hits = cases.map(({ name, severity }) => {
    const row = rows.find(line => line.startsWith(`| ${name} | ${severity} |`));
    const match = row?.match(/ (\d+)\/(\d+) \(\d+%\) \|$/);
    return Number(match?.[2]) === trials.length ? Number(match[1]) : NaN;
  });
  const defectRows = rows.filter(line => /^\| .+? \| P[1-4] \| /.test(line));
  return defectRows.length === cases.length && hits.every(n => n <= trials.length) ? [[id, hits]] : [];
}

export function rollingDetection(section, cases, runId, counts) {
  const id = Number(runId);
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid calibration run ID');
  const cohort = createHash('sha256').update(JSON.stringify([trials, cases.map(c => [c.name, c.severity])])).digest('hex');
  const previousId = Number(section.match(/^### Calibration .*\/actions\/runs\/(\d+)\)$/m)?.[1]);
  if (previousId > id) throw new Error('A newer calibration is already published');
  const saved = section.match(/^<!-- dreaming:recall (.+) -->$/m);
  const history = saved ? JSON.parse(saved[1]) : { cohort, runs: previousBatch(section, cases, previousId) };
  const runs = history.cohort === cohort ? history.runs : [];
  const next = new Map(runs);
  if (counts) next.set(id, counts);
  const window = [...next].sort(([a], [b]) => b - a).slice(0, 5);
  for (const [run, hits] of window) {
    if (!Number.isSafeInteger(run) || run < 1 || !Array.isArray(hits) || hits.length !== cases.length ||
        !hits.every(n => Number.isSafeInteger(n) && n >= 0 && n <= trials.length)) throw new Error('Invalid calibration history');
  }
  if (!window.length) return 'Rolling detection: no complete runs yet.';
  const attempts = window.length * trials.length;
  const totals = cases.map((_, i) => window.reduce((sum, [, hits]) => sum + hits[i], 0));
  const reliable = totals.filter(n => n === attempts).length;
  const recall = meter(totals.reduce((sum, n) => sum + n, 0), cases.length * attempts);
  const misses = cases.flatMap((c, i) => totals[i] < attempts ? [`${c.name}: ${totals[i]}/${attempts}`] : []);
  return [
    `**Rolling detection · ${window.length} complete ${window.length === 1 ? 'run' : 'runs'}** · ${recall}`,
    `Detected every time: **${reliable}/${cases.length} cases**`,
    ...misses,
    `<!-- dreaming:recall ${JSON.stringify({ cohort, runs: window })} -->`,
  ].join('\n\n');
}

// Replay citation patterns without asking a model to rediscover the examples.
function agreementReport(cwd) {
  const files = {
    'board.ts': ['return `Closed by ${label || "staff"}`;', 'const conflict = closingFact(keg);'],
    'sheet.ts': ['const actor = label => label || "staff";', 'const message = `Closed by ${actor(label)}`;'],
    'settings.ts': ['function readingDueHoursIsValid(hours) { return hours > 0; }',
      'const valid = Number.isInteger(days) && days >= 1 && days <= 120;',
      'if (!Number.isInteger(days) || days < 1 || days > 120) missing.push("days");',
      'if (!Number.isInteger(hours) || hours < 1 || hours > 168) missing.push("hours");'],
  };
  const targets = Object.keys(files);
  const head = snapshot(cwd, Object.fromEntries(targets.map(path => [path, files[path].join('\n')])));
  const plan = { head, inventory: targets, targets, blobs: Object.fromEntries(targets.map(path => [path, head])) };
  const base = { head, version: 1, inspected: targets };
  const at = (path, line) => ({ path, line, quote: files[path][line - 1] });
  const [board, caller] = [1, 2].map(n => at('board.ts', n));
  const [actor, sheet] = [1, 2].map(n => at('sheet.ts', n));
  const [helper, valid, reason, hours] = [1, 2, 3, 4].map(n => at('settings.ts', n));
  function review(rule, concept, evidence, proof = evidence) {
    const paths = [...new Set(evidence.map(e => e.path))];
    const finding = { rule, concept, evidence, paths, title: concept, impact: 'Rules can drift', expected: 'Keep copies consistent',
      fix: 'Share logic', risk: 'Check callers', acceptance: 'Both agree', sensitive: false };
    const verdict = { finding: 0, verdict: 'confirmed', severity: 'P3', confidence: 'C3', sensitive: false, evidence: proof,
      refutation: { attempt: 'Check callers', outcome: 'survives', reason: 'Same contract', evidence: [caller] } };
    return assess(plan, { ...base, findings: [finding] }, { ...base, verdicts: [verdict] }, { cwd });
  }
  const keg = review('DUP-003', 'closed-keg-fact', [sheet, board]);
  const days = review('DUP-005', 'days-to-package-range', [valid, reason, helper]);
  const cases = [
    ['Closed keg with actor context', keg, review('DUP-003', 'closed-keg-message', [board, sheet, actor]), true],
    ['Days to package with helper context', days, review('DUP-005', 'days-to-package-validation', [valid, reason]), true],
    ['One common implementation', days, review('DUP-005', 'different-limit', [valid, hours, helper]), false],
    ['Same copies, different rule', days, review('DUP-003', 'helper', [valid, reason]), true, true],
    ['Verifier only cited one copy', days, review('DUP-005', 'partial', [valid, reason], [valid]), false],
    ['No second discovery', keg, [], false],
  ];
  const lines = ['### Blind agreement checks', '', 'Pinned source fixtures, excluded from model scores.', '',
    '| Case | Expected | Observed |', '|---|---|---|'];
  const label = (match, conflict) => conflict ? 'Match, filing blocked' : match ? 'Match' : 'No match';
  for (const [name, left, right, expected, conflict = false] of cases) {
    const { stats } = compare([[left, right]], { ...plan, runNumber: 1 });
    if (stats.both !== Number(expected) || stats.total !== left.length + right.length - Number(expected)
        || stats.contradictory !== Number(conflict) || (conflict && stats.persistence.some(Boolean))) {
      throw new Error(`Unexpected agreement: ${name}`);
    }
    lines.push(`| ${name} | ${label(expected, conflict)} | ${label(stats.both, stats.contradictory)} |`);
  }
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
    const counts = COMPLETE === 'true' ? JSON.parse(readFileSync(join(RUNNER_TEMP, 'detection.json'), 'utf8')) : null;
    const markdown = issues => {
      const body = issues.find(issue => issue.body?.includes('<!-- dreaming:health:begin -->'))?.body ?? '';
      const previous = body.split('<!-- dreaming:calibration:begin -->')[1]?.split('<!-- dreaming:calibration:end -->')[0] ?? '';
      const rolling = rollingDetection(previous, scenarios.filter(s => !s.control), GITHUB_RUN_ID, counts);
      return `### Calibration · [${new Date().toISOString().slice(0, 10)} · numerical checks](https://github.com/${repo}/actions/runs/${GITHUB_RUN_ID})\n\nIsolated examples, not live findings.\n\n${rolling}\n\n${text}`;
    };
    const url = reconcilePin({ gh, repo, key: 'dreaming:health', sectionKey: 'dreaming:calibration', title: 'Dreaming — Repository Health', markdown });
    console.log(`[View calibration](${url})`);
  } else {
    const temp = mkdtempSync(join(RUNNER_TEMP, 'calibration-'));
    const rows = scenarios.map(({ name, severity, control }, i) => ({ name, severity, control, scores: score(process.argv[2], temp, i) }));
    const incomplete = rows.some(row => row.scores.includes(null));
    if (incomplete) writeFileSync(join(RUNNER_TEMP, 'incomplete'), 'Missing trial artifacts');
    const counts = incomplete ? null : rows.filter(row => !row.control).map(row => row.scores.filter(s => s.detected).length);
    writeFileSync(join(RUNNER_TEMP, 'detection.json'), JSON.stringify(counts));
    console.log(summary(rows));
    writeFileSync(join(RUNNER_TEMP, 'checks.md'), `\n${numericalReport()}\n\n${agreementReport(join(temp, 'agreement'))}\n`);
  }
}
