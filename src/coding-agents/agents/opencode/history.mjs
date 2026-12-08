import fs from 'node:fs/promises';
import path from 'node:path';
import { historyResult, visibleText } from '../../native-history.mjs';

export async function readHistory(options) {
  const { home, cwd, sessionId, before } = options;
  const file = path.join(home, '.local/share/opencode/opencode.db');
  if (await fs.realpath(file) !== file || !(await fs.lstat(file)).isFile()) throw new Error('Unsafe history database.');
  const { DatabaseSync } = await import('node:sqlite');
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    const v2 = Boolean(database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_v2'").get());
    const session = database.prepare(`SELECT * FROM ${v2 ? 'session_v2' : 'session'} WHERE id = ?`).get(sessionId);
    if (!session || session.directory !== cwd || session.parent_id) throw new Error('History folder mismatch.');
    const rows = database.prepare(`SELECT id, data, time_created${v2 ? ', type' : ''}
      FROM ${v2 ? 'session_message' : 'message'} WHERE session_id = ? AND time_created < ?
      ORDER BY ${v2 ? 'seq' : 'time_created'} DESC LIMIT 1000`).all(sessionId, before).reverse();
    const result = [];
    for (const row of rows) {
      const data = JSON.parse(row.data), role = v2 ? row.type : data.role;
      if (!['user', 'assistant'].includes(role)) continue;
      if (session.revert && row.id >= JSON.parse(session.revert).messageID) continue;
      const parts = database.prepare(`SELECT data FROM ${v2 ? 'session_part' : 'part'}
        WHERE session_id = ? AND message_id = ? ORDER BY ${v2 ? 'ordinal' : 'id'} LIMIT 1000`).all(sessionId, row.id)
        .map(part => JSON.parse(part.data)).filter(part => !part.synthetic && !part.ignored);
      result.push({ id: row.id, role, text: v2 && role === 'user' ? data.text
        : visibleText(parts.length ? parts : data.content), timestamp: row.time_created });
    }
    return historyResult(result, options, rows.length === 1000);
  } finally { database.close(); }
}
