import { createObservationStream } from '../../observation-stream.mjs';

export function createAgyObserver(emit) {
  const stream = createObservationStream(emit);
  let text = '', message = 0, afterTool = false;
  return {
    start(sessionId, turnId, prompt) {
      text = ''; message = 0; afterTool = false; stream.start(sessionId, turnId, prompt);
    },
    receive(record) {
      const p = record.params;
      if (record.method !== 'session/update' || p?.sessionId !== stream.turn?.sessionId) return;
      const update = p.update;
      if (['tool_call', 'tool_call_update'].includes(update?.sessionUpdate)) { afterTool = true; return; }
      if (update?.sessionUpdate !== 'agent_message_chunk' || update.content?.type !== 'text'
          || typeof update.content.text !== 'string') return;
      if (afterTool) { message++; text = ''; afterTool = false; }
      if (Buffer.byteLength(text + update.content.text) > 65536) return;
      text += update.content.text;
      stream.text(`message-${message}`, update.content.text);
    },
    finish(result, failed = false) {
      stream.finish({ failed: failed || !['end_turn', 'max_tokens', 'max_turn_requests'].includes(result?.stopReason),
        text, messageId: `message-${message}` });
    }
  };
}
