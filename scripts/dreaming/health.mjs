import { execFileSync } from 'node:child_process';
import { meter, reconcilePin } from './pinned.mjs';
import { outstanding } from './ledger.mjs';
import { confirmationCounts } from './agreement.mjs';

const levels = ['P0', 'P1', 'P2', 'P3', 'P4'];
const labels = [':red_circle: Critical', ':orange_circle: High', ':yellow_circle: Medium', ':large_blue_circle: Low', ':white_circle: Minor'];
const validRule = rule => /^[A-Z]+-\d+$/.test(rule);
const validDate = date => /^\d{4}-\d{2}-\d{2}$/.test(date);
const bySeverity = (a, b) => a.severity.localeCompare(b.severity) || a.firstSeen.localeCompare(b.firstSeen);

function count(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid dashboard count');
  return value;
}

function runLink(base, attempt, text) {
  if (!/^\d+-\d+$/.test(attempt)) throw new Error('Invalid audit attempt');
  const [id, number] = attempt.split('-');
  return `[${text}](${base}/actions/runs/${id}/attempts/${number})`;
}

function trend(current, prior, level) {
  if (!prior) return '—';
  const before = prior.filter(row => row.severity === level).length;
  const change = current - before;
  return change ? `${change > 0 ? '↑' : '↓'} ${Math.abs(change)}` : '→ 0';
}

function quality(run) {
  const lines = ['### Audit quality & coverage', '', '| Measure | Result |', '|---|---|'];
  const { stats, coverage } = run;
  if (stats) {
    const repeat = stats.repeatability;
    lines.push(`| Blind agreement | ${meter(stats.both, stats.total)} |`,
      `| Previous findings seen again | ${repeat?.comparable ? meter(repeat.repeated, repeat.previous) : '—'} |`);
  }
  if (coverage) {
    const { inventory, highRisk } = coverage;
    lines.push(`| Eligible files reviewed | ${meter(inventory.reviewed, inventory.total)} |`,
      `| With full read receipts | ${meter(inventory.receipts, inventory.total)} |`,
      `| High risk${run.scoped ? ' in scope' : ''} | ${meter(highRisk.reviewed, highRisk.total)} |`);
  }
  if (!stats && !coverage) return [];
  if (stats) {
    lines.push('', `Blind agreement measures shared discovery, not matching classifications. Conflicts: **${count(stats.contradictory)}**. Conflicting reviews cannot earn filing credit.`);
    if (stats.evidenceOnly) lines.push(`Evidence-only matches: **${count(stats.evidenceOnly)}**. Each counts once for agreement, but the reports stay separate and earn no filing credit.`);
    const repeat = stats.repeatability;
    if (repeat?.comparable) lines.push(`Compared with the last matching scope: **${count(repeat.added)} new**, **${count(repeat.missing)} missing**, **${count(repeat.changed)} changed assessments**.`);
    if (stats.historyLimited) lines.push('Comparison history limit exceeded. Confirmation streaks are unavailable.');
  }
  return [...lines, ''];
}

function findings(run, state, active) {
  const rows = run.findings.toSorted(bySeverity);
  const counts = confirmationCounts(state.comparison, rows);
  const lines = ['### Latest findings', ''];
  if (run.stats?.persistence && !run.stats.historyLimited) {
    const [one, two, three] = run.stats.persistence.map(count);
    const observing = count(rows.length - one - two - three);
    lines.push(`**${observing}** observing · **${one}** at 1/3 · **${two}** at 2/3 · **${three}** at 3/3`, '');
  }
  if (rows.length) lines.push('| Finding | Severity | Confidence | Streak | Tracking |', '|---|---|---|---|---|');
  else lines.push('No public findings in this snapshot.');
  for (const row of rows.slice(0, 40)) {
    const n = counts.get(row.id);
    if (n !== undefined && (!Number.isInteger(n) || n < 0 || n > 3)) throw new Error('Invalid confirmation count');
    if (!/^C[0-4]$/.test(row.confidence)) throw new Error('Invalid confidence');
    const streak = n === undefined ? '—' : `${'●'.repeat(n)}${'○'.repeat(3 - n)} ${n}/3`;
    const tracking = row.issue ? `#${row.issue}` : row.conflict ? 'Conflict · filing blocked' : !run.approved.includes(row.rule) ? 'Shadow' :
      run.suspended?.includes(row.rule) ? 'Suspended' : n === 3 ? 'Not filed' : 'Observing';
    lines.push(`| ${row.concept.replaceAll('-', ' ')} · ${row.rule} | ${row.severity} | ${row.confidence} | ${streak} | ${tracking} |`);
  }
  if (rows.length > 40) lines.push('', 'Showing the first 40 by severity. See audit history for the rest.');
  lines.push('', 'A streak requires both reviewers to confirm the same finding in consecutive comparable audits. Only enabled rules can file at 3/3.', '',
    `<details><summary>Outstanding across all audits (${active.length})</summary>`, '');
  if (!active.length) lines.push('No outstanding public findings.');
  for (const row of active.toSorted(bySeverity).slice(0, 40)) {
    const tracking = row.issue ? `#${row.issue}${row.status === 'closed' ? ' · closed, awaiting verification' : ''}` : 'not filed';
    lines.push(`- **${row.severity}** ${row.rule} · ${row.concept.replaceAll('-', ' ')} · ${tracking} · since ${row.firstSeen}`);
  }
  if (active.length > 40) lines.push(`Plus ${active.length - 40} more in the metrics branch.`);
  return [...lines, '', '</details>', ''];
}

function productionHealth(snapshot, auditDate) {
  if (!snapshot) return { lines: [], attention: false };
  const time = Date.parse(`${snapshot.date}T00:00:00Z`);
  if (!validDate(snapshot.date) || !Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== snapshot.date) {
    throw new Error('Invalid production snapshot date');
  }
  const latency = value => {
    if (value === null) return '—';
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error('Invalid production latency');
    return `${value} ms`;
  };
  const kinds = { route: 'Route errors', command: 'Command errors', latency: 'Latency', cold: 'Cold starts', recurring: 'Recurring errors', deployment: 'Deployment change' };
  const routePattern = /^\/(?:[A-Za-z0-9_.-]+|\[(?:\.\.\.)?[A-Za-z0-9_]+\]|\[\[\.\.\.[A-Za-z0-9_]+\]\])(?:\/(?:[A-Za-z0-9_.-]+|\[(?:\.\.\.)?[A-Za-z0-9_]+\]|\[\[\.\.\.[A-Za-z0-9_]+\]\]))*$/;
  const alerts = snapshot.alerts.toSorted((a, b) => a.severity.localeCompare(b.severity) || a.kind.localeCompare(b.kind) || (a.route ?? '').localeCompare(b.route ?? ''));
  for (const alert of alerts) {
    if (!Object.hasOwn(kinds, alert.kind) || !['P2', 'P3'].includes(alert.severity)
        || (alert.route !== null && (typeof alert.route !== 'string' || (alert.route !== '/' && !routePattern.test(alert.route))
          || alert.route.split('/').some(part => part === '.' || part === '..')))) throw new Error('Invalid production alert');
    count(alert.count);
  }
  const expected = new Date(Date.parse(`${auditDate}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const fresh = snapshot.date === expected;
  const lines = ['### Production health', '',
    `${snapshot.date} UTC · ${fresh ? 'last complete day' : `**Stale snapshot** — expected ${expected} UTC`}`, '',
    '| Measure | Result |', '|---|---:|',
    `| Requests | ${count(snapshot.requests)} requests |`,
    `| Request errors | ${count(snapshot.errors)} errors |`,
    `| Commands | ${count(snapshot.commands)} commands |`,
    `| Command errors | ${count(snapshot.commandErrors)} errors |`,
    `| Function TTFB p95 | ${latency(snapshot.p95)} |`,
    `| Prior six days TTFB p95 | ${latency(snapshot.baselineP95)} |`,
    `| Cold starts | ${count(snapshot.cold)} starts |`, ''];
  if (alerts.length) {
    lines.push('| Severity | Signal | Route | Measure |', '|---|---|---|---|');
    for (const alert of alerts.slice(0, 10)) {
      let measure;
      switch (alert.kind) {
        case 'route':
        case 'command': measure = `${alert.count} occurrences`; break;
        case 'recurring': measure = `${alert.count} affected days`; break;
        case 'latency': measure = `p95 ${latency(snapshot.p95)}`; break;
        case 'cold': measure = `${snapshot.cold} cold starts`; break;
        case 'deployment': measure = '5xx rate or p95 rose on a new deployment'; break;
      }
      lines.push(`| ${alert.severity} | ${kinds[alert.kind]} | ${alert.route === null ? '—' : `\`${alert.route}\``} | ${measure} |`);
    }
    if (alerts.length > 10) lines.push('', `Showing 10 of ${alerts.length} signals by severity.`);
  } else lines.push(fresh ? 'No production alerts for this day.' : 'No alerts in this stale snapshot.');
  lines.push('', 'Production signals guide investigation; they are not verified defects and give no confirmation or filing credit.', '');
  return { lines, attention: !fresh || alerts.length > 0 };
}

function recentAudits(base, recent, recalculated = []) {
  if (!recent.length) return [];
  const empty = recent.filter(run => !run.findings.length && !Object.values(run.restricted).some(Boolean)).length;
  const lines = ['### Recent audits', '', `No public or private findings: **${empty}/${recent.length}**. Leads are possible duplicates / name conflicts / recent fixes, not verified defects.`, '',
    '| Snapshot | Files | Public | Both reviewers | Private alerts | Leads |', '|---|---:|---:|---:|---:|---:|'];
  for (const run of recent) {
    if (!validDate(run.date)) throw new Error('Invalid snapshot date');
    const alerts = run.alerts ? Object.values(run.alerts).reduce((sum, n) => sum + count(n), 0) : '—';
    const link = runLink(base, run.run, `${run.date} · ${run.run}`);
    const correction = recalculated.find(row => row.run === run.run);
    const stats = correction ?? run.stats;
    const total = stats?.total == null ? run.findings.length : count(stats.total);
    const leads = run.leads ? [run.leads.duplicates, run.leads.conflicts, run.leads.recentFixes].map(count).join(' / ') : '—';
    lines.push(`| ${link} | ${run.targets.length} | ${total} | ${stats ? count(stats.both) : '—'} | ${alerts} | ${leads} |`);
  }
  if (recalculated.length) {
    lines.push('', '<details><summary>Recalculated blind agreement</summary>', '',
      'Rechecked against archived reviews. No retroactive confirmations or issue filing.', '',
      '| Audit | Original | Recalculated |', '|---|---:|---:|');
    for (const row of recalculated) {
      const conflicts = row.contradictory ? ` · conflicts: ${count(row.contradictory)}` : '';
      lines.push(`| ${runLink(base, row.run, row.run)} | ${count(row.originalBoth)}/${count(row.originalTotal)} | ${count(row.both)}/${count(row.total)}${conflicts} |`);
    }
    lines.push('', '</details>');
  }
  return [...lines, ''];
}

export function health(options) {
  const { repo, attempt, complete, latest, week, month, recent = [], previous, botIssues } = options;
  const base = `https://github.com/${repo}`;
  const { state, run } = latest ?? {};
  const current = complete && run?.run.split('-')[0] === attempt.split('-')[0];
  const active = state ? outstanding(state) : [];
  const returned = run?.findings.filter(row => row.issue && row.status === 'resolved' && row.confidence === 'C3') ?? [];
  const production = productionHealth(state?.production, run?.date);
  let status = ':green_circle: Healthy';
  if (state?.triage?.severity === 'P0') status = ':red_circle: Critical — private triage required';
  else if (state?.triage) status = ':warning: Needs attention — private triage required';
  else if (production.attention) status = ':yellow_circle: Needs attention — production signals';
  else if (!current) status = ':white_circle: Unknown — audit incomplete';
  else if (active.length || returned.length) status = ':yellow_circle: Needs attention';
  else if (run.rule || run.scoped) status = ':large_blue_circle: Scoped review only';
  const link = attempt === '0' ? `[Actions](${base}/actions)` : runLink(base, attempt, 'Latest attempt');
  const lines = [`**${status}** · ${current ? ':white_check_mark: Audit passed' : 'Audit incomplete'} · ${link}`, ''];
  if (!latest) return [...lines, 'No completed audit snapshot is available.'].join('\n');
  if (!current) lines.push('This attempt did not produce a clean result. Counts below refer to the latest saved snapshot.', '');
  if (state.triage) lines.push(`> [!WARNING]\n> Private review pending for ${runLink(base, state.triage.run, state.triage.run)}.`, '');
  if (!/^[a-f0-9]{40,64}$/.test(run.head) || !validDate(run.date) || !run.approved.every(validRule)
      || !(run.suspended ?? []).every(validRule)) throw new Error('Invalid snapshot metadata');
  for (const row of [...state.records, ...run.findings]) {
    if (!levels.includes(row.severity) || !validRule(row.rule) || !/^[a-z0-9-]{1,160}$/.test(row.concept) || !validDate(row.firstSeen)
        || (row.issue != null && (!Number.isSafeInteger(row.issue) || row.issue < 1))) throw new Error('Invalid finding metadata');
  }
  const issues = new Map(state.records.filter(r => r.issue).map(r => [r.issue, r.status]));
  const reopened = new Set(previous?.records.filter(r => r.issue && (r.status === 'closed' || r.resolution) && issues.get(r.issue) === 'reported').map(r => r.issue));
  if (returned.length) lines.push(`> [!WARNING]\n> Recheck resolved findings seen again: ${returned.slice(0, 40).map(row => `#${row.issue}`).join(', ')}.`, '');
  const regressed = [...issues].filter(([, status]) => status === 'regressed').map(([id]) => `#${id}`);
  if (regressed.length) lines.push(`> [!WARNING]\n> Marked regressed: ${regressed.slice(0, 40).join(', ')}`, '');
  lines.push(`${run.date} · [${run.head.slice(0, 8)}](${base}/commit/${run.head}) · ${run.targets.length} ${run.targets.length === 1 ? 'target' : 'targets'}${run.scoped || run.rule ? ' · scoped' : ''} · [Audit history](${base}/commits/dreaming/metrics) · [Decisions](${base}/tree/dreaming/metrics)`, '',
    '### Repository health', '', '| Severity | Outstanding | Δ 7 days | Δ 30 days | Private this run |', '|---|---:|---:|---:|---:|');
  const weekly = week && outstanding(week.state), monthly = month && outstanding(month.state);
  for (const [i, level] of levels.entries()) {
    const total = active.filter(row => row.severity === level).length;
    const grouped = count(run.restricted[level] ?? 0);
    const reports = count(run.observations?.[level] ?? grouped);
    const privateCount = reports > grouped ? `${grouped} (${reports} reports)` : grouped;
    lines.push(`| ${labels[i]} · ${level} | ${total} | ${trend(total, weekly, level)} | ${trend(total, monthly, level)} | ${privateCount} |`);
  }
  const fixed = state.records.filter(r => r.status === 'resolved' && r.resolution).toSorted(bySeverity);
  if (fixed.length) {
    const prs = new Set(fixed.flatMap(r => r.resolution.prs));
    lines.push('', `<details><summary>Verified resolutions: ${fixed.length} findings across ${prs.size} merged PRs</summary>`, '');
    for (const row of fixed.slice(0, 40)) {
      const { prs, date, head } = row.resolution;
      if (!validDate(date) || !/^[a-f0-9]{40}$/.test(head) || !prs.every(n => Number.isSafeInteger(n) && n > 0)) {
        throw new Error('Invalid resolution evidence');
      }
      const links = prs.map(n => `[#${n}](${base}/pull/${n})`).join(', ');
      lines.push(`- **${row.severity}** ${row.concept.replaceAll('-', ' ')}${row.issue ? ` · #${row.issue}` : ''} · ${links} · [checked ${date}](${base}/commit/${head})`);
    }
    if (fixed.length > 40) lines.push(`Plus ${fixed.length - 40} more in the metrics branch.`);
    lines.push('', '</details>');
  }
  const decisions = [...issues.values()];
  const resolved = decisions.filter(status => status === 'resolved').length;
  const rejected = decisions.filter(status => status === 'false-positive').length;
  const created = botIssues?.filter(i => issues.has(i.number) && i.body?.startsWith('<!-- dreaming:finding:')).length;
  lines.push('', 'Outstanding includes verified, unfiled findings. Matched private P3 duplicates count once. Alerts count individual reports. — means no sample.', '',
    `**${issues.size} linked issues** · ${created ?? '—'} bot-created · ${resolved} marked resolved · ${rejected} false positives · ${previous ? reopened.size : '—'} reopened since last audit`, '',
    ...production.lines, ...quality(run), ...findings(run, state, active), ...recentAudits(base, recent, state.recalculated),
    '### Automation', '', `**Issue filing:** ${run.approved.join(', ') || 'shadow mode'}${run.suspended?.length ? ` · Suspended: ${run.suspended.join(', ')}` : ''}  `,
    `**Private triage:** ${state.triage ? 'pending' : 'clear'} · **Code changes:** disabled · [Daily audit & weekly calibration](${base}/actions/workflows/dreaming-maintenance.yml)`);
  return lines.join('\n');
}

if (import.meta.main) {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim();
  const ref = git('for-each-ref', '--format=%(objectname)', 'refs/remotes/origin/dreaming/metrics');
  // A historical correction changes state, not the latest live run.
  const commits = ref ? git('log', '-5', '--format=%H', ref, '--', 'run.json').split('\n') : [];
  const read = (commit, file) => JSON.parse(git('show', `${commit}:${file}.json`));
  const recent = commits.map(commit => read(commit, 'run'));
  const latest = ref ? { state: read(ref, 'state'), run: recent[0] } : undefined;
  function snapshot(days) {
    const commit = ref && git('log', '-1', '--format=%H', `--before=${days} days ago`, ref);
    if (commit) return { state: read(commit, 'state') };
  }
  const repo = process.env.GITHUB_REPOSITORY || git('remote', 'get-url', 'origin').replace(/^.*github.com[:/]/, '').replace(/\.git$/, '');
  const attempt = process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}` : latest?.run.run ?? '0';
  const options = { repo, attempt, complete: !process.env.GITHUB_ACTIONS || process.env.AUDIT_RESULT === 'success', latest,
    week: snapshot(7), month: snapshot(30), recent, previous: commits[1] && read(commits[1], 'state') };
  if (process.argv[2] === 'publish' && process.env.GITHUB_ACTIONS === 'true') {
    const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
    const url = reconcilePin({ gh, repo, key: 'dreaming:health', title: 'Dreaming — Repository Health', markdown: botIssues => health({ ...options, botIssues }) });
    console.log(`[Open Dreaming — Repository Health](${url})`);
  } else console.log(health(options));
}
