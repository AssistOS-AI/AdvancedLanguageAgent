import fs from 'node:fs/promises';
import path from 'node:path';

const LIMIT = 32 * 1024 * 1024;
export const validId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/u.test(id);
const root = home => path.join(home, '.local/share/devin/cli');
async function safeFile(home, file) {
  if (!file.startsWith(path.resolve(home) + path.sep) || await fs.realpath(file) !== file) throw new Error('Unsafe Devin history path.');
  const handle = await fs.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > LIMIT) throw new Error('Devin history exceeds the read limit.');
    return await handle.readFile('utf8');
  } finally { await handle.close(); }
}
async function database(home) {
  const file = path.join(root(home), 'sessions.db');
  try {
    if (await fs.realpath(file) !== file || !(await fs.lstat(file)).isFile()) throw new Error('Unsafe Devin database.');
    for (const suffix of ['-wal', '-shm', '-journal']) {
      const stat = await fs.lstat(file + suffix).catch(error => { if (error.code !== 'ENOENT') throw error; });
      if (stat && !stat.isFile()) throw new Error('Unsafe Devin database sidecar.');
    }
  } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  const { DatabaseSync } = await import('node:sqlite').catch(() => { throw new Error('Devin SQLite history requires Node.js 22.5 or newer.'); });
  const db = new DatabaseSync(file, { readOnly: true });
  db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1000');
  return db;
}
export async function nativeCatalog(home, cwd, limit = 100) {
  const entries = [];
  const files = await fs.readdir(path.join(root(home), 'sessions'), { withFileTypes: true })
    .catch(error => { if (error.code === 'ENOENT') return []; throw error; });
  for (const file of files) {
    if (!file.isDirectory() || !validId(file.name)) continue;
    try {
      const row = JSON.parse(await safeFile(home, path.join(root(home), 'sessions', file.name, 'meta.json')));
      if (row.id === file.name && row.working_directory === cwd && !row.hidden) entries.push(row);
    } catch { /* Ignore incomplete and unsafe native entries. */ }
  }
  const db = await database(home);
  try {
    if (db) entries.push(...db.prepare('SELECT * FROM sessions WHERE working_directory = ? AND hidden = 0 ORDER BY last_activity_at DESC LIMIT ?').all(cwd, limit));
  } finally { db?.close(); }
  return [...new Map(entries.reverse().map(row => [row.id, row])).values()];
}
export async function nativeHistory(home, cwd, id) {
  if (!validId(id)) throw new Error('Invalid Devin session identifier.');
  let session, nodes;
  try {
    session = JSON.parse(await safeFile(home, path.join(root(home), 'sessions', id, 'meta.json')));
    const text = await safeFile(home, path.join(root(home), 'sessions', id, 'log.jsonl'));
    nodes = text.slice(0, text.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map(JSON.parse)
      .filter(row => row.kind === 'node').map(row => ({ node_id: row.node.id, parent_node_id: row.node.parent_id,
        chat_message: row.node.message, created_at: row.at }));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const db = await database(home);
    if (!db) return null;
    try {
      session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(id);
      const size = db.prepare('SELECT SUM(length(chat_message)) AS bytes, COUNT(*) AS count FROM message_nodes WHERE session_id = ?').get(id);
      if (size.bytes > LIMIT || size.count > 50000) throw new Error('Devin history exceeds the read limit.');
      nodes = db.prepare('SELECT node_id, parent_node_id, chat_message, created_at FROM message_nodes WHERE session_id = ?').all(id);
    } finally { db.close(); }
  }
  if (!session) return null;
  if (session.id !== id || session.working_directory !== cwd || session.hidden) throw new Error('Devin history folder or identity mismatch.');
  const byId = new Map(nodes.map(node => [node.node_id, node]));
  let node = byId.get(session.main_chain_id);
  const branch = [], seen = new Set();
  while (node && !seen.has(node.node_id)) {
    seen.add(node.node_id); branch.push(node); node = byId.get(node.parent_node_id);
  }
  // Never fall back to all branches: retries, compaction and subagents can contain private content.
  return branch.reverse().flatMap(row => {
    const message = typeof row.chat_message === 'string' ? JSON.parse(row.chat_message) : row.chat_message;
    if (!message || !['user', 'assistant'].includes(message.role) || typeof message.content !== 'string'
        || !message.content.trim() || message.metadata?.telemetry?.source === 'cache_keepalive'
        || (message.role === 'user' && message.metadata?.is_user_input !== true)) return [];
    return [{ id: `native-${row.node_id}`, role: message.role, text: message.content, timestamp: row.created_at * 1000 }];
  });
}
