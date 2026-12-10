import fs from 'node:fs/promises';
import path from 'node:path';
import { getAgent } from './registry.mjs';
import { requireSessionContext, requireSessionId } from './native-sessions.mjs';

export const HISTORY_BYTES = 32 * 1024 * 1024;
export async function historyFile(home, file) {
  const root = path.resolve(home), target = path.resolve(file);
  if (!target.startsWith(root + path.sep) || await fs.realpath(target) !== target) throw new Error('Unsafe history path.');
  const handle = await fs.open(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > HISTORY_BYTES) throw new Error('History file exceeds the read limit.');
    return await handle.readFile('utf8');
  } finally { await handle.close(); }
}
export async function historyJson(home, file) { return JSON.parse(await historyFile(home, file)); }
export async function historyLines(home, file) {
  const text = await historyFile(home, file);
  return text.slice(0, text.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map(line => JSON.parse(line));
}
export function visibleText(content) {
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? content.filter(part => ['text', 'input_text', 'output_text'].includes(part?.type)
    && typeof part.text === 'string').map(part => part.text).join('\n') : '';
}
export function historyResult(rows, { before }, truncated = false) {
  const messages = [], seen = new Set();
  let bytes = 0;
  for (const row of rows) {
    const timestamp = typeof row.timestamp === 'number' ? row.timestamp : Date.parse(row.timestamp);
    if (!Number.isFinite(timestamp) || timestamp >= before || timestamp <= 0
        || !['user', 'assistant'].includes(row.role) || typeof row.text !== 'string' || !row.text.trim()) continue;
    if (row.id === undefined || row.id === null) continue;
    const id = String(row.id);
    if (!/^[A-Za-z0-9_-]{1,128}$/u.test(id) || seen.has(id)) continue;
    seen.add(id);
    const raw = Buffer.from(row.text);
    const text = raw.length <= 65536 ? row.text : raw.subarray(0, 65532).toString('utf8');
    if (text !== row.text) truncated = true;
    messages.push({ id, role: row.role, text, timestamp }); bytes += Buffer.byteLength(text);
    while (messages.length > 200 || bytes > 480000) { bytes -= Buffer.byteLength(messages.shift().text); truncated = true; }
  }
  return { messages, truncated };
}

// Native resumption arguments come from the immutable launch descriptor, never from a browser history selector.
export async function readNativeHistory({ agent, home, cwd, args, before }) {
  const context = requireSessionContext({ home, cwd });
  if (!Array.isArray(args) || args.length > 8 || !args.every(value => typeof value === 'string')
      || !Number.isSafeInteger(before) || before <= 0) throw new TypeError('Invalid native history request.');
  const catalog = await getAgent(agent)?.sessions?.();
  if (!catalog?.readHistory) throw new Error('Native history is unavailable.');
  const sessionId = args.find(candidate => {
    try { return JSON.stringify(catalog.interactiveArguments({ resume: requireSessionId(candidate) })) === JSON.stringify(args); }
    catch { return false; }
  });
  if (!sessionId) {
    const newSession = args.length === 0 || args.some(candidate => {
      try { return JSON.stringify(catalog.interactiveArguments({ sessionId: requireSessionId(candidate) })) === JSON.stringify(args); }
      catch { return false; }
    });
    if (!newSession) throw new Error('Unrecognized native session arguments.');
    return { messages: [], truncated: false };
  }
  return catalog.readHistory({ ...context, sessionId, before });
}

export function branchMessages(records) {
  const byId = new Map(records.filter(row => row.id && row.type !== 'session').map(row => [row.id, row]));
  let row = [...records].reverse().find(row => row.id && row.type !== 'session');
  const branch = [], seen = new Set();
  while (row && !seen.has(row.id)) { seen.add(row.id); branch.push(row); row = byId.get(row.parentId); }
  return branch.reverse().filter(row => row.type === 'message').map(row => ({
    id: row.id, role: row.message?.role, text: visibleText(row.message?.content), timestamp: row.timestamp,
  }));
}
