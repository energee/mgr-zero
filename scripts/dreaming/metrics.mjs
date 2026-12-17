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
