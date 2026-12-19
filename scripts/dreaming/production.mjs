import { execFileSync } from 'node:child_process';
import { appRoute } from './collect.mjs';

const day = 86_400_000;
const iso = time => new Date(time).toISOString();
const dayOf = row => row.timestamp.slice(0, 10);
const latency = row => row?.vercel_function_invocation_ttfb_ms_p95 ?? null;
function sum(rows, include = () => true) {
  let total = 0;
  for (const row of rows) {
    const n = row.vercel_function_invocation_count_count;
    if (!Number.isSafeInteger(n) || n < 0) throw new Error('Invalid invocation count');
    if (include(row)) total += n;
  }
  return total;
}

// Only counts and repository-owned route templates cross the collector boundary.
export function summarizeProduction({ date, routes, starts, commands, failures, p95, baselineP95, deployments, timings }) {
  const today = row => dayOf(row) === date;
  const previous = iso(Date.parse(date) - day).slice(0, 10);
  const requests = sum(starts, today);
  const baseline = sum(starts) - requests;
  const errors = sum(failures, today);
  const commandErrors = sum(failures, row => today(row) && row.route === '/api/command');
  const alerts = [];
  const signal = (kind, severity = 'P3', route = null, count = 0) => alerts.push({ kind, severity, route, count });
  const byRoute = new Map();
  const signatures = new Map();
  for (const row of failures) {
    const n = row.vercel_function_invocation_count_count;
    if (!n || !routes.has(row.route)) continue;
    if (today(row)) byRoute.set(row.route, (byRoute.get(row.route) ?? 0) + n);
    const key = JSON.stringify([row.route, row.httpStatus, row.errorCode]);
    if (!signatures.has(key)) signatures.set(key, { route: row.route, days: new Set() });
    signatures.get(key).days.add(dayOf(row));
  }
  for (const [route, count] of byRoute) {
    const command = route === '/api/command';
    if (count >= (command ? 3 : 2)) signal(command ? 'command' : 'route', 'P2', route, count);
  }
  const recurring = new Map();
  for (const { route, days } of signatures.values()) {
    if (days.size >= 2 && days.has(date)) recurring.set(route, Math.max(days.size, recurring.get(route) ?? 0));
  }
  for (const [route, days] of recurring) signal('recurring', 'P3', route, days);
  const slower = value => baselineP95 > 0 && value >= 1.5 * baselineP95;
  if (baseline >= 200 && requests >= 50 && slower(p95)) signal('latency');
  const isCold = row => row.functionStartType === 'cold';
  const cold = sum(starts, row => today(row) && isCold(row));
  const prior = starts.filter(row => dayOf(row) < previous);
  const priorVolume = sum(prior);
  if (priorVolume >= 200) {
    const rate = sum(prior, isCold) / priorVolume;
    if ([previous, date].every(d => {
      const rows = starts.filter(row => dayOf(row) === d);
      const volume = sum(rows);
      return volume >= 50 && sum(rows, isCold) / volume >= Math.max(rate * 2, rate + 0.05);
    })) signal('cold');
  }
  // A deployment first observed today is a lead, not attribution of cause.
  const known = new Set(deployments.filter(r => !today(r) && r.vercel_function_invocation_count_count > 0).map(r => r.deploymentId));
  if (baseline >= 200) {
    const rate = (sum(failures) - errors) / baseline;
    for (const row of deployments) {
      const id = row.deploymentId;
      const volume = row.vercel_function_invocation_count_count;
      if (!today(row) || !id || known.has(id) || volume < 50) continue;
      const failed = sum(failures, r => today(r) && r.deploymentId === id);
      const duration = latency(timings.find(r => today(r) && r.deploymentId === id));
      if (slower(duration) || (failed >= 3 && failed / volume >= Math.max(2 * rate, rate + 0.01))) {
        signal('deployment');
        break;
      }
    }
  }
  return { date, requests, errors, commands: sum(commands, today), commandErrors, cold,
    p95: p95 === null ? null : Math.round(p95), baselineP95: baselineP95 === null ? null : Math.round(baselineP95), alerts };
}

if (import.meta.main) {
  const { VERCEL_PROJECT, VERCEL_SCOPE, AUDIT_DATE } = process.env;
  const end = Date.parse(AUDIT_DATE ?? iso(Date.now()).slice(0, 10));
  const date = iso(end - day).slice(0, 10);
  function query(metric, dimensions = [], filter, until = end) {
    const args = ['metrics', `vercel.function_invocation.${metric}`, '--project', VERCEL_PROJECT, '--scope', VERCEL_SCOPE,
      '--prod', '--since', iso(end - 7 * day), '--until', iso(until), '--granularity', '1d', '--json'];
    if (process.env.VERCEL_TOKEN) args.push('--token', process.env.VERCEL_TOKEN);
    if (metric === 'ttfb_ms') args.push('--aggregation', 'p95');
    if (filter) args.push('--filter', filter);
    if (dimensions.length) args.push('--limit', '500');
    for (const dimension of dimensions) args.push('--group-by', dimension);
    const raw = execFileSync('vercel', args, { encoding: 'utf8', stdio: 'pipe', timeout: 45000, maxBuffer: 8 * 1024 * 1024 });
    const result = JSON.parse(raw);
    if (result.query.startTime !== iso(end - 7 * day) || result.query.endTime !== iso(until) || result.summary.length >= 500) {
      throw new Error('Incomplete metrics window');
    }
    return result;
  }
  try {
    if (!VERCEL_PROJECT || !VERCEL_SCOPE) throw new Error('Project and scope required');
    const routes = new Set(execFileSync('git', ['ls-files', '-z', 'app'], { encoding: 'utf8' }).split('\0').map(appRoute).filter(Boolean));
    const status = query('count', ['httpStatus']).summary;
    const codes = status.filter(r => /^5\d\d$/.test(r.httpStatus));
    const failures = codes.length ? query('count', ['route', 'httpStatus', 'errorCode', 'deploymentId'],
      codes.map(row => `httpStatus:${row.httpStatus}`).join(' OR ')).data : [];
    const starts = query('count', ['functionStartType']).data;
    const deployments = query('count', ['deploymentId']).data;
    if (sum(failures) !== sum(codes) || sum(status) !== sum(starts) || sum(status) !== sum(deployments)) {
      throw new Error('Incomplete metric groups');
    }
    const snapshot = summarizeProduction({ date, routes, failures, starts, deployments,
      commands: query('count', [], 'route:"/api/command"').data,
      p95: latency(query('ttfb_ms').data.find(row => dayOf(row) === date)),
      baselineP95: latency(query('ttfb_ms', [], undefined, end - day).summary[0]),
      timings: query('ttfb_ms', ['deploymentId']).data });
    console.log(JSON.stringify(snapshot));
  } catch {
    // CLI errors can contain account identifiers or request data.
    console.error('Production metrics incomplete. Check Vercel CLI access, project, query limits and UTC window.');
    process.exitCode = 1;
  }
}
