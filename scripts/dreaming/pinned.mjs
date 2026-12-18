export function meter(count, total) {
  if (!Number.isSafeInteger(count) || !Number.isSafeInteger(total) || count < 0 || count > total) throw new Error('Invalid dashboard ratio');
  if (!total) return '—';
  const filled = count > 0 && count < total ? Math.max(1, Math.min(9, Math.round(10 * count / total))) : count ? 10 : 0;
  return `\`${'█'.repeat(filled)}${'░'.repeat(10 - filled)}\` **${Math.round(100 * count / total)}%** · ${count}/${total}`;
}

function bounds(body, start, end) {
  const begin = body.indexOf(start);
  const finish = body.indexOf(end);
  if (begin < 0 || finish < begin || begin !== body.lastIndexOf(start) || finish !== body.lastIndexOf(end)) {
    throw new Error('Damaged dashboard markers; refusing to replace human text');
  }
  return [begin, finish + end.length];
}

// Call from a serialized, non-model job using the repository GITHUB_TOKEN.
export function reconcilePin({ gh, repo, key, title, markdown, sectionKey = key }) {
  const identity = `<!-- ${key}:begin -->`;
  const start = `<!-- ${sectionKey}:begin -->`;
  const end = `<!-- ${sectionKey}:end -->`;
  const [owner, name] = repo.split('/');
  const pins = JSON.parse(gh('api', 'graphql', '-F', `owner=${owner}`, '-F', `name=${name}`, '-f',
    'query=query($owner:String!, $name:String!){repository(owner:$owner,name:$name){pinnedIssues(first:3){nodes{issue{number}}}}}'));
  const pinned = pins.data.repository.pinnedIssues.nodes.map(node => node.issue.number);
  const issue = (...args) => gh('issue', ...args, '--repo', repo);
  // Search can lag immediately after creation. Enumerate the bot's issues, including renamed and closed ones.
  const pages = JSON.parse(gh('api', '--paginate', '--slurp', `repos/${repo}/issues?state=all&creator=github-actions%5Bbot%5D&per_page=100`));
  const botIssues = pages.flat().filter(i => !i.pull_request && i.user.login === 'github-actions[bot]');
  const content = typeof markdown === 'function' ? markdown(botIssues) : markdown;
  const section = `${start}\n${content}\n${end}`;
  const owned = botIssues.filter(i => i.body?.includes(identity));
  if (owned.length > 1) throw new Error('Ambiguous dashboard identity; reconcile duplicate markers manually');
  let number = owned[0]?.number;
  if (!number) {
    if (sectionKey !== key) throw new Error('Run a maintenance audit to create the dashboard before calibration');
    const matches = JSON.parse(issue('list', '--state', 'all', '--search', `"${title}" in:title`, '--json', 'title,author'));
    if (botIssues.some(i => i.title === title) || matches.some(i => i.title === title && i.author?.login === 'app/github-actions')) {
      throw new Error('Bot dashboard exists without a recognized marker; restore it before retrying');
    }
    if (pinned.length >= 3) throw new Error('No available issue pin; no existing pin was removed');
    const url = issue('create', '--title', title, '--body', `${section}\n\nPlease leave maintainer notes in comments, not the automated body.`).trim();
    number = Number(new URL(url).pathname.split('/').at(-1));
    if (!Number.isSafeInteger(number) || number < 1) throw new Error('Unexpected created issue URL');
  } else {
    const original = owned[0];
    const current = JSON.parse(gh('api', `repos/${repo}/issues/${number}`));
    if (current.body !== original.body || current.state !== original.state) throw new Error('Dashboard changed during refresh; retry');
    if (current.state !== 'open') throw new Error('Dashboard was closed; reopen it to resume updates');
    const body = current.body;
    const main = bounds(body, identity, `<!-- ${key}:end -->`);
    let [begin, finish] = main;
    let prefix = '';
    if (sectionKey !== key) {
      if (!body.includes(start) && !body.includes(end)) {
        begin = finish = main[1];
        prefix = '\n\n';
      } else {
        [begin, finish] = bounds(body, start, end);
        if (begin < main[1]) throw new Error('Overlapping dashboard sections');
      }
    }
    const next = body.slice(0, begin) + prefix + section + body.slice(finish);
    if (next !== body) issue('edit', String(number), '--body', next);
  }
  if (!pinned.includes(number)) issue('pin', String(number));
  return `https://github.com/${repo}/issues/${number}`;
}
