import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { catalogVersion, rules } from './catalog.mjs';
import { collect } from './collect.mjs';
import { evaluate } from './evaluate.mjs';
import { assess } from './gates.mjs';
import { feedback, publish, safeText } from './issues.mjs';
import { advance, dashboard, pendingTriage, redact } from './ledger.mjs';
import { loadMetrics, saveMetrics } from './metrics.mjs';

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
const previous = ['evaluate', 'bundle'].includes(command) ? { coverage: {}, records: [] } : loadMetrics(cwd);
const date = env.AUDIT_DATE || new Date().toISOString().slice(0, 10);
const rule = env.AUDIT_RULE || '';
if (rule && !Object.hasOwn(rules, rule)) throw new Error('Unknown rule');
// Only the read-only job reuses its assignment. The writer recomputes it at the pinned SHA.
const plan = command === 'bundle' ? read('plan.json') : collect({ profile, ...previous, date, head: 'HEAD', scope: env.AUDIT_SCOPE });
if (command === 'bundle') plan.inventory = plan.targets;
else plan.rule = rule;
if (!plan.targets.length) throw new Error('No eligible audit targets; check scope and profile');

if (command === 'plan') {
  // Only send evidence relevant to this assignment to the models.
  const { head, targets, evidence } = plan;
  const owners = Object.fromEntries(targets.map(path => [path, plan.owners[path]]));
  console.log(JSON.stringify({ head, date, targets, rule, rules: rule ? { [rule]: rules[rule] } : rules, owners, evidence }, null, 2));
} else if (command === 'bundle') {
  const investigation = read('investigation.json');
  const verification = read('verification.json');
  const findings = assess(plan, investigation, verification);
  console.log(JSON.stringify(redact(findings, investigation, verification)));
} else if (command === 'evaluate') {
  // The answer key stays outside the model checkout until both reviews are complete.
  const findings = assess(plan, read('investigation.json'), read('verification.json'));
  console.log(JSON.stringify(evaluate(read(input), findings)));
} else if (['report', 'publish', 'calibrate'].includes(command)) {
  const write = command === 'publish';
  const repo = env.GITHUB_REPOSITORY;
  if (write && (!repo || !env.GITHUB_ACTIONS || env.GITHUB_SHA !== plan.head)) throw new Error('Publication requires a pinned Actions checkout');
  const bundle = read(input);
  const findings = assess(plan, bundle.investigation, bundle.verification);
  const { restricted: totals, alerts } = bundle;
  for (const counts of [totals, alerts]) {
    if (Object.entries(counts).some(([k, v]) => !/^P[0-4]$/.test(k) || !Number.isSafeInteger(v) || v < 0 || v > (totals[k] ?? 0))) {
      throw new Error('Invalid restricted counts');
    }
  }
  const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  const labels = write ? feedback({ repo, records: previous.records, gh }) : {};
  const approved = (env.DREAMING_ISSUE_RULES || '').split(',').map(s => s.trim()).filter(Boolean);
  if (approved.some(id => !Object.hasOwn(rules, id))) throw new Error('Unknown publication rule');
  const result = advance(plan, findings, previous, labels, approved);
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
  const report = `${dashboard(plan, result, totals)}\n\n${mode}`;
  if (command === 'calibrate') {
    // The sample has no operational triage queue. Score only the redacted
    // evidence; an over-rated sample must not erase all other results.
    console.log(JSON.stringify({ ...evaluate(read(process.argv[4]), findings), restricted: totals }));
  } else {
    console.log(report);
    printDetails(findings, repo);
  }
  if (write) saveMetrics(cwd, result.state, report, {
    run, date, head: plan.head, rule, targets: plan.targets,
    scoped: Boolean(env.AUDIT_SCOPE), model: 'sonnet', catalogVersion, parser: plan.evidence.parser, approved, restricted: totals, alerts, findings: result.current,
  });
  if (command !== 'calibrate' && Object.values(alerts).some(Boolean)) {
    console.error('Restricted findings require private triage. Re-run this scope privately; details were not retained.');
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
