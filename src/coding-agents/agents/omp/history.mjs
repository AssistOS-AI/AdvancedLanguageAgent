import path from 'node:path';
import { sessionFiles } from './sessions.mjs';
import { historyLines, historyResult, branchMessages } from '../../native-history.mjs';

export async function readHistory(options) {
  const { home, cwd, sessionId } = options;
  for (const { file, name } of await sessionFiles(path.join(home, '.omp/agent/sessions'), true)) {
    if (!name.endsWith(`_${sessionId}.jsonl`)) continue;
    const records = await historyLines(home, file);
    const header = records.find(row => row.type === 'session');
    if (header?.id === sessionId && header.cwd === cwd) return historyResult(branchMessages(records), options);
  }
  throw new Error('Native conversation history was not found.');
}
