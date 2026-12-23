import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe } from './agreement.mjs';
import { checked, combined, groups } from './live.mjs';
import { privateTags, seal } from './triage.mjs';
import { catalogVersion, effort, model, rules } from './catalog.mjs';
import { collect } from './collect.mjs';
import { calibrationScore, evaluate, privateScore } from './evaluate.mjs';
import { assess } from './gates.mjs';
import { saveRetryHints } from './receipts.mjs';
import { feedback, publish, safeText } from './issues.mjs';
import { advance, coverageSummary, dashboard, pendingTriage, redact } from './ledger.mjs';
import { loadMetrics, reconcile, saveMetrics } from './metrics.mjs';

const { env } = process;
const cwd = process.cwd();
const [command, input] = process.argv.slice(2);
function read(path) {
  if (statSync(path).size > 4 * 1024 * 1024) throw new Error('Audit input exceeds 4 MiB');
  return JSON.parse(readFileSync(path, 'utf8'));
}

const profile = existsSync('.github/dreaming.json') ? read('.github/dreaming.json') : {
  limit: 5, exclude: ['vendor', 'node_modules', 'dist', 'scripts/dreaming'],
  extensions: ['.ts', '.tsx', '.js', '.mjs', '.jsx', '.py', '.go', '.rs', '.rb', '.java', '.sql', '.md'],
};
// Rotation uses the snapshot selected at dispatch. Publication still merges into
// the latest ledger, so a retried review cannot undo newer decisions or coverage.
const review = command === 'bundle' || command === 'validate';
const rotation = command === 'evaluate' || review ? { coverage: {}, records: [] } : loadMetrics(cwd, env.AUDIT_METRICS);
if (env.AUDIT_PRODUCTION) rotation.production = JSON.parse(env.AUDIT_PRODUCTION);
const date = env.AUDIT_DATE || new Date().toISOString().slice(0, 10);
const rule = env.AUDIT_RULE || '';
if (rule && !Object.hasOwn(rules, rule)) throw new Error('Unknown rule');
// Only the read-only job reuses its assignment. The writer recomputes it at the pinned SHA.
const plan = review ? read('plan.json') : collect({ profile, ...rotation, date, head: 'HEAD', scope: env.AUDIT_SCOPE });
if (review) plan.inventory = plan.targets;
else plan.rule = rule;
if (!plan.targets.length) throw new Error('No eligible audit targets; check scope and profile');

if (command === 'matrix') {
  console.log(JSON.stringify({ scenario: groups(plan.targets).map((_, i) => i), trial: [1, 2] }));
} else if (command === 'plan') {
  const { head, evidence } = plan;
  const targets = input === undefined ? plan.targets : groups(plan.targets)[Number(input)];
  if (!targets) throw new Error('Unknown live audit group');
  if (input !== undefined) {
    const selected = new Set(targets);
    evidence.imports = evidence.imports.filter(link => selected.has(link.from) || selected.has(link.to));
    for (const key of ['duplicates', 'conflicts']) evidence[key] = evidence[key].filter(g => g.functions.some(f => selected.has(f.path)));
    evidence.recentFixes = evidence.recentFixes.filter(f => [...f.paths, ...f.siblings].some(path => selected.has(path)));
  }
  const owners = Object.fromEntries(targets.map(path => [path, plan.owners[path]]));
  console.log(JSON.stringify({ head, date, targets, rule, rules: rule ? { [rule]: rules[rule] } : rules, owners, evidence }, null, 2));
} else if (review) {
  const investigation = read('investigation.json');
  const verification = read('verification.json');
  const liveCheck = command === 'validate' && env.CALIBRATION === 'false' && env.RUNNER_TEMP;
  const findings = assess(plan, investigation, verification, {
    onMissingProof: liveCheck ? sites => saveRetryHints('verification.json', sites) : undefined,
  });
  if (command === 'validate') process.exit(0);
  const bundle = redact(findings, investigation, verification, input ? env.DREAMING_PRIVATE_DECISIONS : '');
  if (env.CALIBRATION === 'true' && !input) {
    const answer = JSON.parse(env.CALIBRATION_ANSWER);
    const flagged = new Set(verification.verdicts.filter(v => v.sensitive).map(v => v.finding));
    bundle.calibration = { ...privateScore(answer, plan.head, findings),
      flagged: investigation.findings.filter((f, i) => f.sensitive || flagged.has(i)).length };
  }
  if (input || env.DREAMING_TRIAGE_PUBLIC_KEY) {
    const restricted = findings.flatMap((f, index) => f.sensitive || f.severity === 'P0'
      ? [{ ...f, candidate: investigation.findings[index], review: verification.verdicts.find(v => v.finding === index) }] : []);
    if (restricted.length) seal({ head: plan.head, date: plan.date, targets: plan.targets, restricted },
      env.DREAMING_TRIAGE_PUBLIC_KEY, join(env.RUNNER_TEMP, 'triage.gpg'));
    if (input && env.DREAMING_PRIVATE_MATCH_KEY) {
      if (!env.GITHUB_RUN_ID) throw new Error('Private matching requires a run ID');
      bundle.privateTags = privateTags(restricted, env.DREAMING_PRIVATE_MATCH_KEY,
        [env.GITHUB_RUN_ID, plan.head, plan.targets]);
    }
  }
  if (input) {
    bundle.receipts = { name: input, date: plan.date, rule: plan.rule,
      discovery: read(join(env.RUNNER_TEMP, 'discovery.json')), verification: read(join(env.RUNNER_TEMP, 'verification.json')) };
  }
  console.log(JSON.stringify(bundle));
} else if (command === 'evaluate') {
  // The answer key stays outside the model checkout until both reviews are complete.
  const findings = assess(plan, read('investigation.json'), read('verification.json'));
  console.log(JSON.stringify(evaluate(read(input), findings)));
} else if (command === 'calibrate') {
  const bundle = read(input);
  const { findings, restricted } = checked(plan, bundle);
  console.log(JSON.stringify(calibrationScore(read(process.argv[4]), findings, restricted, bundle.calibration)));
} else if (['report', 'publish'].includes(command)) {
  const write = command === 'publish';
  const previous = env.AUDIT_METRICS === undefined ? rotation : loadMetrics(cwd);
  const repo = env.GITHUB_REPOSITORY;
  if (write && (!repo || !env.GITHUB_ACTIONS || env.GITHUB_SHA !== plan.head)) throw new Error('Publication requires a pinned Actions checkout');
  // Actions keeps this sequence number across retries, including same-day runs.
  const runNumber = Number(env.GITHUB_RUN_NUMBER);
  if (write && !(runNumber >= (previous.runNumber ?? 1))) {
    throw new Error('A newer audit already published. Start a new run instead of retrying this one.');
  }
  if (write) plan.runNumber = runNumber;
  const { findings, restricted: totals, observations, alerts, stats, comparison } = write || statSync(input).isDirectory()
    ? combined(plan, input, read, previous.comparison) : checked(plan, read(input));
  const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  const closed = new Set();
  const labels = write ? feedback({ repo, records: previous.records, gh, closed }) : {};
  const approved = (env.DREAMING_ISSUE_RULES || '').split(',').map(s => s.trim()).filter(Boolean);
  if (approved.some(id => !Object.hasOwn(rules, id))) throw new Error('Unknown publication rule');
  const result = advance(plan, findings, previous, labels, approved);
  if (write && env.DREAMING_RESOLUTIONS) {
    try {
      reconcile(cwd, result, plan, JSON.parse(env.DREAMING_RESOLUTIONS), repo, number =>
        JSON.parse(gh('pr', 'view', String(number), '--repo', repo, '--json', 'mergedAt,mergeCommit,closingIssuesReferences')), closed);
    } catch (error) {
      // Review input is independent of audit evidence. Save the audit and fail the job.
      console.error('Resolution batch rejected:', error instanceof SyntaxError ? 'invalid JSON' : error.message);
      process.exitCode = 1;
    }
  }
  if (write) result.state.runNumber = runNumber;
  if (rotation.production) result.state.production = rotation.production;
  if (stats) {
    result.state.comparison = comparison;
    if (!rule) for (const path of plan.targets) result.state.coverage[path].receipts = true;
  }
  const run = `${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT}`;
  result.state.triage = pendingTriage(previous.triage, alerts, run, env.DREAMING_ACK_RUN);
  if (write && result.eligible.length) {
    const ids = publish({ findings: result.eligible.toSorted((a, b) => a.severity.localeCompare(b.severity)),
      records: previous.records, head: plan.head, repo, limit: 3, gh });
    const linked = result.current.filter(r => ids[r.id]);
    for (const r of linked) r.issue = ids[r.id];
    const decisions = feedback({ repo, records: linked, gh });
    for (const r of linked) r.status = decisions[r.id] ?? 'reported';
  }
  const mode = write && approved.length ? `Issue rules: ${approved.join(', ')}` : 'Shadow mode — no issue creation';
  const coverage = coverageSummary(plan, result.state.coverage);
  const report = [dashboard(plan, result, totals, coverage), observations?.P3 > totals.P3 &&
    `P3: ${observations.P3} private reports grouped into ${totals.P3} findings. Alerts are counted separately.`,
    stats && describe(stats), mode].filter(Boolean).join('\n\n');
  console.log(report);
  printDetails(findings, repo);
  if (write) saveMetrics(cwd, result.state, report, {
    run, date, head: plan.head, rule, targets: plan.targets, stats, coverage, suspended: result.suspended,
    leads: { duplicates: plan.evidence.duplicates.length, conflicts: plan.evidence.conflicts.length, recentFixes: plan.evidence.recentFixes.length },
    scoped: Boolean(env.AUDIT_SCOPE), model, effort, catalogVersion, parser: plan.evidence.parser, approved, restricted: totals, observations, alerts, findings: result.current,
  });
  if (Object.values(alerts).some(Boolean)) {
    console.error('Restricted findings require private triage. Check the encrypted triage artifacts or investigate locally.');
    process.exitCode = 1;
  }
} else {
  throw new Error('Expected plan, bundle, report <bundle>, publish <bundle>, calibrate <bundle> <answer-key> or evaluate <answer-key>');
}

// Keep prose transient. Only the run summary, not the metrics branch, gets the review details.
function printDetails(findings, repo) {
  for (const finding of findings.toSorted((a, b) => a.severity.localeCompare(b.severity))) {
    if (finding.sensitive || finding.severity === 'P0') continue;
    console.log(`\n### ${finding.severity} ${finding.confidence} · ${safeText(finding.title)} (${finding.verdict})\n`);
    console.log(safeText(finding.impact));
    for (const { path, line } of finding.evidence) {
      const href = repo && `https://github.com/${repo}/blob/${plan.head}/${path.split('/').map(encodeURIComponent).join('/')}#L${line}`;
      const label = `${safeText(path)}:${line}`;
      console.log(href ? `- [${label}](${href})` : `- ${label}`);
    }
  }
}
