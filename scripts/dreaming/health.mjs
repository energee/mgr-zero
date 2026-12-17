import { execFileSync } from 'node:child_process';
import { reconcilePin } from './pinned.mjs';
import { outstanding } from './ledger.mjs';
import { describe } from './agreement.mjs';

const levels = ['P0', 'P1', 'P2', 'P3', 'P4'];

export function health({ repo, attempt, complete, latest, week, month }) {
  const base = `https://github.com/${repo}`;
  const { state, run } = latest ?? {};
  const runId = attempt.split('-')[0];
  const current = complete && run?.run.split('-')[0] === runId;
  const active = state ? outstanding(state) : [];
  let status = 'Healthy';
  if (state?.triage?.severity === 'P0') status = 'Critical — private triage required';
  else if (state?.triage) status = 'Needs attention — private triage required';
  else if (!current) status = 'Unknown — audit incomplete';
  else if (active.length) status = 'Needs attention';
  else if (run.rule || run.scoped) status = 'Scoped review only';
  const href = attempt === '0' ? `${base}/actions` : `${base}/actions/runs/${runId}`;
  const lines = [`**${status}** · [${attempt === '0' ? 'Actions' : 'Latest attempt'}](${href})`, ''];
  if (!latest) return [...lines, 'No completed audit snapshot is available.'].join('\n');
  if (!current) lines.push('This attempt did not produce a clean result. Counts below refer to the latest saved snapshot.', '');
  if (state.triage) {
    if (!/^\d+-\d+$/.test(state.triage.run)) throw new Error('Invalid triage run');
    lines.push(`Private review pending for run ${state.triage.run}.`, '');
  }
  if (!/^[a-f0-9]{40,64}$/.test(run.head) || !/^\d{4}-\d{2}-\d{2}$/.test(run.date)) throw new Error('Invalid snapshot metadata');
  lines.push(`Snapshot: ${run.date} · [${run.head.slice(0, 8)}](${base}/commit/${run.head}) · ${run.targets.length} targets · ${run.approved.length ? 'selected rules can file issues' : 'shadow mode'}`,
    '', '[Audit history](' + base + '/commits/dreaming/metrics) · [Coverage and decisions](' + base + '/tree/dreaming/metrics)', '');
  if (run.stats) lines.push(describe(run.stats), '', 'Restricted counts are observations; blind passes can flag the same issue.', '');
  lines.push('| Severity | Outstanding | 7 days ago | 30 days ago | Restricted this snapshot |', '|---|---:|---:|---:|---:|');
  const history = [active, week && outstanding(week.state), month && outstanding(month.state)];
  for (const level of levels) {
    const counts = history.map(rows => rows ? rows.filter(r => r.severity === level).length : '—');
    const count = run.restricted[level] ?? 0;
    if (!Number.isSafeInteger(count) || count < 0) throw new Error('Invalid restricted count');
    lines.push(`| ${level} | ${counts.join(' | ')} | ${count} |`);
  }
  lines.push('', 'Outstanding includes independently verified findings without an issue. — means insufficient history.', '', '### Outstanding by severity');
  if (!active.length) lines.push('No outstanding non-restricted findings in this snapshot.');
  for (const row of active.toSorted((a, b) => a.severity.localeCompare(b.severity) || a.firstSeen.localeCompare(b.firstSeen)).slice(0, 40)) {
    if (!levels.includes(row.severity) || !/^[A-Z]+-\d+$/.test(row.rule) || !/^[a-z0-9-]+$/.test(row.concept) || !/^\d{4}-\d{2}-\d{2}$/.test(row.firstSeen)) throw new Error('Invalid finding metadata');
    const link = Number.isSafeInteger(row.issue) ? `#${row.issue}` : 'not filed';
    lines.push(`- **${row.severity}** ${row.rule} · ${row.concept} · ${link} · since ${row.firstSeen}`);
  }
  if (active.length > 40) lines.push(`Plus ${active.length - 40} more in the metrics branch.`);
  return lines.join('\n');
}

if (import.meta.main) {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim();
  const ref = git('for-each-ref', '--format=%(objectname)', 'refs/remotes/origin/dreaming/metrics');
  function snapshot(days) {
    const commit = ref && git('log', '-1', '--format=%H', ...(days ? [`--before=${days} days ago`] : []), ref);
    if (!commit) return;
    return { state: JSON.parse(git('show', `${commit}:state.json`)), run: JSON.parse(git('show', `${commit}:run.json`)) };
  }
  const repo = process.env.GITHUB_REPOSITORY || git('remote', 'get-url', 'origin').replace(/^.*github.com[:/]/, '').replace(/\.git$/, '');
  const latest = snapshot(0);
  const attempt = process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}` : latest?.run.run ?? '0';
  const markdown = health({ repo, attempt, complete: !process.env.GITHUB_ACTIONS || process.env.AUDIT_RESULT === 'success', latest, week: snapshot(7), month: snapshot(30) });
  if (process.argv[2] === 'publish' && process.env.GITHUB_ACTIONS === 'true') {
    const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
    const url = reconcilePin({ gh, repo, key: 'dreaming:health', title: 'Dreaming — Repository Health', markdown });
    console.log(`[Open Dreaming — Repository Health](${url})`);
  } else console.log(markdown);
}
