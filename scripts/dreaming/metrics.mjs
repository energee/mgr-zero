import { execFileSync } from 'node:child_process';

const branch = 'dreaming/metrics';
const ref = `refs/remotes/origin/${branch}`;

function git(cwd, args, input) {
  return execFileSync('git', args, { cwd, input, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim();
}

function snapshot(cwd) {
  return git(cwd, ['for-each-ref', '--format=%(objectname)', ref]);
}

export function loadMetrics(cwd, parent = snapshot(cwd)) {
  if (parent && !/^[0-9a-f]{40,64}$/.test(parent)) throw new Error('Invalid planning snapshot');
  return parent ? JSON.parse(git(cwd, ['show', `${parent}:state.json`])) : { records: [], coverage: {} };
}

// A maintainer verifies the behavior. Check the submitted links against the
// audited tree, not the model's prose or the PR title, before recording credit.
export function reconcile(cwd, result, plan, review, repo, pull, closed = new Set()) {
  if (review.head !== plan.head) throw new Error('Resolution review is for a different checkout');
  const records = new Map(result.state.records.map(row => [row.id, row]));
  // A current sighting may have upgraded its legacy ID during advance().
  for (const [old, id] of result.renamed) records.set(old, records.get(id));
  const changes = new Map();
  const pending = [];
  // Historic records have no quotes. Require an explicit reviewed mapping;
  // never infer an alias from similar names or retroactively count agreement.
  const duplicates = review.duplicates ?? {};
  const aliases = [];
  for (const [id, target] of Object.entries(duplicates)) {
    const row = records.get(id);
    const canonical = records.get(target);
    if (!row || !canonical || row === canonical || row.rule !== canonical.rule
        || !row.paths.some(path => canonical.paths.includes(path))
        || row.issue || Object.hasOwn(duplicates, target) || Object.hasOwn(review.fixes, id)) {
      throw new Error(`Invalid duplicate review for ${id}`);
    }
    if (result.current.includes(row) || row.status !== 'verified' || canonical.status !== 'verified'
        || row.severity !== canonical.severity || row.lastSeen > canonical.lastSeen) {
      console.warn(`::warning::Skipped duplicate ${id}: fresh evidence or conflicting decision`);
      continue;
    }
    aliases.push({ row, canonical });
  }
  for (const [id, prs] of Object.entries(review.fixes)) {
    const row = records.get(id);
    if (!row || !Array.isArray(prs) || !prs.length || !prs.every(n => Number.isSafeInteger(n) && n > 0)) {
      throw new Error('Expected a known finding and merged PR numbers');
    }
    // A fresh sighting or a contrary maintainer decision wins over the request.
    if (row.resolution) continue;
    const eligible = row.issue
      ? closed.has(row.issue) && ['closed', 'confirmed', 'regressed', 'resolved'].includes(row.status)
      : row.status === 'verified';
    if (result.current.includes(row) || !eligible) {
      console.warn(`::warning::No resolution credit for ${id}: current finding or ineligible status (${row.status})`);
      continue;
    }
    for (const number of prs) {
      if (!changes.has(number)) {
        const { mergedAt, mergeCommit, closingIssuesReferences } = pull(number);
        const sha = mergeCommit?.oid;
        if (!mergedAt || !/^[a-f0-9]{40}$/.test(sha)) throw new Error(`PR #${number} is not merged`);
        git(cwd, ['merge-base', '--is-ancestor', sha, plan.head]);
        const paths = git(cwd, ['diff', '--no-renames', '--name-only', '-z', `${sha}^1`, sha]).split('\0');
        const issues = closingIssuesReferences.filter(({ repository }) =>
          `${repository.owner.login}/${repository.name}`.toLowerCase() === repo.toLowerCase());
        changes.set(number, { paths, sha, date: mergedAt.slice(0, 10), issues: issues.map(issue => issue.number) });
      }
      const change = changes.get(number);
      if (change.date < row.lastSeen || (row.lastVerifiedHead &&
          git(cwd, ['merge-base', change.sha, row.lastVerifiedHead]) === change.sha)) {
        throw new Error(`PR #${number} predates the latest sighting`);
      }
      if (!row.paths.some(path => change.paths.includes(path))) {
        throw new Error(`PR #${number} did not touch a finding path`);
      }
    }
    if (row.issue && !prs.some(number => changes.get(number).issues.includes(row.issue))) {
      throw new Error(`No matching closing PR for issue #${row.issue}`);
    }
    pending.push({ row, prs: [...new Set(prs)] });
  }
  // Commit the batch only after all submitted links have been checked.
  for (const { row, canonical } of aliases) {
    row.status = 'duplicate';
    row.duplicateOf = canonical.id;
    if (row.firstSeen < canonical.firstSeen) canonical.firstSeen = row.firstSeen;
  }
  for (const { row, prs } of pending) {
    if (row.status !== 'resolved') result.resolved.push(row);
    row.status = 'resolved';
    row.resolution = { prs, head: plan.head, date: plan.date };
  }
}

// No checkout, working index, merge or force push.
export function saveMetrics(cwd, state, report, run) {
  const parent = snapshot(cwd);
  const files = {
    'README.md': report, 'state.json': JSON.stringify(state), 'run.json': JSON.stringify(run),
    // This orphan branch contains no application to deploy.
    'vercel.json': JSON.stringify({ git: { deploymentEnabled: false } }),
  };
  const entries = Object.entries(files).map(([path, body]) => {
    const hash = git(cwd, ['hash-object', '-w', '--stdin'], `${body}\n`);
    return `100644 blob ${hash}\t${path}\n`;
  });
  const tree = git(cwd, ['mktree'], entries.join(''));
  const commit = git(cwd, ['-c', 'user.name=github-actions[bot]', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com',
    'commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', `Audit ${run.run}`]);
  git(cwd, ['push', 'origin', `${commit}:refs/heads/${branch}`]);
}
