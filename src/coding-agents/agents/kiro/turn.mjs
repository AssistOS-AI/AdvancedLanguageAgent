// Only root-conversation visible text is forwarded. Reasoning, tool payloads and replay are excluded.
export function createTurn(onText = () => {}) {
  let sessionId, text = '', message = 0, afterTool = false;
  return {
    start(id) { sessionId = id; text = ''; message = 0; afterTool = false; },
    receive(record) {
      const p = record.params, u = p?.update;
      if (record.method !== 'session/update' || p?.sessionId !== sessionId || u?._meta?.kiro?.replay) return;
      if (['tool_call', 'tool_call_update'].includes(u?.sessionUpdate)) { afterTool = true; return; }
      if (u?.sessionUpdate !== 'agent_message_chunk' || u.content?.type !== 'text'
          || typeof u.content.text !== 'string') return;
      if (afterTool) { message++; text = ''; afterTool = false; }
      if (Buffer.byteLength(text + u.content.text) > 1024 * 1024) throw new Error('Kiro response exceeds the limit.');
      text += u.content.text;
      onText(u.content.text, { outputKind: 'assistant', outputId: `message-${message}` });
    },
    messageId: () => `message-${message}`,
    finish(result) {
      if (result?.stopReason !== 'end_turn') {
        const error = new Error(result?.stopReason === 'cancelled' ? 'Kiro turn was cancelled.'
          : `Kiro turn did not complete (${result?.stopReason || 'missing stop reason'}).`);
        if (result?.stopReason === 'cancelled') error.name = 'AbortError';
        throw error;
      }
      if (!text.trim()) throw new Error('Kiro completed without an assistant response.');
      onText('', { outputKind: 'assistant', outputId: `message-${message}`, outputComplete: true });
      return text.trim();
    },
  };
}
