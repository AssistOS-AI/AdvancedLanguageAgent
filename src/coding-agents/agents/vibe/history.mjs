import path from 'node:path';
import { historyJson, historyResult, visibleText } from '../../native-history.mjs';

export async function readHistory(options) {
  const { home, cwd, sessionId } = options;
  const root = path.join(home, '.vibe/logs/session/unified', sessionId);
  const meta = await historyJson(home, path.join(root, 'meta.json'));
  if (meta.session_id !== sessionId || (meta.environment?.working_directory || meta.origin_directory) !== cwd
      || meta.parent_session_id) throw new Error('History session does not match the working folder.');
  const current = await historyJson(home, path.join(root, 'CURRENT'));
  if (current.session_id !== sessionId || !/^\d{16}$/u.test(current.generation)) throw new Error('Invalid history generation.');
  const generation = path.join(root, 'generations', current.generation);
  const manifest = await historyJson(home, path.join(generation, 'manifest.json'));
  if (manifest.session_id !== sessionId || manifest.generation !== current.generation) throw new Error('Invalid history manifest.');
  const chunks = manifest.projection_state?.chunks;
  if (!Array.isArray(chunks) || chunks.length > 4096) throw new Error('Invalid history chunks.');
  const entries = new Map();
  let truncated = chunks.length > 128;
  for (const hash of chunks.slice(-128)) {
    if (!/^[a-f0-9]{64}$/u.test(hash)) throw new Error('Invalid history chunk.');
    const rows = await historyJson(home, path.join(root, 'chunks', `${hash}.json`));
    if (!Array.isArray(rows)) throw new Error('Invalid history entries.');
    for (const row of rows) if (row.type === 'message' && row.sessionId === sessionId) {
      entries.set(row.id, row);
      if (entries.size > 2000) { entries.delete(entries.keys().next().value); truncated = true; }
    }
  }
  return historyResult([...entries.values()].sort((a, b) => a.createdAt - b.createdAt).map(row => ({
    id: row.id, role: row.role, text: visibleText(row.content), timestamp: row.createdAt,
  })), options, truncated);
}
