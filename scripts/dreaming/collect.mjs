import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { posix } from 'node:path';

const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const unique = (values) => [...new Set(values)].sort(compare);
const within = (path, prefix) => path === prefix || path.startsWith(`${prefix}/`);
const hash = (text) => createHash('sha256').update(text).digest('hex');
const day = 86_400_000;
const testPath = (path) => /(^|\/)(__tests__|tests?)\/|\.(test|spec)\.[^.]+$/.test(path);
const sensitive = /secret|token|password|credential|private.?key|authorization|bearer|api.?key|-----BEGIN|[A-Za-z0-9+/_=-]{40,}/i;
export const excerpt = (text) => sensitive.test(text) ? '[redacted]' : text.slice(0, 240);

export function appRoute(path) {
  if (!/^app\/(?:.*\/)?(?:page|route)\.[cm]?[jt]sx?$/.test(path)) return undefined;
  const segments = path.split('/').slice(1, -1).filter(part => !/^\([^)]*\)$/.test(part));
  return `/${segments.join('/')}`;
}

function safePrefix(value) {
  if (typeof value !== 'string') throw new Error('Paths must be strings');
  const path = value.replace(/\/$/, '');
  if (!path || /^[A-Za-z]:/.test(path) || /[\\\x00-\x1f\x7f]/.test(path)
      || path.split('/').some((part) => !part || part === '.' || part === '..' || part === '.git')) {
    throw new Error('Unsafe repository path');
  }
  return path;
}

function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Invalid date');
  const time = Date.parse(`${value}T00:00:00Z`);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) throw new Error('Invalid date');
  return time;
}

// Token evidence is deliberately conservative, not a claim of semantic equivalence.
// Keep string contents intact so formatting matches but different literals do not.
function tokens(source) {
  const expression = /\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\s+|[A-Za-z_$][\w$]*|\d+(?:\.\d+)?|[^\s]/g;
  return [...source.matchAll(expression)]
    .filter(([text]) => !/^\s|^\/\/|^\/\*/.test(text))
    .map((match) => ({ text: match[0], index: match.index }));
}

function syntax(path, source) {
  const imports = [];
  const functions = [];
  const structures = [];
  const list = tokens(source);
  let offset = 0;
  let line = 1;
  // Both declaration and function starts are visited in source order.
  function lineAt(index) {
    while (offset < index) if (source[offset++] === '\n') line++;
    return line;
  }
  // Capture only bounded, complete structures. Literal values and order matter.
  function structure(name, start, end) {
    const body = list.slice(start, end + 1).map(token => token.text);
    // Keep the fingerprint independent of the classification hint.
    const query = name === 'declaration-pair' && body.some((token, i) =>
      token === 'from' && body[i - 1] === '.' && body[i + 1] === '(' &&
      body[i + 3] === ')' && body[i + 4] === '.' && body[i + 5] === 'select' && body[i + 6] === '(');
    structures.push({ hash: hash(JSON.stringify([name, body])), name, path, line: lineAt(list[start].index),
      ...(query && { rule: 'DUP-004' }) });
  }
  const literal = (token) => token && /^["']/.test(token.text) ? token.text.slice(1, -1) : undefined;
  const closing = (start, open, close) => {
    let depth = 0;
    for (let index = start; index < list.length; index++) {
      if (list[index].text === open) depth++;
      if (list[index].text === close && --depth === 0) return index;
    }
    return -1;
  };
  for (let index = 0; index < list.length; index++) {
    const word = list[index].text;
    if (word === '[' && literal(list[index + 1])) {
      let end = index + 2;
      while (list[end]?.text === ',' && literal(list[end + 1])) end += 2;
      if (list[end]?.text === ',') end++;
      if (list[end]?.text === ']' && end - index >= 8) structure('literal-list', index, end);
    }
    if (word === 'const' && list[index + 2]?.text === '=') {
      // Adjacent declarations inside otherwise different handlers, not entire functions.
      let end = index + 3;
      let count = 0;
      while (end < list.length && end - index < 120) {
        const token = list[end].text;
        if (token === '{' || token === '}') break;
        if (token === ';') {
          if (++count === 2) {
            if (end - index >= 24) structure('declaration-pair', index, end);
            break;
          }
          if (list[end + 1]?.text !== 'const' || list[end + 3]?.text !== '=') break;
        }
        end++;
      }
    }
    if (word === 'from' || word === 'import') {
      const value = literal(list[index + 1]);
      if (value) imports.push(value);
    }
    if ((word === 'import' || word === 'require') && list[index + 1]?.text === '(') {
      const value = literal(list[index + 2]);
      if (value) imports.push(value);
    }
    let cursor = index + 1;
    let name;
    let arrow = false;
    if (word === 'function') {
      if (list[cursor]?.text === '*') cursor++;
      name = list[cursor]?.text === '(' ? 'anonymous' : list[cursor++]?.text;
      // Generic parameter lists precede the ordinary parameters.
      while (cursor < list.length && !['(', ';', '{'].includes(list[cursor].text)) cursor++;
    } else if (['const', 'let', 'var'].includes(word) && list[cursor + 1]?.text === '=') {
      name = list[cursor].text;
      cursor += 2;
      if (list[cursor]?.text === 'async') cursor++;
      arrow = true;
    } else continue;
    if (list[cursor]?.text !== '(') continue;
    const parameterStart = cursor;
    const parameterEnd = closing(cursor, '(', ')');
    if (parameterEnd < 0) continue;
    cursor = parameterEnd + 1;
    // Handle common TypeScript return annotations without treating an object
    // return type as an implementation body.
    if (list[cursor]?.text === ':') {
      cursor++;
      if (list[cursor]?.text === '{') {
        const typeEnd = closing(cursor, '{', '}');
        if (typeEnd < 0) continue;
        cursor = typeEnd + 1;
      } else {
        while (cursor < list.length && !['{', ';', '='].includes(list[cursor].text)) cursor++;
      }
    }
    if (arrow) {
      if (list[cursor]?.text !== '=' || list[cursor + 1]?.text !== '>') continue;
      cursor += 2;
    }
    if (list[cursor]?.text !== '{') continue;
    const bodyEnd = closing(cursor, '{', '}');
    if (bodyEnd < 0) continue;
    const body = list.slice(cursor, bodyEnd + 1).map((token) => token.text);
    if (body.length < 6) continue;
    const parameters = list.slice(parameterStart + 1, parameterEnd).map((token) => token.text);
    functions.push({ hash: hash(JSON.stringify([parameters, body])), path, name,
      line: lineAt(list[index].index) });
  }
  return { imports, functions, structures };
}

function resolveImports(path, specifiers, known, alias) {
  const paths = [];
  for (const specifier of specifiers) {
    const aliased = typeof alias === 'string' && alias.length && specifier.startsWith(alias);
    if (!specifier.startsWith('.') && !aliased) continue;
    const base = posix.normalize(aliased ? specifier.slice(alias.length) : posix.join(posix.dirname(path), specifier));
    const stem = /\.[cm]?js$/.test(base) ? base.replace(/\.[cm]?js$/, '') : base;
    const resolved = [base, ...['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts'].flatMap((extension) => [stem + extension, `${base}/index${extension}`])]
      .find((candidate) => known.has(candidate));
    if (resolved) paths.push(resolved);
  }
  return paths;
}

// Traverse only explicitly approved edges. Read the full importer even if its
// calibration excerpt starts after the imports. Never follow the working tree.
export function replayDependencies(root, approved, alias, known, read) {
  const remaining = new Set(approved.map(safePrefix));
  if (remaining.has(root) || remaining.size !== approved.length) throw new Error('Duplicate replay dependency');
  const sources = new Map();
  const queue = [root];
  for (const path of queue) {
    const body = read(path);
    if (path !== root) sources.set(path, body);
    for (const dependency of resolveImports(path, syntax(path, body).imports, known, alias)) {
      if (remaining.delete(dependency)) queue.push(dependency);
    }
  }
  if (remaining.size) throw new Error(`Unreachable replay dependencies: ${[...remaining].join(', ')}`);
  return sources;
}

function readBlobs(git, entries) {
  if (!entries.length) return new Map();
  const output = git(['cat-file', '--batch'], { input: entries.map((entry) => entry.object).join('\n') + '\n', encoding: null });
  const sources = new Map();
  let offset = 0;
  for (const entry of entries) {
    const end = output.indexOf(10, offset);
    const [object, type, sizeText] = output.subarray(offset, end).toString('ascii').split(' ');
    const size = Number(sizeText);
    if (object !== entry.object || type !== 'blob' || !Number.isSafeInteger(size) || size < 0) throw new Error('Invalid Git blob response');
    offset = end + 1;
    sources.set(entry.path, output.subarray(offset, offset + size).toString('utf8'));
    offset += size + 1;
  }
  return sources;
}

/**
 * Collect immutable HEAD evidence; no application files or Git state are written.
 * @param {{profile: object, coverage?: Record<string,{date: string, blob: string}>, records?: Array<{paths: string[], rule: string, status: string, severity?: string}>, production?: object, date: string, head: string, scope?: string, cwd?: string}} options
 */
export function collect({ profile, coverage = {}, records = [], production, date, head, scope = '', cwd = process.cwd() }) {
  const today = timestamp(date);
  const prefixes = (values = []) => values.map(safePrefix);
  const include = prefixes(profile.include);
  const exclude = prefixes(profile.exclude);
  const critical = prefixes(profile.critical);
  const scopes = scope ? prefixes(scope.split(/[,\n]/).map((part) => part.trim())) : [];
  const ownerPrefixes = Object.entries(profile.owners || {}).map(([concept, paths]) => [concept, prefixes(paths)]);
  if (!Number.isInteger(profile.limit) || profile.limit < 1) throw new Error('Limit must be a positive integer');
  if (typeof head !== 'string' || !head || /[\x00-\x1f\x7f]/.test(head)) throw new Error('Invalid Git head');
  const git = (args, options = {}) => execFileSync('git', args, {
    cwd, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'], ...options,
  });
  const revision = git(['rev-parse', '--verify', '--end-of-options', `${head}^{commit}`]).trim();
  const tree = git(['ls-tree', '-rz', '--full-tree', revision]);
  const entries = [];
  const allPaths = new Set();
  for (const row of tree.split('\0').filter(Boolean)) {
    const tab = row.indexOf('\t');
    const [mode, type, object] = row.slice(0, tab).split(' ');
    if (type !== 'blob' || !['100644', '100755'].includes(mode)) continue;
    const path = row.slice(tab + 1);
    try { safePrefix(path); } catch { continue; } // Unrepresentable paths never enter persisted metadata.
    // Match the model's deny policy before collecting source or patch excerpts.
    if (path.split('/').some(part => part.startsWith('.env') || part.includes('token'))) continue;
    if (exclude.some((prefix) => within(path, prefix))) continue;
    allPaths.add(path);
    if (include.length && !include.some((prefix) => within(path, prefix))) continue;
    if (profile.extensions?.length && !profile.extensions.includes(posix.extname(path))) continue;
    entries.push({ path, object });
  }
  entries.sort((a, b) => compare(a.path, b.path));
  const inventory = entries.map((entry) => entry.path);
  const known = new Set(inventory);
  const candidates = inventory.filter((path) => !scopes.length || scopes.some((prefix) => within(path, prefix)));
  const candidateSet = new Set(candidates);
  const owners = Object.fromEntries(inventory.map((path) => [path,
    ownerPrefixes.filter(([, paths]) => paths.some((prefix) => within(path, prefix))).map(([concept]) => concept).sort(compare)]));
  const since = new Date(today - 90 * day).toISOString();
  const until = new Date(today + day - 1).toISOString();
  // Score the entire window in one pass. Only the newest fixes need patch context.
  const history = git(['log', '--no-merges', '--no-renames', '--format=%x1e%H%x00%cs%x00%s', '--name-only', '-z', `--since-as-filter=${since}`, `--until=${until}`, revision]);
  const churn = Object.fromEntries(inventory.map((path) => [path, 0]));
  const defects = { ...churn };
  const fixesForReview = [];
  for (const entry of history.split('\x1e')) {
    if (!entry) continue;
    const [commit, committed, subject, ...paths] = entry.split('\0');
    if (!/^[a-f0-9]{40,64}$/.test(commit)) throw new Error('Invalid Git history');
    timestamp(committed);
    const fix = /\b(fix(?:es|ed)?|bug|defect|regression|hotfix|security)\b|\bCVE-\d+/i.test(subject);
    const changed = paths.map(path => path.replace(/^\n/, '')).filter(path => allPaths.has(path));
    const affected = changed.filter(path => known.has(path));
    for (const path of affected) {
      churn[path]++;
      if (fix) defects[path]++;
    }
    if (fix && affected.length && fixesForReview.length < 20) {
      fixesForReview.push({ commit, date: committed, subject: excerpt(subject), paths: affected, tests: changed.filter(testPath) });
    }
  }
  const sources = readBlobs(git, entries.filter(({ path }) => /\.[cm]?[jt]sx?$/.test(path)));
  const imports = [];
  const groups = new Map();
  const structures = new Map();
  for (const [path, source] of sources) {
    const parsed = syntax(path, source);
    for (const to of resolveImports(path, parsed.imports, known, profile.alias)) imports.push({ from: path, to });
    for (const [items, index] of [[parsed.functions, groups], [parsed.structures, structures]]) {
      for (const item of items) {
        if (!index.has(item.hash)) index.set(item.hash, []);
        index.get(item.hash).push(item);
      }
    }
  }
  const named = new Map();
  for (const functions of groups.values()) for (const fn of functions) {
    if (fn.name === 'anonymous') continue;
    if (!named.has(fn.name)) named.set(fn.name, []);
    named.get(fn.name).push(fn);
  }
  const conflicts = [...named].filter(([, functions]) => new Set(functions.map((fn) => fn.path)).size > 1
    && new Set(functions.map((fn) => fn.hash)).size > 1)
    .map(([name, functions]) => ({ name, functions })).sort((a, b) => compare(a.name, b.name));
  const links = [...new Map(imports.map((link) => [`${link.from}\0${link.to}`, link])).values()]
    .sort((a, b) => compare(a.from, b.from) || compare(a.to, b.to));
  const duplicates = [...groups, ...structures].filter(([, functions]) => functions.length > 1)
    .map(([hash, functions]) => ({ hash, functions })).sort((a, b) => compare(a.hash, b.hash));
  const blobs = Object.fromEntries(entries.map(({ path, object }) => [path, object]));
  const reviewed = path => coverage[path]?.blob === blobs[path];
  const ages = Object.fromEntries(inventory.map(path => [path,
    reviewed(path) ? Math.max(0, (today - timestamp(coverage[path].date)) / day) : 90]));
  const eligible = path => ages[path] >= 7;
  const recentFixes = fixesForReview.map((commit) => {
    const fixed = new Set(commit.paths);
    const concepts = new Set(commit.paths.flatMap((path) => owners[path]));
    const siblings = new Set(inventory.filter((path) => !fixed.has(path) && owners[path].some((concept) => concepts.has(concept))));
    for (const group of duplicates) if (group.functions.some((fn) => fixed.has(fn.path))) {
      for (const fn of group.functions) if (!fixed.has(fn.path)) siblings.add(fn.path);
    }
    for (const link of links) if (fixed.has(link.to) && !fixed.has(link.from)) siblings.add(link.from);
    // Name collisions, dependencies and directory neighbors are context only.
    const priority = new Set(siblings);
    // Rotation and excerpt limits must not change the repository's risk denominator.
    for (const path of priority) defects[path]++;
    for (const group of conflicts) if (group.functions.some((fn) => fixed.has(fn.path))) {
      for (const fn of group.functions) if (!fixed.has(fn.path)) siblings.add(fn.path);
    }
    for (const link of links) if (fixed.has(link.from) && !fixed.has(link.to)) siblings.add(link.to);
    if (!siblings.size) {
      for (const path of inventory.filter((path) => !fixed.has(path)
        && commit.paths.some((fixedPath) => posix.dirname(fixedPath) === posix.dirname(path))).slice(0, 3)) siblings.add(path);
    }
    const boundedSiblings = [...siblings].sort((a, b) => Number(candidateSet.has(b)) - Number(candidateSet.has(a))
      || Number(priority.has(b)) - Number(priority.has(a)) || Number(eligible(b)) - Number(eligible(a))).slice(0, 8);
    const regression = boundedSiblings.filter(path => priority.has(path));
    return { commit: commit.commit, date: commit.date, subject: commit.subject, paths: commit.paths,
      tests: unique([...commit.tests, ...commit.paths, ...boundedSiblings].filter(testPath)),
      siblings: boundedSiblings.sort(compare), regression,
      rules: unique(['REG-001', ...records.filter(record => record.paths.some(path => fixed.has(path))).map(record => record.rule)]),
      owners: [...concepts].sort(compare) };
  });
  const reach = Object.fromEntries(inventory.map((path) => [path, 0]));
  for (const link of links) reach[link.to]++;
  const observations = Object.fromEntries(inventory.map((path) => [path, 0]));
  const active = records.filter(record => !['closed', 'resolved', 'intentional', 'duplicate', 'false-positive'].includes(record.status));
  for (const record of active) for (const path of new Set(record.paths || [])) if (known.has(path)) observations[path]++;
  const maximum = (values) => Object.values(values).reduce((max, value) => Math.max(max, value), 1);
  const maxDefects = maximum(defects), maxChurn = maximum(churn), maxReach = maximum(reach), maxObservations = maximum(observations);
  const scores = Object.fromEntries(inventory.map((path) => {
    const parts = { critical: critical.some((prefix) => within(path, prefix)) ? 30 : 0,
      defect: 25 * defects[path] / maxDefects, churn: 15 * churn[path] / maxChurn,
      age: 15 * Math.min(90, ages[path]) / 90, reach: 10 * reach[path] / maxReach,
      observations: 5 * observations[path] / maxObservations };
    return [path, { ...parts, total: Object.values(parts).reduce((sum, value) => sum + value, 0) }];
  }));
  // Inventory is path-sorted. Within a tie, take each directory's first file before its second.
  const counts = new Map();
  const round = new Map();
  for (const path of candidates) {
    const key = `${eligible(path)}:${scores[path].total}:${posix.dirname(path)}`;
    const index = counts.get(key) ?? 0;
    round.set(path, index);
    counts.set(key, index + 1);
  }
  const byRisk = (a, b) => Number(eligible(b)) - Number(eligible(a)) || scores[b].total - scores[a].total
    || round.get(a) - round.get(b) || compare(a, b);
  const ranked = [...candidates].sort(byRisk);
  const highRisk = ranked.filter((path) => scores[path].critical || defects[path]
    || active.some((record) => ['P0', 'P1'].includes(record.severity) && record.paths?.includes(path)));
  const limit = Math.min(profile.limit, candidates.length);
  const productionTargets = [];
  if (production?.date === new Date(today - day).toISOString().slice(0, 10)) {
    const routes = new Set(production.alerts.toSorted((a, b) => compare(a.severity, b.severity))
      .map(alert => alert.route).filter(route => typeof route === 'string'));
    for (const route of routes) {
      for (const path of ranked) {
        if (!eligible(path) || productionTargets.includes(path)) continue;
        if (appRoute(path) === route) productionTargets.push(path);
        if (productionTargets.length === Math.min(2, limit)) break;
      }
      if (productionTargets.length === Math.min(2, limit)) break;
    }
  }
  // Production reserves at most two normal slots; the rest retain 50/30/20 rotation.
  const rotationLimit = limit - productionTargets.length;
  const allocation = [0.5, 0.3, 0.2].map((share, index) => ({ index, exact: rotationLimit * share, count: Math.floor(rotationLimit * share) }));
  let remaining = rotationLimit - allocation.reduce((sum, item) => sum + item.count, 0);
  for (const item of [...allocation].sort((a, b) => (b.exact - b.count) - (a.exact - a.count) || a.index - b.index)) {
    if (remaining-- > 0) item.count++;
  }
  const selected = new Set(productionTargets);
  const take = (paths, count) => {
    const result = [];
    for (const path of paths) if (!selected.has(path) && result.length < count) { selected.add(path); result.push(path); }
    return result;
  };
  // Reserve at most two risk slots, one per recent fix, without bypassing the cooldown.
  const priorityFixes = new Set();
  const risk = [];
  for (const fix of recentFixes) {
    if (risk.length === Math.min(2, allocation[0].count)) break;
    const sibling = fix.regression.find(path => candidateSet.has(path) && eligible(path) && !selected.has(path));
    if (!sibling) continue;
    priorityFixes.add(fix);
    selected.add(sibling);
    risk.push(sibling);
  }
  risk.push(...take(ranked, allocation[0].count - risk.length));
  const unreviewed = take(ranked.filter((path) => !reviewed(path)), allocation[1].count);
  const oldest = take([...candidates].sort((a, b) => ages[b] - ages[a] || byRisk(a, b)), allocation[2].count);
  const backfill = take(ranked, limit - selected.size);
  const targets = [...productionTargets, ...risk, ...unreviewed, ...oldest, ...backfill];
  const selectedEvidence = (group) => group.functions.some((fn) => selected.has(fn.path));
  const fixes = recentFixes.filter((fix) => [...fix.paths, ...fix.siblings].some((path) => selected.has(path)))
    .sort((a, b) => Number(priorityFixes.has(b)) - Number(priorityFixes.has(a))
      || Number(b.paths.some((path) => selected.has(path))) - Number(a.paths.some((path) => selected.has(path)))
      || compare(b.date, a.date) || compare(a.commit, b.commit)).slice(0, 5).map((fix) => {
      const relevant = fix.paths.filter(path => selected.has(path));
      const patch = git(['--literal-pathspecs', 'show', '--format=', '--no-ext-diff', '--no-textconv', '--unified=0', fix.commit, '--', ...(relevant.length ? relevant : fix.paths).slice(0, 3)]);
      return { ...fix, changes: patch.split('\n').filter((line) => /^[+-]/.test(line) && !/^(\+\+\+|---)/.test(line)).slice(0, 12).map(excerpt) };
    });
  return { head: revision, date, inventory, targets, highRisk, scores, blobs,
    rotation: { production: productionTargets, risk, unreviewed, oldest, backfill }, owners,
    evidence: { parser: 'lexical',
      imports: links.filter((link) => selected.has(link.from) || selected.has(link.to)),
      duplicates: duplicates.filter(selectedEvidence), conflicts: conflicts.filter(selectedEvidence),
      recentFixes: fixes } };
}
