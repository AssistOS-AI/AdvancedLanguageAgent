import path from 'node:path';
import { filesByRecency } from '../../native-sessions.mjs';
import { sessionDirectoryName } from './sessions.mjs';
import { historyLines, historyResult, branchMessages } from '../../native-history.mjs';

export async function readHistory(options) {
  const { home, cwd, sessionId } = options;
  const files = await filesByRecency(path.join(home, '.pi/agent/sessions', sessionDirectoryName(cwd)),
    name => name.endsWith(`_${sessionId}.jsonl`));
  for (const { file } of files) {
    const rows = await historyLines(home, file);
    if (rows[0]?.type === 'session' && rows[0].id === sessionId && rows[0].cwd === cwd) {
      return historyResult(branchMessages(rows), options);
    }
  }
  throw new Error('Native conversation history was not found.');
}
