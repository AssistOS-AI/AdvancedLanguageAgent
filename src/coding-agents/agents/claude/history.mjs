import path from 'node:path';
import { projectDirectoryName } from './sessions.mjs';
import { historyLines, historyResult, visibleText } from '../../native-history.mjs';

export async function readHistory(options) {
  const { home, cwd, sessionId } = options;
  const records = await historyLines(home, path.join(home, '.claude/projects', projectDirectoryName(cwd), `${sessionId}.jsonl`));
  if (!records.some(row => row.sessionId === sessionId && row.cwd === cwd)) throw new Error('History folder mismatch.');
  let branch = records;
  if (records.some(row => Object.hasOwn(row, 'parentUuid'))) {
    const byId = new Map(records.filter(row => row.uuid && !row.isSidechain).map(row => [row.uuid, row]));
    let current = [...records].reverse().find(row => row.uuid && !row.isSidechain && ['user', 'assistant'].includes(row.type));
    branch = [];
    const seen = new Set();
    while (current && !seen.has(current.uuid)) {
      seen.add(current.uuid); branch.push(current); current = byId.get(current.parentUuid);
    }
    branch.reverse();
  }
  const rows = branch.filter(row => row.sessionId === sessionId && !row.isSidechain && !row.isMeta
    && ['user', 'assistant'].includes(row.type)).map(row => ({
    id: row.uuid, role: row.type, text: visibleText(row.message?.content), timestamp: row.timestamp,
  }));
  return historyResult(rows, options);
}
