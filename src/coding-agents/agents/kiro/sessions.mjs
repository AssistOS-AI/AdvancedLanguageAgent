import fs from 'node:fs/promises';
import path from 'node:path';
import { historyLines, historyResult } from '../../native-history.mjs';
import { requireSessionContext, requireSessionId, newestFirst, sessionLimit, sessionTitle } from '../../native-sessions.mjs';

export const presetSessionId = false;
export const sessionBindingSupported = true;
export const externalSessionImport = false;
export function interactiveArguments({ resume = null } = {}) {
  return resume ? ['--resume-id', requireSessionId(resume)] : [];
}
async function read(options, id) {
  const { home, cwd } = requireSessionContext(options);
  const rows = await historyLines(home, path.join(home, '.kiro/ala-sessions', `${requireSessionId(id)}.jsonl`));
  if (rows[0]?.type !== 'session' || rows[0].sessionId !== id || rows[0].cwd !== cwd) {
    throw new Error('Kiro history folder or identity mismatch.');
  }
  return rows;
}
export async function listInteractiveSessions(options = {}) {
  const { home } = requireSessionContext(options);
  let files;
  try { files = await fs.readdir(path.join(home, '.kiro/ala-sessions'), { withFileTypes: true }); }
  catch (error) { if (['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code)) return []; throw error; }
  const sessions = [];
  const candidates = [];
  for (const file of files) {
    if (!file.isFile()) continue;
    try {
      const stat = await fs.lstat(path.join(home, '.kiro/ala-sessions', file.name));
      candidates.push({ file, modified: stat.mtimeMs });
    } catch { /* A concurrently removed journal is not a candidate. */ }
  }
  candidates.sort((a, b) => b.modified - a.modified);
  const selected = options.all ? candidates : candidates.slice(0, sessionLimit(options.limit) * 4);
  for (const { file } of selected) {
    if (!file.isFile() || !/^[A-Za-z0-9_-]{1,128}\.jsonl$/u.test(file.name)) continue;
    const id = file.name.slice(0, -6);
    try {
      const rows = await read(options, id), first = rows[0];
      sessions.push({ id, title: sessionTitle(rows.find(row => row.role === 'user')?.text) || id,
        createdAt: first.timestamp, updatedAt: rows.at(-1).timestamp,
        sessionBinding: first.sessionBinding || null });
    } catch { /* Missing, oversized, foreign or damaged journals are not resumable catalog records. */ }
  }
  return newestFirst(sessions, options.all ? Number.MAX_SAFE_INTEGER : sessionLimit(options.limit));
}
export async function readHistory(options) {
  return historyResult(await read(options, options.sessionId), options);
}
