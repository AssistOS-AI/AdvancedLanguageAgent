import fs from 'node:fs/promises';
import path from 'node:path';
import { historyLines, historyResult } from '../../native-history.mjs';
import { requireSessionContext, requireSessionId, newestFirst, sessionLimit, sessionTitle } from '../../native-sessions.mjs';
import { nativeCatalog, nativeHistory } from './store.mjs';

export const presetSessionId = false;
export const sessionBindingSupported = true;
export const externalSessionImport = true;
export function interactiveArguments({ resume = null } = {}) {
  return resume ? ['--resume', requireSessionId(resume)] : [];
}
async function journal({ home, cwd }, id) {
  try {
    const rows = await historyLines(home, path.join(home, '.local/share/devin/ala-sessions', `${requireSessionId(id)}.jsonl`));
    if (rows[0]?.type !== 'session' || rows[0].sessionId !== id || rows[0].cwd !== cwd) throw new Error('Devin history folder or identity mismatch.');
    return rows;
  } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}
export async function listInteractiveSessions(options = {}) {
  const context = requireSessionContext(options), limit = options.all ? Number.MAX_SAFE_INTEGER : sessionLimit(options.limit);
  const sessions = new Map((await nativeCatalog(context.home, context.cwd, limit)).map(row => [row.id, {
    id: row.id, title: sessionTitle(row.title) || row.id, createdAt: row.created_at * 1000, updatedAt: row.last_activity_at * 1000,
  }]));
  const directory = path.join(context.home, '.local/share/devin/ala-sessions');
  const files = await fs.readdir(directory, { withFileTypes: true }).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
  for (const file of files) {
    if (!file.isFile() || !/^[A-Za-z0-9_-]{1,128}\.jsonl$/u.test(file.name)) continue;
    try {
      const id = file.name.slice(0, -6), rows = await journal(context, id);
      if (!rows.length) continue;
      const native = sessions.get(id);
      sessions.set(id, { id, title: native?.title || sessionTitle(rows.find(row => row.role === 'user')?.text) || id,
        createdAt: native?.createdAt || rows[0].timestamp,
        updatedAt: Math.max(native?.updatedAt || 0, rows.at(-1).timestamp), sessionBinding: rows[0].sessionBinding || null });
    } catch { /* Ignore unsafe or foreign journals. */ }
  }
  return newestFirst([...sessions.values()], limit);
}
export async function readHistory(options) {
  const { home, cwd } = requireSessionContext(options), id = requireSessionId(options.sessionId);
  const native = await nativeHistory(home, cwd, id);
  if (native?.length) return historyResult(native, options);
  return historyResult(await journal({ home, cwd }, id), options);
}
