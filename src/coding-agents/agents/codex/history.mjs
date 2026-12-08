import path from 'node:path';
import { rollouts } from './sessions.mjs';
import { historyLines, historyResult, visibleText } from '../../native-history.mjs';

export async function readHistory(options) {
  const { home, cwd, sessionId } = options;
  const files = (await rollouts(path.join(home, '.codex/sessions'), true))
    .filter(file => path.basename(file).endsWith(`-${sessionId}.jsonl`));
  for (const file of files) {
    const records = await historyLines(home, file);
    const meta = records[0];
    if (meta?.type !== 'session_meta' || meta.payload?.id !== sessionId || meta.payload.cwd !== cwd
        || !['codex-tui', 'codex_cli_rs'].includes(meta.payload.originator)
        || meta.payload.thread_source !== undefined && meta.payload.thread_source !== 'user') continue;
    const rows = [];
    // event_msg contains the displayed user text; response_item also includes injected instructions.
    for (const [index, row] of records.entries()) {
      const value = row.payload;
      if (row.type === 'event_msg' && ['user_message', 'agent_message'].includes(value?.type)) {
        rows.push({ id: String(index), role: value.type === 'user_message' ? 'user' : 'assistant',
          text: value.message, timestamp: row.timestamp });
      }
    }
    if (!rows.length) for (const [index, row] of records.entries()) {
      const value = row.payload;
      if (row.type === 'response_item' && value?.type === 'message' && ['user', 'assistant'].includes(value.role)) {
        const text = visibleText(value.content);
        if (value.role === 'user' && /^<(?:environment_context|permissions|instructions)|^# AGENTS\.md/u.test(text)) continue;
        rows.push({ id: String(index), role: value.role, text, timestamp: row.timestamp });
      }
    }
    return historyResult(rows, options);
  }
  throw new Error('Native conversation history was not found.');
}
