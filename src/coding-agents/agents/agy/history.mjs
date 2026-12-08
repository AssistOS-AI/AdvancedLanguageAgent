import path from 'node:path';
import { listInteractiveSessions } from './sessions.mjs';
import { historyLines, historyResult } from '../../native-history.mjs';

export async function readHistory(options) {
  const { home, sessionId } = options;
  const catalog = await listInteractiveSessions({ ...options, all: true });
  if (!catalog.some(row => row.id === sessionId)) throw new Error('History folder mismatch.');
  const rows = await historyLines(home, path.join(home, '.gemini/antigravity-cli/brain', sessionId,
    '.system_generated/logs/transcript.jsonl'));
  return historyResult(rows.filter(row => row.source === 'USER_EXPLICIT' && row.type === 'USER_INPUT'
    || row.source === 'MODEL' && row.type === 'PLANNER_RESPONSE' && row.status === 'DONE').map(row => ({
    id: String(row.step_index), role: row.source === 'USER_EXPLICIT' ? 'user' : 'assistant',
    text: row.content, timestamp: row.created_at,
  })), options);
}
