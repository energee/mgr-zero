// Call from a serialized, non-model job using the repository GITHUB_TOKEN.
export function reconcilePin({ gh, repo, key, title, markdown }) {
  const start = `<!-- ${key}:begin -->`;
  const end = `<!-- ${key}:end -->`;
  const section = `${start}\n${markdown}\n${end}`;
  const [owner, name] = repo.split('/');
  const pins = JSON.parse(gh('api', 'graphql', '-F', `owner=${owner}`, '-F', `name=${name}`, '-f',
    'query=query($owner:String!, $name:String!){repository(owner:$owner,name:$name){pinnedIssues(first:3){nodes{issue{number}}}}}'));
  const pinned = pins.data.repository.pinnedIssues.nodes.map(node => node.issue.number);
  const issue = (...args) => gh('issue', ...args, '--repo', repo);
  const matches = JSON.parse(issue('list', '--state', 'all', '--search', `"${title}" in:title`, '--limit', '1000', '--json', 'number,title'));
  if (matches.length >= 1000) throw new Error('Dashboard title search incomplete');
  // Search can lag immediately after creation. Enumerate the bot's issues, including renamed and closed ones.
  const pages = JSON.parse(gh('api', '--paginate', '--slurp', `repos/${repo}/issues?state=all&creator=github-actions%5Bbot%5D&per_page=100`));
  const owned = pages.flat().filter(i => !i.pull_request && i.user.login === 'github-actions[bot]' && i.body?.includes(start));
  if (owned.length > 1 || matches.some(i => i.title === title && i.number !== owned[0]?.number)) {
    throw new Error('Ambiguous dashboard identity; reconcile duplicate titles or markers manually');
  }
  let number = owned[0]?.number;
  if (!number) {
    if (pinned.length >= 3) throw new Error('No available issue pin; no existing pin was removed');
    const url = issue('create', '--title', title, '--body', `${section}\n\n## Maintainer notes\n`).trim();
    number = Number(new URL(url).pathname.split('/').at(-1));
    if (!Number.isSafeInteger(number) || number < 1) throw new Error('Unexpected created issue URL');
  } else {
    const original = owned[0];
    const current = JSON.parse(gh('api', `repos/${repo}/issues/${number}`));
    if (current.body !== original.body || current.state !== original.state) throw new Error('Dashboard changed during refresh; retry');
    if (current.state !== 'open') throw new Error('Dashboard was closed; reopen it to resume updates');
    const body = current.body;
    const begin = body.indexOf(start);
    const finish = body.indexOf(end);
    if (finish < begin || begin !== body.lastIndexOf(start) || finish !== body.lastIndexOf(end)) {
      throw new Error('Damaged dashboard markers; refusing to replace human text');
    }
    const next = body.slice(0, begin) + section + body.slice(finish + end.length);
    if (next !== body) issue('edit', String(number), '--body', next);
  }
  if (!pinned.includes(number)) issue('pin', String(number));
  return `https://github.com/${repo}/issues/${number}`;
}
