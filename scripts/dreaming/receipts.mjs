import { existsSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { expand } from './citations.mjs';
import { trackedFiles } from './gates.mjs';

function inside(root, path) {
  const name = relative(root, path);
  return name && name !== '..' && !name.startsWith(`..${sep}`) && !isAbsolute(name) ? name : null;
}

function targetsOf(plan, root) {
  if (!Array.isArray(plan?.targets) || !plan.targets.length) throw new Error('Invalid receipt plan');
  const targets = plan.targets.map(path => {
    if (typeof path !== 'string' || !path || path.includes('\0') || isAbsolute(path) ||
        inside(root, resolve(root, path)) !== path) throw new Error('Invalid receipt plan');
    return path;
  });
  if (new Set(targets).size !== targets.length) throw new Error('Invalid receipt plan');
  return targets;
}

function blocks(message) {
  return Array.isArray(message?.message?.content) ? message.message.content : [];
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content) || !content.length ||
      content.some(part => part?.type !== 'text' || typeof part.text !== 'string')) return null;
  return content.map(part => part.text).join('\n');
}

const newlines = text => text.replace(/\r\n/g, '\n');
const withoutFinalNewline = text => text.endsWith('\n') ? text.slice(0, -1) : text;

function sameText(actual, expected) {
  return typeof actual === 'string' &&
    withoutFinalNewline(newlines(actual)) === withoutFinalNewline(expected);
}

export function textRange(text, source, request) {
  if (typeof text !== 'string') return null;
  const start = request.start;
  const count = Math.min(request.limit ?? source.lines.length, source.lines.length - start);
  if (count <= 0) return null;
  if (sameText(text, source.lines.slice(start, start + count).join('\n'))) return [start, start + count];
  // Native Read renders numbered lines and may append its safety reminder.
  // Every returned source line must match, in order, at the requested offset.
  const rendered = newlines(text).split('\n');
  let length = 0;
  for (const line of rendered) {
    const match = line.match(/^[ \t]*(\d+)[→\t](.*)$/);
    if (!match) break;
    if (Number(match[1]) !== start + length + 1 || match[2] !== source.lines[start + length]) return null;
    length++;
  }
  if (!length || length > count) return null;
  const rest = rendered.slice(length).join('\n').trim();
  return !rest || /^<system-reminder>[\s\S]*<\/system-reminder>$/.test(rest) ? [start, start + length] : null;
}

function sourceOf(root, path) {
  try {
    const file = realpathSync(resolve(root, path));
    if (!inside(realpathSync(root), file) || !statSync(file).isFile()) return null;
    const source = newlines(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file)));
    if (!source.trim() || source.includes('\0')) return null;
    const lines = source.split('\n');
    return { lines, count: lines.length - (source.endsWith('\n') ? 1 : 0) };
  } catch {
    // Missing, unreadable, binary and out-of-checkout files provide no evidence.
    return null;
  }
}

function sdkRange(metadata, root, request, source) {
  const file = metadata?.file;
  if (metadata?.type !== 'text' || !file || typeof file.filePath !== 'string' ||
      inside(root, resolve(root, file.filePath)) !== request.path || file.startLine !== request.start + 1 ||
      !Number.isInteger(file.numLines) || file.numLines <= 0 ||
      ![source.count, source.lines.length].includes(file.totalLines) ||
      request.start + file.numLines > file.totalLines ||
      (request.limit !== undefined && file.numLines > request.limit)) return null;
  const end = request.start + file.numLines;
  return sameText(file.content, source.lines.slice(request.start, end).join('\n')) ? [request.start, end] : null;
}

export function complete(ranges, count) {
  let end = 0;
  for (const [start, next] of ranges.sort((left, right) => left[0] - right[0])) {
    if (start > end) return false;
    end = Math.max(end, next);
  }
  return end >= count;
}

// Only fixed diagnostics can cross the private transcript boundary.
class ReceiptError extends Error {}

// Only paired native Read actions count. Model output and inspected claims are
// deliberately ignored. Call separately for each pass with its own execution.
export function receipts(plan, execution, root = process.cwd(), response) {
  const targets = targetsOf(plan, root);
  const messages = Array.isArray(execution) ? execution : execution?.messages;
  if (!Array.isArray(messages)) throw new ReceiptError('READ_TRANSCRIPT');
  const assigned = new Set(targets);
  const cited = new Map();
  for (const row of response?.findings ?? response?.verdicts ?? []) {
    for (const id of [...row.evidence, ...(row.refutation?.evidence ?? [])]) {
      const match = typeof id === 'string' && id.match(/^(.+):([1-9]\d*)$/);
      if (!match) throw new ReceiptError('CITE_FORMAT');
      const [, path, line] = match;
      if (inside(root, resolve(root, path)) !== path || path.includes('\0')) throw new ReceiptError('CITE_FORMAT');
      if (path.split('/').some(part => part === '.git' || part.startsWith('.env') || part.includes('token'))) throw new ReceiptError('CITE_EXCLUDED');
      assigned.add(path);
      cited.set(id, { path, line: Number(line) });
    }
  }
  const ids = new Map();
  for (const message of messages) {
    if (message?.type !== 'assistant') continue;
    for (const block of blocks(message)) {
      if (block?.type === 'tool_use' && typeof block.id === 'string' && block.id) {
        ids.set(block.id, (ids.get(block.id) || 0) + 1);
      }
    }
  }
  const pending = new Map();
  const ranges = new Map();
  const sources = new Map();
  for (const message of messages) {
    for (const block of blocks(message)) {
      if (message.type === 'assistant' && block?.type === 'tool_use' && block.name === 'Read' && ids.get(block.id) === 1) {
        const input = block.input;
        if (typeof input?.file_path !== 'string' || !input.file_path || input.file_path.includes('\0') ||
            (input.offset !== undefined && (!Number.isInteger(input.offset) || input.offset < 1)) ||
            (input.limit !== undefined && (!Number.isInteger(input.limit) || input.limit < 1)) ||
            input.pages !== undefined) continue;
        const path = inside(root, resolve(root, input.file_path));
        if (assigned.has(path)) pending.set(block.id, { path, start: (input.offset ?? 1) - 1, limit: input.limit });
      }
      if (message.type !== 'user' || block?.type !== 'tool_result') continue;
      const request = pending.get(block.tool_use_id);
      pending.delete(block.tool_use_id);
      if (!request || (block.is_error !== undefined && block.is_error !== false)) continue;
      const { path } = request;
      if (!sources.has(path)) sources.set(path, sourceOf(root, path));
      const source = sources.get(path);
      if (!source) continue;
      const range = message.tool_use_result === undefined
        ? textRange(textOf(block.content), source, request)
        : sdkRange(message.tool_use_result, root, request, source);
      if (range) {
        if (!ranges.has(path)) ranges.set(path, []);
        ranges.get(path).push(range);
      }
    }
  }
  const read = targets.filter(path => ranges.has(path) && complete(ranges.get(path), sources.get(path).count));
  if (response && read.length === targets.length) {
    // The gate independently compares the resolved lines with Git before export.
    const index = new Map();
    const missed = [];
    let failure;
    for (const [id, { path, line }] of cited) {
      const chunks = ranges.get(path);
      if (chunks && line > sources.get(path).count) {
        failure ??= 'CITE_PAST_EOF';
      } else if (!chunks?.some(([start, end]) => line > start && line <= end)) {
        failure ??= chunks ? 'CITE_OUTSIDE_READ' : 'CITE_UNREAD';
        missed.push({ path, line });
      } else {
        const quote = sources.get(path).lines[line - 1];
        if (!quote.trim()) failure ??= 'CITE_BLANK';
        else index.set(id, { path, line, quote });
      }
    }
    if (failure) throw new ReceiptError(failure, { cause: missed });
    expand(index, { findings: response.findings ?? [] }, { verdicts: response.verdicts ?? [] });
    response.inspected = read;
  }
  return read;
}

function safePath(path) {
  return JSON.stringify(path).replace(/[^\x20-\x7e]/g, character =>
    `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

// Each blind job has its own runner. Never show the other stage's retry hints,
// carry forward a receipt, or put supporting paths into action outputs.
function retryFile(stage) {
  return join(process.env.RUNNER_TEMP, `read-again-${stage}`);
}

export function saveRetryHints(stage, sites) {
  const hints = sites.map(({ path, line }) => ({ path, line }));
  writeFileSync(retryFile(stage), JSON.stringify(hints), { mode: 0o600 });
}

function review(plan, execution, stage) {
  const response = stage && JSON.parse(readFileSync(stage, 'utf8'));
  try {
    const read = receipts(plan, execution, process.cwd(), response);
    if (stage && read.length === plan.targets.length) writeFileSync(stage, JSON.stringify(response));
    return read;
  } catch (error) {
    if (error instanceof ReceiptError && error.cause?.length && process.env.CALIBRATION === 'false' && process.env.RUNNER_TEMP) {
      const tracked = trackedFiles(plan.head, process.cwd());
      const hints = error.cause.filter(({ path, line }) => tracked.has(path) && Number.isSafeInteger(line));
      saveRetryHints(stage, hints);
    }
    throw error;
  }
}

if (import.meta.main) {
  try {
    const indexOnly = process.argv[3] === '--index';
    const result = indexOnly ? undefined : process.argv[3];
    if (result && !['investigation.json', 'verification.json'].includes(result)) throw new Error('Invalid receipt stage');
    const plan = indexOnly ? { targets: ['citations.jsonl'] } : JSON.parse(readFileSync('plan.json', 'utf8'));
    if (process.argv[2] === '--prepare' && result) {
      const file = retryFile(result);
      plan.readAgain = [];
      if (existsSync(file)) {
        plan.readAgain = JSON.parse(readFileSync(file, 'utf8'));
        unlinkSync(file);
      }
      writeFileSync('plan.json', JSON.stringify(plan, null, 2));
      process.exit(0);
    }
    const execution = JSON.parse(readFileSync(process.argv[2], 'utf8'));
    const read = review(plan, execution, result);
    process.stdout.write(`${JSON.stringify(read)}\n`);
    const observed = new Set(read);
    const missing = plan.targets.filter(path => !observed.has(path));
    if (missing.length) {
      process.stderr.write(`READ_INCOMPLETE: Missing Read coverage: ${missing.map(safePath).join(', ')}\n`);
      process.exitCode = 1;
    }
  } catch (error) {
    // Parser errors and filesystem exceptions can contain model or secret data.
    const code = error instanceof ReceiptError ? error.message : 'READ_INPUT';
    process.stdout.write('[]\n');
    process.stderr.write(`${code}: Unable to verify Read coverage\n`);
    process.exitCode = 1;
  }
}
